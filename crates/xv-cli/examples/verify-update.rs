//! Verify the exact files referenced by latest.json with the same public key
//! and Minisign verifier used by the Tauri updater, before uploading a release.
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use std::{env, fs, path::PathBuf};

fn decoded(s: &str) -> Result<String, Box<dyn std::error::Error>> {
    Ok(String::from_utf8(STANDARD.decode(s.trim())?)?)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = PathBuf::from(
        env::args_os()
            .nth(1)
            .ok_or("missing distribution directory")?,
    );
    let public = PublicKey::decode(&decoded(&env::var("TRAXIS_UPDATER_PUBLIC_KEY")?)?)?;
    let manifest: serde_json::Value = serde_json::from_slice(&fs::read(dir.join("latest.json"))?)?;
    let platforms = manifest["platforms"]
        .as_object()
        .filter(|p| !p.is_empty())
        .ok_or("missing platforms")?;
    for (platform, item) in platforms {
        let file = item["url"]
            .as_str()
            .and_then(|s| s.rsplit('/').next())
            .filter(|name| name.starts_with("traxis-desktop-") && !name.contains('\\'))
            .ok_or("invalid asset URL")?;
        let sig = Signature::decode(&decoded(
            item["signature"].as_str().ok_or("missing signature")?,
        )?)?;
        public.verify(&fs::read(dir.join(file))?, &sig, true)?;
        println!("Verified {platform} {file}");
    }
    Ok(())
}
