//! The renderer gets a write-only stream, never a path to open or overwrite.
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::ipc::{InvokeBody, Request};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub(super) struct Downloads(Mutex<Option<Pending>>);

struct Pending {
    path: PathBuf,
    part: PathBuf,
    writer: Option<File>,
    remaining: u64,
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.writer.take();
        let _ = fs::remove_file(&self.part);
    }
}

impl Pending {
    fn create(path: PathBuf, size: u64) -> io::Result<Self> {
        if size == 0
            || path.extension().and_then(|s| s.to_str()) != Some("xvp")
            || path.try_exists()?
        {
            return Err(io::Error::other("Choose a new .xvp file"));
        }
        let part = path.with_extension(format!("xvp.{}.partial", std::process::id()));
        let writer = File::create_new(&part)?;
        Ok(Self {
            path,
            part,
            writer: Some(writer),
            remaining: size,
        })
    }
    fn append(&mut self, bytes: &[u8]) -> io::Result<()> {
        if bytes.len() > 1024 * 1024 || bytes.len() as u64 > self.remaining {
            return Err(io::Error::other("Unexpected download length"));
        }
        self.writer.as_mut().unwrap().write_all(bytes)?;
        self.remaining -= bytes.len() as u64;
        Ok(())
    }
    fn publish(mut self) -> io::Result<()> {
        let file = self.writer.take().unwrap();
        if self.remaining != 0 {
            return Err(io::Error::other("Incomplete download"));
        }
        file.sync_all()?;
        drop(file);
        // Atomic no-clobber publication, even if another process raced the picker.
        fs::hard_link(&self.part, &self.path)
    }
}

#[tauri::command]
pub(super) async fn recording_save_begin(
    app: tauri::AppHandle,
    state: tauri::State<'_, Downloads>,
    name: String,
    size: u64,
) -> Result<bool, String> {
    if !name.ends_with(".xvp")
        || name.len() > 80
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
    {
        return Err("Invalid filename".into());
    }
    let picker = app
        .dialog()
        .file()
        .add_filter("XVP", &["xvp"])
        .set_file_name(name);
    let Some(choice) = picker.blocking_save_file() else {
        return Ok(false);
    };
    let path = choice.into_path().map_err(|e| e.to_string())?;
    let mut slot = super::locked(&state.0);
    if slot.is_some() {
        return Err("Download already in progress".into());
    }
    *slot = Some(Pending::create(path, size).map_err(|e| e.to_string())?);
    Ok(true)
}

#[tauri::command]
pub(super) async fn recording_save_chunk(
    state: tauri::State<'_, Downloads>,
    request: Request<'_>,
) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected binary data".into());
    };
    let mut slot = super::locked(&state.0);
    let pending = slot.as_mut().ok_or("No open download")?;
    if let Err(err) = pending.append(bytes) {
        slot.take();
        return Err(err.to_string());
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn recording_save_finish(
    state: tauri::State<'_, Downloads>,
    commit: bool,
) -> Result<(), String> {
    let pending = super::locked(&state.0).take().ok_or("No open download")?;
    if commit {
        pending.publish().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_publish_exact_bytes_to_new_files() {
        let path = std::env::temp_dir().join(format!(
            "download-{}-{}.xvp",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let mut short = Pending::create(path.clone(), 3).unwrap();
        let part = short.part.clone();
        short.append(b"ab").unwrap();
        assert!(short.append(b"cd").is_err());
        assert!(short.publish().is_err());
        assert!(!path.exists() && !part.exists());
        let mut good = Pending::create(path.clone(), 3).unwrap();
        good.append(b"a").unwrap();
        good.append(b"bc").unwrap();
        good.publish().unwrap();
        assert!(!part.exists());
        assert!(Pending::create(path.clone(), 5).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"abc");
        fs::remove_file(path).unwrap();
    }
}
