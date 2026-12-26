//! Identity for desktop conversions. Never infer a cache hit from a basename.
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use xv_convert::ConvertOptions;

fn identity(src: &Path, hash: &str, opts: &ConvertOptions) -> String {
    let mut normalized = opts.clone();
    normalized.force = false;
    let ext = src
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let version = env!("CARGO_PKG_VERSION");
    format!(
        "{:x}",
        Sha256::digest(format!("xvp2:{version}:{ext}:{hash}:{normalized:?}"))
    )
}

fn matches(out: &Path, hash: &str, key: &str) -> bool {
    if !out.join(".build-complete").is_file()
        || !out.join("index.bin").is_file()
        || std::fs::read_to_string(out.join(".conversion-key"))
            .as_deref()
            .ok()
            != Some(key)
    {
        return false;
    }
    let Ok(file) = std::fs::File::open(out.join("manifest.json")) else {
        return false;
    };
    serde_json::from_reader::<_, serde_json::Value>(file).is_ok_and(|v| {
        v["format_version"] == 2 && v["source"]["full_sha256"].as_str() == Some(hash)
    })
}

fn build(
    src: &Path,
    out: &Path,
    o: &ConvertOptions,
    hash: &str,
    key: &str,
) -> Result<Option<u64>, String> {
    if !o.force && out.exists() {
        if matches(out, hash, key) {
            return Ok(None);
        }
        return Err("Existing package does not match this recording or conversion settings. Choose a new destination.".into());
    }
    let stats = xv_convert::convert_mcap_to_xvp(src, out, o).map_err(|e| e.to_string())?;
    let manifest: serde_json::Value = serde_json::from_reader(
        std::fs::File::open(out.join("manifest.json")).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    if manifest["source"]["full_sha256"].as_str() != Some(hash) {
        return Err("Recording changed during conversion".into());
    }
    std::fs::write(out.join(".conversion-key"), key).map_err(|e| e.to_string())?;
    Ok(Some(stats.message_count))
}

pub(super) fn convert(
    src: &Path,
    out: &Path,
    opts: &ConvertOptions,
) -> Result<Option<u64>, String> {
    let hash = xv_convert::source_sha256(src).map_err(|e| e.to_string())?;
    build(src, out, opts, &hash, &identity(src, &hash, opts))
}

pub(super) fn open(
    src: &Path,
    cache: &Path,
    opts: &ConvertOptions,
) -> Result<(PathBuf, Option<u64>), String> {
    let hash = xv_convert::source_sha256(src).map_err(|e| e.to_string())?;
    let key = identity(src, &hash, opts);
    let parent = cache.join(&key);
    std::fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let out = parent
        .join(src.file_name().ok_or("Missing recording name")?)
        .with_extension("xvp");
    let result = build(src, &out, opts, &hash, &key)?;
    Ok((out, result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn same_name_and_same_size_cannot_alias() {
        let a = Path::new("a.mcap");
        let opts = ConvertOptions::default();
        let key = identity(a, "aaaa", &opts);
        assert_ne!(identity(a, "bbbb", &opts), key);
        assert_ne!(identity(Path::new("a.bag"), "aaaa", &opts), key);
        let mut modified = opts.clone();
        modified.force = true;
        assert_eq!(identity(a, "aaaa", &modified), key);
        modified.video_enabled = true;
        assert_ne!(identity(a, "aaaa", &modified), key);
        let dir =
            std::env::temp_dir().join(format!("traxis-conversion-check-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["index.bin", ".build-complete"] {
            std::fs::write(dir.join(name), "ok").unwrap();
        }
        std::fs::write(dir.join(".conversion-key"), &key).unwrap();
        std::fs::write(
            dir.join("manifest.json"),
            r#"{"format_version":2,"source":{"full_sha256":"aaaa"}}"#,
        )
        .unwrap();
        assert!(matches(&dir, "aaaa", &key));
        assert!(!matches(&dir, "bbbb", &key));
        assert!(!matches(&dir, "aaaa", "wrong"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
