//! xv-desktop：Tauri 2 桌面壳。
//!
//! 原生路径优势（相对 Web 版）：
//! - 本地包经 IPC 读文件（不再下载），前端复用 apps/web 的整条加载管线；
//! - 录制（.mcap / .bag / .db3）用原生的 xv-convert 转换，不出应用、不走 wasm；
//! - 前端复用 apps/web（同一 UI），通过 `window.__TAURI_INTERNALS__` 探测桌面环境。
//!
//! IPC 面刻意收窄（R5）：前端只能读「它打开过的」目录包里的文件，只能对「它打开过的」单文件包
//! 按字节区间读。页面上跑的只应该是应用自己的代码（内容安全策略见 tauri.conf.json），这一层是兜底。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod conversion_cache;
mod guides;
mod recording_save;
mod updates;
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

/// 能转成包的录制。
const RECORDING_EXTS: &[&str] = &["mcap", "bag", "db3"];
/// 一次区间读的上限：畸形的请求不能把内存吃光。
const MAX_RANGE: u64 = 64 * 1024 * 1024;

#[derive(Default)]
struct WindowFiles {
    dirs: BTreeSet<String>,
    bundle: Option<PathBuf>,
    pending: Option<String>,
}

/// Each native webview has separate recording file grants. Switching the
/// main window's bundle cannot invalidate or widen a review window's grants.
static WINDOW_FILES: Mutex<Option<BTreeMap<String, WindowFiles>>> = Mutex::new(None);

impl WindowFiles {
    fn has(&self, path: &str) -> bool {
        self.dirs.contains(path) || self.bundle.as_deref() == Some(Path::new(path))
    }
}

fn reserve_review_window(path: Option<String>) -> Result<String, String> {
    let mut windows = locked(&WINDOW_FILES);
    let windows = windows.get_or_insert_with(BTreeMap::new);
    if path
        .as_deref()
        .is_some_and(|path| !windows.get("main").is_some_and(|files| files.has(path)))
    {
        return Err("The main window has not opened this package".into());
    }
    let label = (1..=8)
        .map(|n| format!("review-{n}"))
        .find(|label| !windows.contains_key(label))
        .ok_or("Too many review windows")?;
    windows.insert(
        label.clone(),
        WindowFiles {
            pending: path,
            ..WindowFiles::default()
        },
    );
    Ok(label)
}

fn release_window(label: &str) {
    if let Some(windows) = locked(&WINDOW_FILES).as_mut() {
        windows.remove(label);
    }
}

/// 待打开的路径（文件关联：启动参数，或 macOS 上应用已经开着时又双击）。前端启动时来取一次，
/// 之后每收到一次 `xv-open-path` 事件再取——不往页面里 eval 脚本（内容安全策略下也不该这么做）。
static PENDING_OPEN: Mutex<Option<String>> = Mutex::new(None);

/// 锁里拿到的东西（-poison 时也照常取：里面只是个集合，坏了大不了重新打开）。
fn locked<T>(m: &Mutex<Option<T>>) -> std::sync::MutexGuard<'_, Option<T>> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn is_recording(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| RECORDING_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn classify(path: &Path) -> Result<(&'static str, Option<u64>), String> {
    if path.is_dir() {
        let kind = if path.join("index.bin").is_file() {
            "dir-package"
        } else {
            "dir"
        };
        return Ok((kind, None));
    }
    let meta = std::fs::metadata(path).map_err(|e| format!("路径不存在：{e}"))?;
    if !meta.is_file() {
        return Ok(("unknown", None));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if ext == "xvp" {
        // 单文件包是 zip（store）：看头四个字节，防着把名字叫 .xvp 的别的东西当包
        let mut head = [0u8; 4];
        let is_zip = std::fs::File::open(path)
            .and_then(|mut f| f.read_exact(&mut head))
            .map(|_| head.starts_with(b"PK\x03\x04"))
            .unwrap_or(false);
        return Ok((if is_zip { "bundle" } else { "unknown" }, Some(meta.len())));
    }
    let kind = if RECORDING_EXTS.contains(&ext.as_str()) {
        "recording"
    } else {
        "unknown"
    };
    Ok((kind, Some(meta.len())))
}

#[tauri::command]
fn probe_path(path: String) -> Result<serde_json::Value, String> {
    let (kind, size) = classify(Path::new(&path))?;
    Ok(serde_json::json!({ "kind": kind, "size": size }))
}

/// 扫描目录下能转的录制（批量转换的输入列表）。
#[tauri::command]
fn scan_recordings(dir: String) -> Result<serde_json::Value, String> {
    let d = PathBuf::from(&dir);
    let mut files: Vec<PathBuf> = std::fs::read_dir(&d)
        .map_err(|e| format!("读取目录失败：{e}"))?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_file() && is_recording(p))
        .collect();
    files.sort();
    let items: Vec<serde_json::Value> = files
        .iter()
        .map(|f| {
            serde_json::json!({
                "path": f.to_string_lossy(),
                "name": f.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                "size": std::fs::metadata(f).map(|m| m.len()).unwrap_or(0),
            })
        })
        .collect();
    Ok(serde_json::json!({ "files": items }))
}

