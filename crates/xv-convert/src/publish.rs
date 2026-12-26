//! Build in a private sibling directory and publish only the requested outputs.
//! A failed conversion or an existing destination must never evict the input.
use crate::{ConvertOptions, Shell, MCAP_AUXILIARY};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use xv_bundle::StreamWriter;
use xv_format::{FormatError, PackageIndex, Result};

fn error(reason: impl Into<String>) -> FormatError {
    FormatError::InconsistentIndex(reason.into())
}
pub fn bundle_path_for(out: &Path, shell: Shell) -> PathBuf {
    if out
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("xvp"))
    {
        if shell == Shell::Both {
            out.with_extension("bundle.xvp")
        } else {
            out.to_owned()
        }
    } else {
        let mut name = out.as_os_str().to_os_string();
        name.push(".xvp");
        name.into()
    }
}

/// Size and mtime alone can match a replacement copied with preserved timestamps.
pub(super) fn same_source(before: &fs::Metadata, after: &fs::Metadata) -> bool {
    if before.len() != after.len() || before.modified().ok() != after.modified().ok() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        before.dev() == after.dev()
            && before.ino() == after.ino()
            && before.ctime() == after.ctime()
            && before.ctime_nsec() == after.ctime_nsec()
    }
    #[cfg(not(unix))]
    {
        before.created().ok() == after.created().ok()
    }
}

/// Hash the exact bytes used by the encoding pass, including skipped records,
/// read-ahead and the tail beyond DataEnd. This adapter only supports forward
/// scans. Random access for the summary and attachment copies uses other handles.
pub(super) struct HashedSource<R> {
    reader: R,
    digest: Sha256,
    position: u64,
}

impl<R: Read> HashedSource<R> {
    pub(super) fn new(reader: R) -> Self {
        Self {
            reader,
            digest: Sha256::new(),
            position: 0,
        }
    }

    pub(super) fn finish(mut self, expected: u64) -> io::Result<String> {
        // Do not chase a recording that is still growing.
        let probe = expected.saturating_sub(self.position).saturating_add(1);
        io::copy(&mut (&mut self).take(probe), &mut io::sink())?;
        if self.position != expected {
            return Err(io::Error::other("recording changed during conversion"));
        }
        Ok(format!("{:x}", self.digest.finalize()))
    }
}

impl<R: Read> Read for HashedSource<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.reader.read(buf)?;
        self.digest.update(&buf[..n]);
        self.position += n as u64;
        Ok(n)
    }
}

impl<R: Read> Seek for HashedSource<R> {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        let skip = match from {
            SeekFrom::Current(n) if n >= 0 => n as u64,
            SeekFrom::Start(n) if n >= self.position => n - self.position,
            _ => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "MCAP hash scan must be sequential",
                ))
            }
        };
        if skip != 0 && io::copy(&mut self.take(skip), &mut io::sink())? != skip {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        Ok(self.position)
    }
}

struct Scratch(PathBuf);

