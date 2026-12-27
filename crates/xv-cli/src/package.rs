//! One local, range-based reader shared by inspect, validate and export.
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Take};
use std::path::{Path, PathBuf};
use xv_bundle::BundleEntry;
use xv_format::PackageIndex;

pub struct Package {
    path: PathBuf,
    entries: Option<HashMap<String, BundleEntry>>,
}

impl Package {
    pub fn open(path: &Path) -> Result<Self, String> {
        let path = path.canonicalize().map_err(|e| {
            format!(
                "路径不存在或不可读，无法定位 index.bin：{} ({e})",
                path.display()
            )
        })?;
        let entries = if path.is_file() {
            let mut file = File::open(&path).map_err(|e| e.to_string())?;
            let len = file.metadata().map_err(|e| e.to_string())?.len();
            let mut entries = HashMap::new();
            for e in xv_bundle::read_file_entries(&mut file).map_err(|e| e.to_string())? {
                if e.data_offset
                    .checked_add(e.size)
                    .is_none_or(|end| end > len)
                {
                    return Err(format!("bundle entry out of bounds: {}", e.name));
                }
                if entries.insert(e.name.clone(), e).is_some() {
                    return Err("duplicate bundle entry".into());
                }
            }
            Some(entries)
        } else {
            None
        };
        Ok(Self { path, entries })
    }
    fn reader(&self, name: &str, span: Option<(u64, u64)>) -> Result<Take<File>, String> {
        if name.contains(['\\', ':']) || name.split('/').any(|part| matches!(part, "." | ".." | ""))
        {
            return Err("invalid package path".into());
        }
        let (mut file, base, size) = if let Some(entries) = &self.entries {
            let e = entries
                .get(name)
                .ok_or_else(|| format!("missing bundle entry: {name}"))?;
            (
                File::open(&self.path).map_err(|e| e.to_string())?,
                e.data_offset,
                e.size,
            )
        } else {
            let path = self
                .path
                .join(name)
                .canonicalize()
                .map_err(|e| format!("{name}: {e}"))?;
            if !path.starts_with(&self.path) || !path.is_file() {
                return Err(format!("invalid package file {name}"));
            }
            let file = File::open(path).map_err(|e| e.to_string())?;
            let size = file.metadata().map_err(|e| e.to_string())?.len();
            (file, 0, size)
        };
        let (start, len) = span.unwrap_or((0, size));
        if start.checked_add(len).is_none_or(|end| end > size) {
            return Err(format!("invalid range {name} @ {start}+{len}"));
        }
        file.seek(SeekFrom::Start(base + start))
            .map_err(|e| e.to_string())?;
        Ok(file.take(len))
    }
    pub fn read(&self, name: &str, span: Option<(u64, u64)>) -> Result<Vec<u8>, String> {
        let mut f = self.reader(name, span)?;
        let mut bytes = Vec::new();
        f.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        if f.limit() != 0 {
            return Err(format!("incomplete data {name}"));
        }
        if span.is_none()
            && self.entries.as_ref().is_some_and(|entries| {
                xv_format::crc::extend_payload(0, &bytes) != entries[name].crc32
            })
        {
            return Err(format!("CRC mismatch {name}"));
        }
        Ok(bytes)
    }
    pub fn index(&self, prefix: &str) -> Result<PackageIndex, String> {
        PackageIndex::decode(&self.read(&format!("{prefix}index.bin"), None)?)
            .map_err(|e| e.to_string())
    }
    pub fn manifest(&self, prefix: &str) -> Result<serde_json::Value, String> {
        serde_json::from_slice(&self.read(&format!("{prefix}manifest.json"), None)?)
            .map_err(|e| e.to_string())
    }
    pub fn auxiliary(&self, prefix: &str, digest: &str) -> Result<Take<File>, String> {
        let name = format!("{prefix}{}", xv_convert::MCAP_AUXILIARY);
        let mut region = self.reader(&name, None)?;
        let mut hash = Sha256::new();
        std::io::copy(&mut region, &mut hash).map_err(|e| e.to_string())?;
        if region.limit() != 0 || format!("{:x}", hash.finalize()) != digest {
            return Err("MCAP auxiliary checksum mismatch".into());
        }
        self.reader(&name, None)
    }
    pub fn verify_entries(&self) -> Result<(), String> {
        self.verify_entries_with(|| {})
    }
    pub(crate) fn verify_entries_with(&self, mut checkpoint: impl FnMut()) -> Result<(), String> {
        if let Some(entries) = &self.entries {
            let mut buf = vec![0; 256 * 1024];
            for (name, e) in entries {
                let mut input = self.reader(name, None)?;
                let mut crc = 0;
                while input.limit() > 0 {
                    let n = input.read(&mut buf).map_err(|e| e.to_string())?;
                    if n == 0 {
                        return Err(format!("incomplete entry {name}"));
                    }
                    crc = xv_format::crc::extend_payload(crc, &buf[..n]);
                    checkpoint();
                }
                if crc != e.crc32 {
                    return Err(format!("bundle CRC mismatch {name}"));
                }
            }
        }
        Ok(())
    }
}