/// 打开目录包：登记它（之后 `read_package_file` 才认这个路径），返回概况。
#[tauri::command]
fn open_package_dir(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<serde_json::Value, String> {
    open_directory(window.label(), path)
}

fn open_directory(label: &str, path: String) -> Result<serde_json::Value, String> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err(
            "不是目录包（traxis 桌面版打开的是目录包，单文件包走 open_bundle_file）".into(),
        );
    }
    let index_bytes =
        std::fs::read(root.join("index.bin")).map_err(|e| format!("读取 index.bin 失败：{e}"))?;
    let index =
        xv_format::PackageIndex::decode(&index_bytes).map_err(|e| format!("索引解码失败：{e}"))?;
    let stats = serde_json::json!({
        "path": path,
        "trackCount": index.tracks.len(),
        "channelCount": index.channels.len(),
        "messageCount": index.blocks.iter().map(|b| b.message_count).sum::<u64>(),
        "startNs": index.start_time_ns,
        "endNs": index.end_time_ns,
        "videoTracks": index
            .tracks
            .iter()
            .filter(|t| t.kind == xv_format::TrackKind::Video || t.kind == xv_format::TrackKind::Image)
            .map(|t| serde_json::json!({"id": t.track_id, "frames": t.frame_count, "bitrate": t.declared_bitrate}))
            .collect::<Vec<_>>(),
    });
    locked(&WINDOW_FILES)
        .get_or_insert_with(BTreeMap::new)
        .entry(label.to_owned())
        .or_default()
        .dirs
        .insert(path);
    Ok(stats)
}

/// 解析并授权一次包内读取：`rel` 为空读的是打开过的单文件包，否则是打开过的目录包里的文件。
/// 目录包里的文件名只能是包内的相对路径（不带 `..`、不是绝对路径、不是符号链接）。
fn authorized_file(label: &str, path: &str, rel: Option<&str>) -> Result<PathBuf, String> {
    let rel = rel.filter(|r| !r.is_empty());
    let allowed = locked(&WINDOW_FILES)
        .as_ref()
        .and_then(|windows| windows.get(label))
        .is_some_and(|files| match rel {
            Some(_) => files.dirs.contains(path),
            None => files.bundle.as_deref() == Some(Path::new(path)),
        });
    if !allowed {
        return Err(if rel.is_some() {
            "这个目录没有打开过"
        } else {
            "这个文件没有打开过"
        }
        .into());
    }
    let file = match rel {
        None => PathBuf::from(path),
        Some(rel) => {
            let rel_path = Path::new(rel);
            if rel_path.is_absolute()
                || !rel_path
                    .components()
                    .all(|c| matches!(c, Component::Normal(_)))
            {
                return Err("非法路径".into());
            }
            let file = Path::new(path).join(rel_path);
            if std::fs::symlink_metadata(&file)
                .map(|m| m.file_type().is_symlink())
                .unwrap_or(false)
            {
                return Err("包里不该有符号链接".into());
            }
            file
        }
    };
    Ok(file)
}

/// 读文件里的一段：一次最多 MAX_RANGE，读到文件尾就停。
fn read_range(
    label: &str,
    path: &str,
    rel: Option<&str>,
    offset: u64,
    len: u64,
) -> Result<Vec<u8>, String> {
    let file = authorized_file(label, path, rel)?;
    let mut f = std::fs::File::open(&file).map_err(|e| format!("打开失败：{e}"))?;
    f.seek(SeekFrom::Start(offset))
        .map_err(|e| format!("定位失败：{e}"))?;
    let len = len.min(MAX_RANGE) as usize;
    let mut buf = vec![0u8; len];
    let mut got = 0usize;
    while got < len {
        match f.read(&mut buf[got..]) {
            Ok(0) => break,
            Ok(n) => got += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(format!("读取失败：{e}")),
        }
    }
    buf.truncate(got);
    Ok(buf)
}

/// 读包内文件的某一段（二进制；前端按字节区间取，几个 GB 的 pack 不用整份过 IPC）。
/// `rel` 为空 = 打开过的单文件包本身；`len` 是字节数，一次最多 64MB，不够前端分几次取。
#[tauri::command]
fn read_package_file(
    window: tauri::WebviewWindow,
    path: String,
    rel: Option<String>,
    offset: u64,
    len: u32,
) -> Result<tauri::ipc::Response, String> {
    read_range(
        window.label(),
        &path,
        rel.as_deref(),
        offset,
        u64::from(len),
    )
    .map(tauri::ipc::Response::new)
}

