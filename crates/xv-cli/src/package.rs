//! CLI-specific sidecars over the shared directory / ZIP64 reader.
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Take;
use std::path::Path;
use xv_bundle::LocalPackage;

pub struct Package(LocalPackage);

impl std::ops::Deref for Package {
    type Target = LocalPackage;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl Package {
    pub fn open(path: &Path) -> Result<Self, String> {
        LocalPackage::open(path).map(Self)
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
}