impl Scratch {
    fn create(output: &Path) -> Result<Self> {
        static ID: AtomicU64 = AtomicU64::new(0);
        let parent = output
            .parent()
            .ok_or_else(|| error("missing output parent"))?;
        fs::create_dir_all(parent)?;
        loop {
            let dir = parent.join(format!(
                ".xvp-build-{}-{}",
                std::process::id(),
                ID.fetch_add(1, Ordering::Relaxed)
            ));
            match fs::create_dir(&dir) {
                Ok(()) => return Ok(Self(dir)),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.into()),
            }
        }
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        // If a rollback failed, keep the old outputs for manual restoration.
        if !self.0.join("previous").exists() && !self.0.join("previous.xvp").exists() {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

fn check_target(target: &Path, source: &Path, force: bool, is_bundle: bool) -> Result<bool> {
    if target.is_symlink() {
        return Err(error("refusing to replace a symbolic link"));
    }
    if !target.try_exists()? {
        return Ok(false);
    }
    if !force {
        return Err(error(format!(
            "输出已存在：{}（--force 覆盖）",
            target.display()
        )));
    }
    let canonical = target.canonicalize()?;
    if source.canonicalize()?.starts_with(&canonical) {
        return Err(error("input recording is inside output"));
    }
    if is_bundle {
        if !target.is_file()
            || !xv_bundle::read_file_entries(&mut File::open(target)?)?
                .iter()
                .any(|e| e.name == "index.bin")
        {
            return Err(error("unrecognized output bundle"));
        }
    } else if !target.join("manifest.json").is_file() || !target.join("index.bin").is_file() {
        return Err(error("unrecognized output directory"));
    }
    Ok(true)
}

pub(crate) fn convert<T>(
    src: &Path,
    out: &Path,
    opts: &ConvertOptions,
    build: impl FnOnce(&Path) -> Result<T>,
) -> Result<T> {
    let bundle = bundle_path_for(out, opts.shell);
    let want_dir = opts.shell != Shell::Bundle;
    let want_file = opts.shell != Shell::Dir;
    let prior_dir = want_dir && check_target(out, src, opts.force, false)?;
    let prior_file = want_file && check_target(&bundle, src, opts.force, true)?;
    let temp = Scratch::create(out)?;
    let dir = temp.0.join("new");
    let file = temp.0.join("new.xvp");
    fs::create_dir(&dir)?;
    let result = build(&dir)?;
    if want_file {
        stream_bundle(&dir, &file)?;
    }
    if want_dir {
        fs::write(dir.join(".build-complete"), b"ok")?;
    }
    let old_dir = temp.0.join("previous");
    let old_file = temp.0.join("previous.xvp");
    let mut installed = false;
    let swap = (|| -> std::io::Result<()> {
        if prior_dir {
            fs::rename(out, &old_dir)?;
        }
        if prior_file {
            fs::rename(&bundle, &old_file)?;
        }
        if want_dir {
            fs::rename(&dir, out)?;
            installed = true;
        }
        // hard_link fails atomically if another publisher created the same name
        // during the build. Source and destination are always siblings.
        if want_file {
            publish_file(&file, &bundle)?;
        }
        Ok(())
    })();
    if let Err(err) = swap {
        if installed {
            let _ = fs::rename(out, &dir);
        }
        if old_file.exists() {
            let _ = fs::rename(&old_file, &bundle);
        }
        if old_dir.exists() {
            let _ = fs::rename(&old_dir, out);
        }
        return Err(err.into());
    }
    if prior_dir {
        fs::remove_dir_all(old_dir)?;
    }
    if prior_file {
        fs::remove_file(old_file)?;
    }
    Ok(result)
}

fn publish_file(temp: &Path, dest: &Path) -> std::io::Result<()> {
    match fs::hard_link(temp, dest) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::Unsupported && !dest.try_exists()? => {
            fs::rename(temp, dest)
        }
        Err(e) => Err(e),
    }
}

/// Repackage an existing directory without decoding its tracks or overwriting a file.
pub fn write_bundle(pkg_dir: &Path, bundle_path: &Path) -> Result<()> {
    let temp = Scratch::create(bundle_path)?;
    let staged = temp.0.join("package.xvp");
    stream_bundle(pkg_dir, &staged)?;
    publish_file(&staged, bundle_path)?;
    Ok(())
}

fn input_file(root: &Path, name: &str) -> Result<File> {
    let path = root.join(name).canonicalize()?;
    if !path.starts_with(root) || !path.is_file() {
        return Err(error(format!("invalid bundle entry {name}")));
    }
    Ok(File::open(path)?)
}

fn add_package(
    out: &mut StreamWriter<File>,
    dir: &Path,
    prefix: &str,
    preview: Option<&serde_json::Value>,
) -> Result<()> {
    let root = dir.canonicalize()?;
    let manifest_data = std::io::read_to_string(input_file(&root, "manifest.json")?)?;
    let manifest: serde_json::Value =
        serde_json::from_str(&manifest_data).map_err(|e| error(e.to_string()))?;
    if let Some(parent) = preview {
        let tag = parent["cameraPreview"]["id"]
            .as_str()
            .ok_or_else(|| error("missing preview id"))?;
        if tag.len() != 32
            || !tag
                .bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
            || manifest["previewOf"]["id"] != tag
            || manifest["time"] != parent["time"]
        {
            return Err(error("preview recording does not match parent"));
        }
    }
    let mut index = Vec::new();
    std::io::Read::read_to_end(&mut input_file(&root, "index.bin")?, &mut index)?;
    let idx = PackageIndex::decode(&index)?;
    out.add(
        &format!("{prefix}index.bin"),
        index.as_slice(),
        index.len() as u64,
    )?;
    for name in &idx.file_paths {
        if name.contains(['\\', ':']) || name.split('/').any(|s| matches!(s, "." | ".." | "")) {
            return Err(error("invalid pack name"));
        }
        let mut file = input_file(&root, name)?;
        let size = file.metadata()?.len();
        out.add(&format!("{prefix}{name}"), &mut file, size)?;
    }
    out.add(
        &format!("{prefix}manifest.json"),
        manifest_data.as_bytes(),
        manifest_data.len() as u64,
    )?;
    if let Some(digest) = manifest["source"]["auxiliary_sha256"].as_str() {
        let mut file = input_file(&root, MCAP_AUXILIARY)?;
        if crate::digest_reader(&file)? != digest {
            return Err(error("auxiliary data checksum mismatch"));
        }
        std::io::Seek::rewind(&mut file)?;
        let size = file.metadata()?.len();
        out.add(&format!("{prefix}{MCAP_AUXILIARY}"), file, size)?;
    }
    if preview.is_none() {
        for name in xv_bundle::SIDECARS {
            if root.join(name).is_file() {
                let file = input_file(&root, name)?;
                let size = file.metadata()?.len();
                out.add(name, file, size)?;
            }
        }
        if manifest.get("cameraPreview").is_some() {
            let path = root.join("preview");
            if path.is_symlink() {
                return Err(error("invalid preview directory"));
            }
            add_package(out, &path, "preview/", Some(&manifest))?;
        }
    }
    Ok(())
}

fn stream_bundle(dir: &Path, path: &Path) -> Result<()> {
    let mut out = StreamWriter::new(File::create_new(path)?);
    add_package(&mut out, dir, "", None)?;
    let file = out.finish()?;
    file.sync_all()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn same_size_and_mtime_do_not_hide_a_replacement() {
        let dir = Scratch::create(&std::env::temp_dir().join("source-snapshot")).unwrap();
        let source = dir.0.join("input");
        let other = dir.0.join("replacement");
        fs::write(&source, [11]).unwrap();
        fs::write(&other, [12]).unwrap();
        let before = source.metadata().unwrap();
        assert!(same_source(&before, &source.metadata().unwrap()));
        File::open(&other)
            .unwrap()
            .set_modified(before.modified().unwrap())
            .unwrap();
        fs::rename(other, &source).unwrap();
        let after = source.metadata().unwrap();
        assert_eq!(before.len(), after.len());
        assert_eq!(before.modified().unwrap(), after.modified().unwrap());
        assert!(!same_source(&before, &after));
    }

    #[test]
    fn full_digest_includes_skipped_attachments_read_ahead_and_the_footer() {
        let mut bytes = xv_mcap::MCAP_MAGIC.to_vec();
        let attachment_offset = bytes.len() as u64;
        let large = (1u64 << 20) + 123;
        bytes.push(xv_mcap::OP_ATTACHMENT);
        bytes.extend_from_slice(&large.to_le_bytes());
        bytes.resize(bytes.len() + large as usize, 41);
        bytes.push(xv_mcap::OP_DATA_END);
        bytes.extend_from_slice(&4u64.to_le_bytes());
        bytes.extend_from_slice(&[0; 4]);
        // The stream stops at DataEnd. Part of the tail is already buffered.
        bytes.resize(bytes.len() + large as usize, 72);
        let mut reader = HashedSource::new(bytes.as_slice());
        let mut messages = xv_mcap::MessageStream::open_from(&mut reader).unwrap();
        assert!(messages.next().is_none());
        assert_eq!(messages.auxiliary, [(attachment_offset, large + 9)]);
        assert_eq!(
            reader.finish(bytes.len() as u64).unwrap(),
            crate::digest_reader(bytes.as_slice()).unwrap()
        );
    }

    #[test]
    fn rejects_truncated_extended_and_out_of_order_hash_scans() {
        let data = &[7, 8, 9][..];
        assert!(HashedSource::new(data).finish(2).is_err());
        assert!(HashedSource::new(data).finish(4).is_err());
        let mut reader = HashedSource::new(data);
        assert_eq!(reader.seek(SeekFrom::Start(2)).unwrap(), 2);
        assert!(reader.seek(SeekFrom::Current(-1)).is_err());
        assert!(reader.seek(SeekFrom::Start(4)).is_err());
    }
}