/// 包内文件多长（前端的 HEAD）。
#[tauri::command]
fn file_len(
    window: tauri::WebviewWindow,
    path: String,
    rel: Option<String>,
) -> Result<u64, String> {
    package_file_len(window.label(), &path, rel.as_deref())
}

fn package_file_len(label: &str, path: &str, rel: Option<&str>) -> Result<u64, String> {
    let file = authorized_file(label, path, rel)?;
    std::fs::metadata(&file)
        .map(|m| m.len())
        .map_err(|e| format!("读取失败：{e}"))
}

/// 取走待打开的路径（取过就清）。
#[tauri::command]
fn take_open_path(window: tauri::WebviewWindow) -> Option<String> {
    take_window_path(window.label())
}

fn take_window_path(label: &str) -> Option<String> {
    if label == "main" {
        return locked(&PENDING_OPEN).take();
    }
    locked(&WINDOW_FILES)
        .as_mut()?
        .get_mut(label)?
        .pending
        .take()
}

/// 冒烟验收的观测点：发行流水线用环境变量 XV_SMOKE_RESULT 指一个文件，前端每打开成功一个包
/// （或打开失败）就往里追加一行，脚本据此判断安装包能不能用。平常运行不设这个变量，什么都不做。
#[tauri::command]
fn smoke_mark(line: String) -> Result<(), String> {
    let Ok(path) = std::env::var("XV_SMOKE_RESULT") else {
        return Ok(());
    };
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| format!("写不了冒烟结果文件：{e}"))?;
    writeln!(f, "{line}").map_err(|e| format!("写不了冒烟结果文件：{e}"))
}

