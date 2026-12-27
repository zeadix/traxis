// Only a build-time trust root can authorize a native installation. The web
// view can select a channel, never an arbitrary key, binary or installer URL.
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, RwLock,
    },
    time::Duration,
};
use tauri_plugin_updater::{Error as UpdateError, Update, UpdaterExt};
pub static TASKS: RwLock<()> = RwLock::new(());
struct Pending {
    update: Update,
    bytes: Option<Vec<u8>>,
    generation: u64,
}
static PENDING: Mutex<Option<Pending>> = Mutex::new(None);
static GENERATION: AtomicU64 = AtomicU64::new(0);
static RECEIVED: AtomicU64 = AtomicU64::new(0);
static TOTAL: AtomicU64 = AtomicU64::new(0);
const KEY: &str = match option_env!("TRAXIS_UPDATER_PUBLIC_KEY") {
    Some(s) => s,
    None => "",
};

fn endpoint(beta: bool) -> Option<String> {
    let custom = if beta {
        option_env!("TRAXIS_BETA_URL")
    } else {
        option_env!("TRAXIS_UPDATE_URL")
    };
    if let Some(url) = custom.filter(|s| !s.is_empty()) {
        return url.starts_with("https://").then(|| url.to_owned());
    }
    let repo = option_env!("TRAXIS_REPOSITORY").filter(|s| !s.is_empty())?;
    let channel = if beta {
        "download/traxis-beta"
    } else {
        "latest/download"
    };
    Some(format!(
        "https://github.com/{repo}/releases/{channel}/latest.json"
    ))
}

// The same release contains portable and installer artifacts for several
// architectures. Only display metadata for the updater's selected URL.
fn asset_size(manifest: &Value, selected: &str) -> Option<u64> {
    let mut matches = manifest
        .get("assets")?
        .as_array()?
        .iter()
        .filter(|item| item.get("url").and_then(Value::as_str) == Some(selected));
    let size = matches.next()?.get("bytes")?.as_u64()?;
    (size > 0 && size < (1 << 53) && matches.next().is_none()).then_some(size)
}

fn update_error(error: UpdateError) -> String {
    match error {
        UpdateError::Minisign(_)
        | UpdateError::Base64(_)
        | UpdateError::SignatureUtf8(_)
        | UpdateError::SignedVersionMismatch { .. }
        | UpdateError::MissingSignedVersion => "signature".into(),
        _ => error.to_string(),
    }
}

#[tauri::command]
pub fn update_info() -> Value {
    json!({"version":env!("CARGO_PKG_VERSION"),"enabled":!KEY.is_empty()&&endpoint(false).is_some(),
    "received":RECEIVED.load(Ordering::Relaxed),"total":TOTAL.load(Ordering::Relaxed)})
}

#[tauri::command]
pub async fn check_update(app: tauri::AppHandle, beta: bool) -> Result<Value, String> {
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    *super::locked(&PENDING) = None;
    RECEIVED.store(0, Ordering::Relaxed);
    TOTAL.store(0, Ordering::Relaxed);
    if KEY.is_empty() {
        return Err("unconfigured".into());
    }
    let url = endpoint(beta)
        .ok_or("unconfigured")?
        .parse()
        .map_err(|_| "invalid endpoint")?;
    let updater = app
        .updater_builder()
        .pubkey(KEY)
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .timeout(Duration::from_secs(180))
        .version_comparator(move |current, remote| {
            remote.version > current && (beta || remote.version.pre.is_empty())
        })
        .build()
        .map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(Value::Null);
    };
    if update.download_url.scheme() != "https" {
        return Err("HTTPS required".into());
    }
    let info = json!({
        "version": update.version,
        "notes": update.body,
        "generation": generation,
        "published": update.raw_json.get("pub_date").and_then(Value::as_str),
        "bytes": asset_size(&update.raw_json, update.download_url.as_str())
    });
    let mut pending = super::locked(&PENDING);
    if generation != GENERATION.load(Ordering::SeqCst) {
        return Err("obsolete".into());
    }
    *pending = Some(Pending {
        update,
        generation,
        bytes: None,
    });
    Ok(info)
}

#[tauri::command]
pub async fn download_update(generation: u64) -> Result<(), String> {
    let update = super::locked(&PENDING)
        .as_ref()
        .filter(|p| p.generation == generation)
        .ok_or("obsolete")?
        .update
        .clone();
    RECEIVED.store(0, Ordering::Relaxed);
    TOTAL.store(0, Ordering::Relaxed);
    // download() verifies the updater signature before returning.
    let bytes = update
        .download(
            |chunk, total| {
                if GENERATION.load(Ordering::SeqCst) != generation {
                    return;
                }
                RECEIVED.fetch_add(chunk as u64, Ordering::Relaxed);
                if let Some(n) = total {
                    TOTAL.store(n, Ordering::Relaxed)
                }
            },
            || {},
        )
        .await
        .map_err(update_error)?;
    super::locked(&PENDING)
        .as_mut()
        .filter(|p| p.generation == generation)
        .ok_or("obsolete")?
        .bytes = Some(bytes);
    Ok(())
}

#[tauri::command]
pub async fn install_update(app: tauri::AppHandle, generation: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _exclusive = TASKS.try_write().map_err(|_| "busy".to_string())?;
        let mut guard = super::locked(&PENDING);
        let pending = guard
            .as_mut()
            .filter(|p| p.generation == generation)
            .ok_or("obsolete")?;
        let bytes = pending.bytes.take().ok_or("download required")?;
        pending.update.install(bytes).map_err(update_error)?;
        drop(guard);
        app.restart();
        #[allow(unreachable_code)]
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selected_asset_requires_one_matching_url_and_valid_byte_count() {
        let entries = json!({"assets":[
            {"url":"portable","bytes":20},
            {"url":"installer","bytes":42},
            {"url":"empty","bytes":0},
            {"url":"same","bytes":2},
            {"url":"same","bytes":3}
        ]});
        assert_eq!(asset_size(&entries, "installer"), Some(42));
        for key in ["absent", "same", "empty"] {
            assert_eq!(asset_size(&entries, key), None);
        }
        assert_eq!(asset_size(&Value::Null, "unknown"), None);
        assert_eq!(update_error(UpdateError::MissingSignedVersion), "signature");
        assert_ne!(update_error(UpdateError::ReleaseNotFound), "signature");
    }

    #[test]
    fn install_excludes_conversions() {
        let task = TASKS.read().unwrap();
        assert!(TASKS.try_write().is_err());
        drop(task);
        assert!(TASKS.try_write().is_ok());
        if KEY.is_empty() {
            assert_eq!(update_info()["enabled"], false);
        }
    }
}