/// 打开单文件包：登记它，之后前端按字节区间读。
#[tauri::command]
fn open_bundle_file(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<serde_json::Value, String> {
    open_bundle(window.label(), path)
}

fn open_bundle(label: &str, path: String) -> Result<serde_json::Value, String> {
    let (kind, size) = classify(Path::new(&path))?;
    if kind != "bundle" {
        return Err("不是单文件包（.xvp 里应当是个 zip）".into());
    }
    locked(&WINDOW_FILES)
        .get_or_insert_with(BTreeMap::new)
        .entry(label.to_owned())
        .or_default()
        .bundle = Some(PathBuf::from(&path));
    Ok(serde_json::json!({ "size": size }))
}

/// G3：批量转换取消标志（全局——同一时刻只跑一批）
static CONVERT_CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
fn convert_cancel() {
    CONVERT_CANCEL.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// 前端在选项里带了 ffmpeg 路径就用它（批量转换面板的输入框；安装包不捆绑 ffmpeg）。
fn apply_ffmpeg_option(opts: &serde_json::Value) {
    if let Some(program) = opts.get("ffmpeg").and_then(|v| v.as_str()) {
        xv_convert::set_ffmpeg_program(program);
    }
}

/// 前端的选项 → ConvertOptions。
/// opts: { video: bool, crf: u32, preset: string, gop: f64, codec: string, maxWidth?: number | null,
///        jpegPolicy?: "keep" | "transcode", force: bool, jobs: usize }
fn convert_options(opts: &serde_json::Value) -> xv_convert::ConvertOptions {
    xv_convert::ConvertOptions {
        shell: xv_convert::Shell::Dir,
        force: opts.get("force").and_then(|v| v.as_bool()).unwrap_or(false),
        video_enabled: opts.get("video").and_then(|v| v.as_bool()).unwrap_or(false),
        video_crf: opts.get("crf").and_then(|v| v.as_u64()).unwrap_or(24) as u32,
        video_preset: opts
            .get("preset")
            .and_then(|v| v.as_str())
            .unwrap_or("medium")
            .to_string(),
        video_gop_seconds: opts.get("gop").and_then(|v| v.as_f64()).unwrap_or(2.0),
        video_codec: opts
            .get("codec")
            .and_then(|v| v.as_str())
            .unwrap_or("hevc")
            .to_string(),
        video_max_width: opts
            .get("maxWidth")
            .and_then(|v| v.as_u64())
            .map(|w| w as u32),
        jpeg_policy: opts
            .get("jpegPolicy")
            .and_then(|v| v.as_str())
            .and_then(xv_convert::JpegPolicy::parse)
            .unwrap_or_default(),
        ..Default::default()
    }
}

/// 批量转换（spawn_blocking；进度经 Channel 推送）。
#[tauri::command]
async fn convert_batch(
    input_dir: String,
    output_dir: String,
    opts: serde_json::Value,
    on_progress: tauri::ipc::Channel<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    // blocking 的 IO 不能占主线程 → spawn_blocking；进度经 Channel 推给前端
    let task = tauri::async_runtime::spawn_blocking(move || {
        let _task = updates::TASKS
            .try_read()
            .map_err(|_| "update in progress".to_string())?;
        convert_batch_blocking(input_dir, output_dir, opts, &on_progress)
    });
    task.await.map_err(|e| format!("批处理任务失败：{e}"))?
}

fn convert_batch_blocking(
    input_dir: String,
    output_dir: String,
    opts: serde_json::Value,
    on_progress: &tauri::ipc::Channel<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let in_dir = PathBuf::from(&input_dir);
    let out_dir = PathBuf::from(&output_dir);
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("创建输出目录失败：{e}"))?;

    let mut files: Vec<PathBuf> = std::fs::read_dir(&in_dir)
        .map_err(|e| format!("读取输入目录失败：{e}"))?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_file() && is_recording(p))
        .collect();
    files.sort();
    if files.is_empty() {
        return Err("输入目录里没有录制（.mcap / .bag / .db3）".into());
    }

    apply_ffmpeg_option(&opts);
    let base = convert_options(&opts);
    let jobs = opts
        .get("jobs")
        .and_then(|v| v.as_u64())
        .unwrap_or(4)
        .max(1) as usize;

    // G3：重置取消标志，告知前端总数
    CONVERT_CANCEL.store(false, std::sync::atomic::Ordering::SeqCst);
    let _ = on_progress.send(serde_json::json!({ "phase": "start", "total": files.len() }));
    let mut results: Vec<serde_json::Value> = Vec::new();
    let mut cancelled = false;
    'batch: for chunk in files.chunks(jobs) {
        if CONVERT_CANCEL.load(std::sync::atomic::Ordering::SeqCst) {
            cancelled = true;
            break 'batch;
        }
        let handles: Vec<_> = chunk
            .iter()
            .map(|src| {
                let src = src.clone();
                let out = out_dir.join(format!(
                    "{}.xvp",
                    src.file_stem().unwrap_or_default().to_string_lossy()
                ));
                let o = base.clone();
                std::thread::spawn(move || {
                    let result = conversion_cache::convert(&src, &out, &o);
                    (src, out, result)
                })
            })
            .collect();
        for h in handles {
            if let Ok((src, out, r)) = h.join() {
                let ok = r.is_ok();
                match r {
                    Ok(msgs) => results.push(serde_json::json!({
                        "input": src.to_string_lossy(),
                        "output": out.to_string_lossy(),
                        "ok": true,
                        "skipped": msgs.is_none(),
                        "messages": msgs.unwrap_or(0),
                    })),
                    Err(e) => results.push(serde_json::json!({
                        "input": src.to_string_lossy(),
                        "output": out.to_string_lossy(),
                        "ok": false,
                        "error": e,
                    })),
                }
                let _ = on_progress.send(serde_json::json!({
                    "phase": "file-done",
                    "done": results.len(),
                    "total": files.len(),
                    "ok": ok,
                }));
            }
            // G3：可中断——取消后不再开新 chunk（在途的跑完）
            if CONVERT_CANCEL.load(std::sync::atomic::Ordering::SeqCst) {
                cancelled = true;
                break 'batch;
            }
        }
    }
    if cancelled {
        let _ = on_progress.send(serde_json::json!({ "phase": "cancelled", "done": results.len(), "total": files.len() }));
    } else {
        let _ = on_progress.send(
            serde_json::json!({ "phase": "done", "done": results.len(), "total": files.len() }),
        );
    }
    let ok_count = results.iter().filter(|r| r["ok"] == true).count();
    Ok(
        serde_json::json!({ "results": results, "okCount": ok_count, "total": results.len(), "cancelled": cancelled }),
    )
}

/// Convert user recordings in the application cache, including read-only sources.
#[tauri::command]
async fn convert_recording(
    app: tauri::AppHandle,
    path: String,
    opts: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let task = tauri::async_runtime::spawn_blocking(move || {
        let _task = updates::TASKS
            .try_read()
            .map_err(|_| "update in progress".to_string())?;
        let src = PathBuf::from(&path);
        if !src.is_file() || !is_recording(&src) {
            return Err("不是能转换的录制（.mcap / .bag / .db3）".to_string());
        }
        let cache = app
            .path()
            .app_cache_dir()
            .map_err(|e| e.to_string())?
            .join("recordings");
        let o = convert_options(&opts);
        let (out, count) = conversion_cache::open(&src, &cache, &o)?;
        Ok(
            serde_json::json!({ "output": out.to_string_lossy(), "reused": count.is_none(), "messages": count }),
        )
    });
    task.await.map_err(|e| format!("转换任务失败：{e}"))?
}

/// X6.2：播放工具的同步应答缓存。桥注入 X5.3 动作后，页面把自己的带 id 应答记进
/// `window.__xvApiReply`（见 App.tsx），再经这里的命令带回原生侧；桥在锁上等它。
static MCP_REPLY: Mutex<Option<(u64, serde_json::Value)>> = Mutex::new(None);
static MCP_REPLY_CV: std::sync::Condvar = std::sync::Condvar::new();

fn mcp_locked() -> std::sync::MutexGuard<'static, Option<(u64, serde_json::Value)>> {
    MCP_REPLY.lock().unwrap_or_else(|e| e.into_inner())
}

/// 页面把 X5.3 应答交回原生侧（桥注入后由 eval 出去的收集片段调用）。
#[tauri::command]
fn mcp_state_cache(payload: String) -> Result<(), String> {
    let v: serde_json::Value =
        serde_json::from_str(&payload).map_err(|e| format!("应答不是合法 JSON：{e}"))?;
    let id = v.get("id").and_then(|i| i.as_u64()).ok_or("应答缺 id")?;
    *mcp_locked() = Some((id, v));
    MCP_REPLY_CV.notify_all();
    Ok(())
}

/// 等指定 id 的应答（最多 timeout）；超时返回 None。
fn wait_mcp_reply(id: u64, timeout: std::time::Duration) -> Option<serde_json::Value> {
    let deadline = std::time::Instant::now() + timeout;
    let mut guard = mcp_locked();
    loop {
        if let Some((rid, v)) = guard.as_ref() {
            if *rid == id {
                return Some(v.clone());
            }
        }
        let left = deadline.checked_duration_since(std::time::Instant::now())?;
        let (g, _) = MCP_REPLY_CV
            .wait_timeout(guard, left)
            .unwrap_or_else(|e| e.into_inner());
        guard = g;
    }
}

/// 播放桥：把 X5.3 动作 postMessage 进主窗口，并等查看器自窗口的应答回路。
struct WebViewBridge {
    app: tauri::AppHandle,
    /// 注入请求的 id 序号（页面按 id 匹配应答，避免拿到上一条的旧应答）
    next_id: std::sync::atomic::AtomicU64,
}

impl xv_mcp::PlaybackBridge for WebViewBridge {
    fn send(&self, action: &str, payload: &serde_json::Value) -> Result<serde_json::Value, String> {
        let window = self
            .app
            .get_webview_window("main")
            .ok_or("主窗口不在了（应用已退出？）")?;
        let id = self
            .next_id
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            + 1;
        let mut msg = serde_json::json!({ "type": "xvdata.v2", "id": id, "action": action });
        if let Some(obj) = payload.as_object() {
            for (k, v) in obj {
                msg[k.as_str()] = v.clone();
            }
        }
        let text = serde_json::to_string(&msg).map_err(|e| format!("动作序列化失败：{e}"))?;
        window
            .eval(format!("window.postMessage({text}, '*');"))
            .map_err(|e| format!("注入 webview 失败：{e}"))?;
        // 应答回路：postMessage 到自己窗口，App 的监听器应答并记进 __xvApiReply；
        // 这段收集片段轮询到匹配 id 就经 invoke 交回 mcp_state_cache（最多 ~1.2s）
        let collect = format!(
            "(function w(n) {{ const r = window.__xvApiReply; \
             if (r && r.id === {id}) {{ try {{ window.__TAURI_INTERNALS__.invoke('mcp_state_cache', {{ payload: JSON.stringify(r) }}); }} catch {{}} }} \
             else if (n > 0) {{ setTimeout(() => w(n - 1), 100); }} \
             }})(12);"
        );
        window
            .eval(&collect)
            .map_err(|e| format!("注入收集片段失败：{e}"))?;
        wait_mcp_reply(id, std::time::Duration::from_millis(1500))
            .ok_or_else(|| "webview 没有应答（页面还没打开包？或不在前台）".to_string())
    }
}

/// X6.2：桌面端 MCP stdio 服务——与 `xvdata mcp`（X6.1）同一个协议与工具面，
/// 另加播放五工具（桥注入 WebView）。`xvdata-desktop --mcp` 或环境变量 XV_MCP=1 时开跑。
fn run_mcp_stdio(app: tauri::AppHandle) {
    use std::io::{BufRead as _, Write as _};
    let bridge = WebViewBridge {
        app,
        next_id: std::sync::atomic::AtomicU64::new(1),
    };
    let mut store = xv_mcp::PackageStore::default();
    let tools = xv_mcp::playback_tools_json();
    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<serde_json::Value>(&line) else {
            eprintln!("xvdata-desktop mcp：这一行不是合法 JSON（忽略）");
            continue;
        };
        if let Some(reply) =
            xv_mcp::handle_request_with_bridge(&msg, &mut store, Some(&bridge), Some(&tools))
        {
            println!("{}", serde_json::to_string(&reply).unwrap_or_default());
            let _ = std::io::stdout().flush();
        }
    }
}

/// G2：原生文件/目录对话框（走 dialog 插件；blocking API 不能在主线程 → async 命令）
#[tauri::command]
async fn pick_open_path(app: tauri::AppHandle, kind: String) -> Result<Option<String>, String> {
    let dialog = app.dialog().file();
    let picked = match kind.as_str() {
        "file" => dialog
            .add_filter("数据包与录制", &["xvp", "mcap", "bag", "db3"])
            .blocking_pick_file(),
        "dir" => dialog.blocking_pick_folder(),
        other => return Err(format!("未知 kind：{other}")),
    };
    Ok(picked.map(|p| p.to_string()))
}

/// 自己的文件类型声明（见 mime/xvdata.xml）。
const MIME_XML: &str = include_str!("../mime/xvdata.xml");

/// Linux：把文件类型登记到当前用户的 MIME 数据库（~/.local/share/mime/packages/）。
///
/// 安装包里的 .desktop 列了 MimeType，可系统不认识 .xvp / .bag / .db3 这几个类型的话，文件管理器
/// 不会把应用列进「打开方式」；打包器又只许往 /usr/lib/<应用>/ 里放东西，带不进系统的 MIME 目录。
/// 按 freedesktop 的规矩写一份声明、让 update-mime-database 刷新（没有这个命令就算了）。
/// 只动当前用户的数据目录；声明没变就不重复写。设了 XV_NO_MIME_REGISTER 就不做（便携用法）。
/// 哪一步失败都不影响启动。
#[cfg(target_os = "linux")]
fn register_mime_types() {
    if std::env::var_os("XV_NO_MIME_REGISTER").is_some() {
        return;
    }
    let data_home = match std::env::var_os("XDG_DATA_HOME") {
        Some(d) => Some(PathBuf::from(d)),
        None => std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")),
    };
    let Some(base) = data_home else {
        return;
    };
    let mime_dir = base.join("mime");
    let packages = mime_dir.join("packages");
    let file = packages.join("xvdata.xml");
    let unchanged = std::fs::read(&file)
        .map(|old| old == MIME_XML.as_bytes())
        .unwrap_or(false);
    // 声明是旧的 / 没有：重写并刷新（刷新失败的下次启动声明没变，靠缓存文件在不在补刷）
    let cache_ok = std::fs::metadata(mime_dir.join("mime.cache")).is_ok();
    if !(unchanged && cache_ok)
        && std::fs::create_dir_all(&packages)
            .and_then(|()| std::fs::write(&file, MIME_XML))
            .is_err()
    {
        return;
    }
    let _ = std::process::Command::new("update-mime-database")
        .arg(&mime_dir)
        .status();
}

/// macOS：应用已经开着时再双击文件，路径经 Opened 事件来（不重新走 argv）——记下并通知前端来取。
#[cfg(target_os = "macos")]
fn on_run_event(app: &tauri::AppHandle, event: &tauri::RunEvent) {
    use tauri::Emitter;
    if let tauri::RunEvent::Opened { urls } = event {
        if let Some(path) = urls.first().and_then(|u| u.to_file_path().ok()) {
            *locked(&PENDING_OPEN) = Some(path.to_string_lossy().into_owned());
            let _ = app.emit("xv-open-path", ());
        }
    }
}

/// Open an application-owned replay view. The frontend supplies an encoded
/// query, never a route, URL, or script for the new webview.
#[tauri::command]
async fn open_review_window(
    window: tauri::WebviewWindow,
    query: String,
    local_path: Option<String>,
) -> Result<(), String> {
    if window.label() != "main"
        || query.len() > 32 * 1024
        || query.is_empty()
        || !query
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"%&=+._~-".contains(&b))
    {
        return Err("Invalid review window".into());
    }
    let app = window.app_handle();
    let label = reserve_review_window(local_path)?;
    let app_url = tauri::WebviewUrl::App(PathBuf::from(format!("index.html?{query}")));
    tauri::WebviewWindowBuilder::new(app, &label, app_url)
        .title("Traxis")
        .inner_size(1152.0, 768.0)
        .build()
        .map(|_| ())
        .map_err(|error| {
            release_window(&label);
            error.to_string()
        })
}

fn main() {
    // G2：文件关联——双击 .xvp / .mcap / .bag / .db3 启动时路径在 argv 里，记下等前端来取
    let open_arg = std::env::args().nth(1).filter(|a| {
        Path::new(a)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| {
                matches!(
                    e.to_ascii_lowercase().as_str(),
                    "xvp" | "mcap" | "bag" | "db3"
                )
            })
            .unwrap_or(false)
    });
    // X6.2：--mcp（或 XV_MCP=1）= 桌面进程同时当 MCP stdio 服务（播放控制注入 WebView）
    let run_mcp = std::env::args().any(|a| a == "--mcp") || std::env::var_os("XV_MCP").is_some();
    tauri::Builder::default()
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                release_window(window.label());
            }
        })
        .manage(recording_save::Downloads::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            open_review_window,
            guides::open_panel_guide,
            guides::open_about_link,
            updates::update_info,
            updates::check_update,
            updates::download_update,
            updates::install_update,
            probe_path,
            open_package_dir,
            read_package_file,
            open_bundle_file,
            file_len,
            take_open_path,
            smoke_mark,
            scan_recordings,
            convert_batch,
            convert_cancel,
            convert_recording,
            pick_open_path,
            recording_save::recording_save_begin,
            recording_save::recording_save_chunk,
            recording_save::recording_save_finish,
            mcp_state_cache,
        ])
        .setup(move |app| {
            #[cfg(target_os = "linux")]
            register_mime_types();
            if let Some(path) = open_arg {
                *locked(&PENDING_OPEN) = Some(path);
            }
            if run_mcp {
                let handle = app.handle().clone();
                std::thread::spawn(move || run_mcp_stdio(handle));
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("tauri 启动失败")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            on_run_event(app, &event);
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recordings_are_recognized_case_insensitively() {
        for p in ["a.mcap", "b.BAG", "c.Db3", "dir/d.mcap"] {
            assert!(is_recording(Path::new(p)), "{p}");
        }
        for p in ["a.xvp", "a.xvp.mcap.bak", "mcap", ".mcap", "a.mcap.bak"] {
            // `.mcap`：没有 stem 的隐藏文件名，扩展名算不出来——不当录制
            assert!(!is_recording(Path::new(p)), "{p}");
        }
    }

    #[test]
    fn classify_tells_dirs_bundles_and_recordings_apart() {
        let tmp = std::env::temp_dir().join(format!("xv-desktop-classify-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("pkg.xvp")).unwrap();
        std::fs::write(tmp.join("pkg.xvp/index.bin"), b"x").unwrap();
        std::fs::create_dir_all(tmp.join("plain")).unwrap();
        std::fs::write(tmp.join("a.xvp"), b"PK\x03\x04rest").unwrap();
        std::fs::write(tmp.join("b.xvp"), b"nothere").unwrap();
        std::fs::write(tmp.join("rec.MCAP"), b"m").unwrap();
        let kind = |p: &str| classify(&tmp.join(p)).map(|(k, _)| k.to_string());
        assert_eq!(kind("pkg.xvp").as_deref(), Ok("dir-package"));
        assert_eq!(kind("plain").as_deref(), Ok("dir"));
        assert_eq!(kind("a.xvp").as_deref(), Ok("bundle"));
        assert_eq!(kind("b.xvp").as_deref(), Ok("unknown"));
        assert_eq!(kind("rec.MCAP").as_deref(), Ok("recording"));
        assert!(kind("missing").is_err());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// 面板里填的 ffmpeg 路径经选项设进去；没带这个选项时不动已设的。
    #[test]
    fn ffmpeg_option_sets_the_program() {
        apply_ffmpeg_option(&serde_json::json!({ "video": true, "ffmpeg": "/opt/ff/bin/ffmpeg" }));
        assert_eq!(xv_convert::ffmpeg_program(), "/opt/ff/bin/ffmpeg");
        apply_ffmpeg_option(&serde_json::json!({ "video": true }));
        assert_eq!(xv_convert::ffmpeg_program(), "/opt/ff/bin/ffmpeg");
        // 空串 = 清除，回到环境变量 / PATH
        apply_ffmpeg_option(&serde_json::json!({ "ffmpeg": "" }));
        assert_ne!(xv_convert::ffmpeg_program(), "/opt/ff/bin/ffmpeg");
    }

    /// X6.2：MCP 播放桥的应答缓存——页面交回的应答按 id 匹配取走；错 id / 超时拿不到。
    #[test]
    fn mcp_reply_cache_matches_by_id() {
        // 预置一条 id=7 的应答（mcp_state_cache 就是命令本体）
        mcp_state_cache(r#"{"id":7,"ok":true,"event":"state","timeNs":42}"#.into()).unwrap();
        let got = wait_mcp_reply(7, std::time::Duration::from_millis(500)).unwrap();
        assert_eq!(got["timeNs"], 42);
        assert!(
            wait_mcp_reply(99, std::time::Duration::from_millis(60)).is_none(),
            "别的 id 超时"
        );
        // 非法 JSON 报错、不落缓存
        assert!(mcp_state_cache("not-json".into()).is_err());
        assert!(
            wait_mcp_reply(7, std::time::Duration::from_millis(1)).is_some(),
            "旧应答还在"
        );
    }

    /// IPC 面的兜底：没打开过的路径读不了；`rel` 带路径穿越读不了。
    #[test]
    fn reads_are_restricted_to_opened_paths() {
        let tmp = std::env::temp_dir().join(format!("xv-desktop-ipc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("pkg")).unwrap();
        std::fs::create_dir_all(tmp.join("secret")).unwrap();
        std::fs::write(tmp.join("secret/key.txt"), b"top secret").unwrap();
        let pkg = tmp.join("pkg").to_string_lossy().into_owned();
        let secret = tmp.join("secret").to_string_lossy().into_owned();
        let read = |path: &str, rel: Option<&str>, off, len| {
            read_range("file-test", path, rel, off, len).map(|b| String::from_utf8(b).unwrap())
        };
        assert!(read(&pkg, Some("index.bin"), 0, 16).is_err(), "还没打开");

        let index = xv_format::PackageIndex::default().encode().unwrap();
        std::fs::write(tmp.join("pkg/index.bin"), &index).unwrap();
        std::fs::write(tmp.join("pkg/sidecar.json"), b"{}").unwrap();
        let stats = open_directory("file-test", pkg.clone()).unwrap();
        assert_eq!(stats["trackCount"], 0);
        assert_eq!(
            read_range("file-test", &pkg, Some("index.bin"), 0, 1 << 20).unwrap(),
            index
        );
        assert_eq!(read(&pkg, Some("sidecar.json"), 0, 16).as_deref(), Ok("{}"));
        assert_eq!(
            package_file_len("file-test", &pkg, Some("sidecar.json")).unwrap(),
            2
        );
        assert!(
            read(&pkg, Some("../secret/key.txt"), 0, 16).is_err(),
            "穿越"
        );
        assert!(
            read(&pkg, Some("sidecar.json/../../secret/key.txt"), 0, 16).is_err(),
            "穿越"
        );
        assert!(read(&pkg, Some("/etc/passwd"), 0, 16).is_err(), "绝对路径");
        assert!(
            read(&secret, Some("key.txt"), 0, 16).is_err(),
            "没打开过的目录"
        );
        assert!(package_file_len("file-test", &secret, Some("key.txt")).is_err());

        // 包里的符号链接不跟（包外的文件借链接读不出来）
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(tmp.join("secret/key.txt"), tmp.join("pkg/link.txt"))
                .unwrap();
            assert!(
                read(&pkg, Some("link.txt"), 0, 16).is_err()
                    || !read(&pkg, Some("link.txt"), 0, 16)
                        .unwrap()
                        .contains("secret"),
                "符号链接"
            );
        }

        // 单文件包：只认打开过的那一个；区间读在文件尾截断
        std::fs::write(tmp.join("a.xvp"), b"PK\x03\x04123456").unwrap();
        std::fs::write(tmp.join("b.xvp"), b"PK\x03\x04other").unwrap();
        let a = tmp.join("a.xvp").to_string_lossy().into_owned();
        let b = tmp.join("b.xvp").to_string_lossy().into_owned();
        assert!(read(&a, None, 0, 4).is_err(), "还没打开");
        open_bundle("file-test", a.clone()).unwrap();
        assert_eq!(read(&a, None, 4, 3).as_deref(), Ok("123"));
        assert_eq!(
            read(&a, None, 8, 100).as_deref(),
            Ok("56"),
            "越过文件尾就截断"
        );
        assert_eq!(package_file_len("file-test", &a, None).unwrap(), 10);
        assert!(
            read(&a, Some("index.bin"), 0, 4).is_err(),
            "单文件包没有包内路径"
        );
        assert!(read(&b, None, 0, 4).is_err(), "不是打开过的那一个");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn review_handoff_and_bundle_grants_are_isolated_per_window() {
        let root = std::env::temp_dir().join(format!("xv-desktop-review-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let a = root.join("first.xvp");
        let b = root.join("second.xvp");
        std::fs::write(&a, b"PK\x03\x04first").unwrap();
        std::fs::write(&b, b"PK\x03\x04second").unwrap();
        let a = a.to_string_lossy().into_owned();
        let b = b.to_string_lossy().into_owned();
        assert!(reserve_review_window(Some(a.clone())).is_err());
        open_bundle("main", a.clone()).unwrap();

        let review = reserve_review_window(Some(a.clone())).unwrap();
        let other = reserve_review_window(None).unwrap();
        assert_eq!(take_window_path(&other), None);
        assert_eq!(take_window_path(&review), Some(a.clone()));
        assert_eq!(take_window_path(&review), None);
        assert!(read_range(&review, &a, None, 4, 5).is_err());
        open_bundle(&review, a.clone()).unwrap();

        open_bundle("main", b.clone()).unwrap();
        assert_eq!(read_range(&review, &a, None, 4, 9).unwrap(), b"first");
        assert_eq!(read_range("main", &b, None, 4, 9).unwrap(), b"second");
        assert!(read_range(&review, &b, None, 4, 9).is_err());
        assert!(read_range("main", &a, None, 4, 9).is_err());

        release_window(&review);
        release_window(&other);
        release_window("main");
        assert!(read_range(&review, &a, None, 4, 9).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}
