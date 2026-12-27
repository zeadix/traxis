//! xvdata 的 MCP 服务（X6.1）：stdio 上讲 JSON-RPC 2.0（MCP 协议），工具面只读本地包：
//! `open` / `list_channels` / `series` / `query` / `export_clip` / `make_layout`。
//!
//! 帧格式：每行一条 JSON-RPC 消息（MCP stdio 传输）。协议只实现 MCP 的必需子集：
//! `initialize`、`notifications/initialized`、`tools/list`、`tools/call`、`ping`。
//! 客户端把 `xvdata mcp` 或 `xv-mcp` 配成 stdio server 即可访问本地录制。
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

pub const PROTOCOL_VERSION: &str = "2025-06-18";

/// 播放桥（X6.2）：桌面端把 MCP 的播放控制注入 WebView（X5.3 postMessage API）。
/// 桥由宿主注册（桌面 = 往 webview eval `window.postMessage(...)` 并等自窗口的应答回路；
/// stdio 单跑 = 无桥，播放工具返回「未连接」）。返回值是查看器的 X5.3 应答
/// （state payload：timeNs / playing / speed / t0 / t1 / src），工具原样回给 MCP 客户端。
pub trait PlaybackBridge: Send + Sync {
    fn send(&self, action: &str, payload: &serde_json::Value) -> Result<serde_json::Value, String>;
}

/// 无桥时的缺省：返回未连接错误。
pub struct NoBridge;
impl PlaybackBridge for NoBridge {
    fn send(
        &self,
        _action: &str,
        _payload: &serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        Err("播放控制只在桌面端（xvdata desktop）里可用：webview 未连接".into())
    }
}

pub struct OpenedPackage {
    pub index: xv_format::PackageIndex,
    pub root: PathBuf,
}

#[derive(Default)]
pub struct PackageStore {
    pub open: HashMap<String, OpenedPackage>,
    pub next_id: usize,
}

pub struct DirPacks {
    root: PathBuf,
    cache: Mutex<HashMap<String, Vec<u8>>>,
}

impl xv_query::PackBytes for DirPacks {
    fn pack_bytes(&self, pack_path: &str) -> Result<Vec<u8>, String> {
        let mut cache = self.cache.lock().unwrap();
        if let Some(b) = cache.get(pack_path) {
            return Ok(b.clone());
        }
        let bytes = std::fs::read(self.root.join(pack_path))
            .map_err(|e| format!("读取 {pack_path} 失败：{e}"))?;
        cache.insert(pack_path.to_string(), bytes.clone());
        Ok(bytes)
    }
}

fn pack_root<'a>(store: &'a PackageStore, pkg_id: &str) -> Result<&'a PathBuf, String> {
    store
        .open
        .get(pkg_id)
        .map(|o| &o.root)
        .ok_or_else(|| format!("package {pkg_id} 不存在（先 open）"))
}

fn read_index(root: &std::path::Path) -> Result<xv_format::PackageIndex, String> {
    let bytes =
        std::fs::read(root.join("index.bin")).map_err(|e| format!("读 index.bin 失败：{e}"))?;
    xv_format::PackageIndex::decode(&bytes).map_err(|e| format!("索引解码失败：{e}"))
}

/// 播放工具的清单（桌面端在 tools/list 里追加）。
pub fn playback_tools_json() -> serde_json::Value {
    serde_json::json!({
        "tools": [
            { "name": "playback_state", "description": "Playback state of the open desktop viewer: timeNs, playing, speed, t0, t1.", "inputSchema": { "type": "object", "properties": {} } },
            { "name": "playback_seek", "description": "Move the desktop viewer's playhead (nanoseconds).", "inputSchema": { "type": "object", "properties": { "t": { "type": "integer" } }, "required": ["t"] } },
            { "name": "playback_play", "description": "Resume playback in the desktop viewer.", "inputSchema": { "type": "object", "properties": {} } },
            { "name": "playback_pause", "description": "Pause the desktop viewer.", "inputSchema": { "type": "object", "properties": {} } },
            { "name": "playback_set_speed", "description": "Set the playback speed (0.1–16).", "inputSchema": { "type": "object", "properties": { "speed": { "type": "number", "minimum": 0.1, "maximum": 16 } }, "required": ["speed"] } }
        ]
    })
}

/// 播放工具的执行（桌面端桥）：把 X5.3 动作注入 webview，桥带回查看器应答。
pub fn playback_tool(
    bridge: &dyn PlaybackBridge,
    tool: &str,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let (action, payload): (&str, serde_json::Value) = match tool {
        "playback_state" => ("getState", serde_json::json!({})),
        "playback_seek" => (
            "seek",
            serde_json::json!({ "t": args.get("t").and_then(|v| v.as_u64()).ok_or("缺 t")? }),
        ),
        "playback_play" => ("play", serde_json::json!({})),
        "playback_pause" => ("pause", serde_json::json!({})),
        "playback_set_speed" => (
            "setSpeed",
            serde_json::json!({ "speed": args.get("speed").and_then(|v| v.as_f64()).filter(|s| (0.1..=16.0).contains(s)).ok_or("speed 超出 0.1–16")? }),
        ),
        other => return Err(format!("未知播放工具：{other}")),
    };
    bridge.send(action, &payload)
}

pub fn tools_json() -> serde_json::Value {
    serde_json::json!({
        "tools": [
            { "name": "open", "description": "Open an XVP recording package (directory with index.bin). Returns package info and a package id for the other tools.", "inputSchema": { "type": "object", "properties": { "path": { "type": "string", "description": "Path to the package directory" } }, "required": ["path"] } },
            { "name": "list_channels", "description": "List the channels of an opened package: id, topic, encoding, schema.", "inputSchema": { "type": "object", "properties": { "package": { "type": "string", "description": "Package id from open" } }, "required": ["package"] } },
            { "name": "series", "description": "One numeric series from a json channel (path like a.b.0.c) or __size for the message-size curve. Returns {times:[], values:[]}.", "inputSchema": { "type": "object", "properties": { "package": { "type": "string" }, "channel": { "type": "integer", "description": "Channel id" }, "path": { "type": "string", "description": "Field path or __size" }, "t0": { "type": "integer", "description": "Window start in ns (default package start)" }, "t1": { "type": "integer", "description": "Window end in ns (default package end)" } }, "required": ["package", "channel"] } },
            { "name": "query", "description": "Messages of a json channel in a time window, optionally filtered by the viewer's expression syntax. Returns {count, messages:[{t, message}]}.", "inputSchema": { "type": "object", "properties": { "package": { "type": "string" }, "channel": { "type": "integer" }, "t0": { "type": "integer" }, "t1": { "type": "integer" }, "filter": { "type": "string" }, "limit": { "type": "integer", "description": "Max messages (default 200)" } }, "required": ["package", "channel"] } },
            { "name": "export_clip", "description": "Export a time window of a package as MCAP. Returns the output file path.", "inputSchema": { "type": "object", "properties": { "package": { "type": "string" }, "t0": { "type": "integer" }, "t1": { "type": "integer" }, "topics": { "type": "string", "description": "Comma-separated topic list (default all non-video)" }, "out": { "type": "string", "description": "Output .mcap path (default /tmp/xv-mcp-clip.mcap)" } }, "required": ["package"] } },
            { "name": "make_layout", "description": "Build a minimal workspace layout JSON bound to the given channel (3D/Plot split or Plot only). Writes it as <pkg>/layout.json so the package opens with this layout.", "inputSchema": { "type": "object", "properties": { "package": { "type": "string" }, "channel": { "type": "integer" }, "mode": { "type": "string", "enum": ["scene_plot", "plot_only"] } }, "required": ["package", "channel"] } }
        ]
    })
}

pub fn tool_open(
    store: &mut PackageStore,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let path = args.get("path").and_then(|v| v.as_str()).ok_or("缺 path")?;
    let root = PathBuf::from(path);
    if !root.join("index.bin").is_file() {
        return Err(format!("不是 XVP 目录包：{path}（缺 index.bin）"));
    }
    let index = read_index(&root)?;
    let id = format!("p{}", store.next_id + 1);
    store.next_id += 1;
    let start_ns = index
        .blocks
        .iter()
        .map(|b| b.start_time_ns)
        .min()
        .unwrap_or(0);
    let end_ns = index
        .blocks
        .iter()
        .map(|b| b.end_time_ns)
        .max()
        .unwrap_or(0);
    let channels = index.channels.len();
    let tracks = index.tracks.len();
    store.open.insert(id.clone(), OpenedPackage { index, root });
    Ok(serde_json::json!({
        "package": id,
        "path": path,
        "channels": channels,
        "tracks": tracks,
        "start_ns": start_ns,
        "end_ns": end_ns,
    }))
}

pub fn tool_list_channels(
    store: &PackageStore,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let pkg_id = args
        .get("package")
        .and_then(|v| v.as_str())
        .ok_or("缺 package")?;
    let root = pack_root(store, pkg_id)?;
    let index = read_index(root)?;
    let list: Vec<serde_json::Value> = index
        .channels
        .iter()
        .map(|c| {
            let schema = index.schemas.iter().find(|s| s.schema_id == c.schema_id).map(|s| s.name.clone());
            serde_json::json!({ "id": c.channel_id, "topic": c.topic, "encoding": c.message_encoding, "schema": schema })
        })
        .collect();
    Ok(serde_json::json!({ "package": pkg_id, "channels": list }))
}

pub fn tool_series(
    store: &PackageStore,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let pkg_id = args
        .get("package")
        .and_then(|v| v.as_str())
        .ok_or("缺 package")?;
    let channel = args
        .get("channel")
        .and_then(|v| v.as_u64())
        .ok_or("缺 channel")? as u16;
    let root = pack_root(store, pkg_id)?.clone();
    let index = read_index(&root)?;
    let packs = DirPacks {
        root: root.clone(),
        cache: Mutex::new(HashMap::new()),
    };
    let ch = index
        .channels
        .iter()
        .find(|c| c.channel_id == channel)
        .ok_or("通道不存在")?;
    let t0 = args.get("t0").and_then(|v| v.as_u64()).unwrap_or_else(|| {
        index
            .blocks
            .iter()
            .map(|b| b.start_time_ns)
            .min()
            .unwrap_or(0)
    });
    let t1 = args.get("t1").and_then(|v| v.as_u64()).unwrap_or_else(|| {
        index
            .blocks
            .iter()
            .map(|b| b.end_time_ns)
            .max()
            .unwrap_or(u64::MAX)
    });
    let path = args
        .get("path")
        .and_then(|v| v.as_str())
        .unwrap_or("__size")
        .to_string();
    let is_json = ch.message_encoding.eq_ignore_ascii_case("json");
    if path != "__size" && !is_json {
        return Err(format!("通道 {channel} 非 json 编码：path 只能是 __size"));
    }
    let expr = match args.get("filter").and_then(|v| v.as_str()) {
        None | Some("") => None,
        Some(text) => Some(xv_query::parse(text).map_err(|e| format!("过滤表达式错误：{e}"))?),
    };
    let mut times: Vec<u64> = Vec::new();
    let mut values: Vec<f64> = Vec::new();
    xv_query::channel_messages(&index, &packs, channel, t0, t1, |t, data| {
        let v = if path == "__size" {
            Some(data.len() as f64)
        } else {
            xv_query::json_path_value(data, &path)
        };
        if let Some(v) = v {
            let pass = match &expr {
                Some(e) => {
                    let msg: Option<serde_json::Value> = if is_json {
                        serde_json::from_slice(data).ok()
                    } else {
                        None
                    };
                    xv_query::eval(e, msg.as_ref(), data.len()).truthy()
                }
                None => true,
            };
            if pass {
                times.push(t);
                values.push(v);
            }
        }
        Ok(true)
    })
    .map_err(|e| format!("遍历失败：{e}"))?;
    Ok(serde_json::json!({ "channel": channel, "path": path, "times": times, "values": values }))
}

pub fn tool_query(
    store: &PackageStore,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let pkg_id = args
        .get("package")
        .and_then(|v| v.as_str())
        .ok_or("缺 package")?;
    let channel = args
        .get("channel")
        .and_then(|v| v.as_u64())
        .ok_or("缺 channel")? as u16;
    let root = pack_root(store, pkg_id)?.clone();
    let index = read_index(&root)?;
    let packs = DirPacks {
        root: root.clone(),
        cache: Mutex::new(HashMap::new()),
    };
    let ch = index
        .channels
        .iter()
        .find(|c| c.channel_id == channel)
        .ok_or("通道不存在")?;
    if !ch.message_encoding.eq_ignore_ascii_case("json") {
        return Err(format!(
            "通道 {channel} 非 json 编码（原始消息请走 export_clip）"
        ));
    }
    let t0 = args.get("t0").and_then(|v| v.as_u64()).unwrap_or_else(|| {
        index
            .blocks
            .iter()
            .map(|b| b.start_time_ns)
            .min()
            .unwrap_or(0)
    });
    let t1 = args.get("t1").and_then(|v| v.as_u64()).unwrap_or_else(|| {
        index
            .blocks
            .iter()
            .map(|b| b.end_time_ns)
            .max()
            .unwrap_or(u64::MAX)
    });
    let filter = args.get("filter").and_then(|v| v.as_str()).unwrap_or("");
    let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(200) as usize;
    let expr = if filter.is_empty() {
        None
    } else {
        Some(xv_query::parse(filter).map_err(|e| format!("过滤表达式错误：{e}"))?)
    };
    let mut out: Vec<serde_json::Value> = Vec::new();
    xv_query::channel_messages(&index, &packs, channel, t0, t1, |t, data| {
        if out.len() >= limit {
            return Ok(false);
        }
        let msg: serde_json::Value =
            serde_json::from_slice(data).unwrap_or(serde_json::Value::Null);
        let pass = match &expr {
            Some(e) => xv_query::eval(e, Some(&msg), data.len()).truthy(),
            None => true,
        };
        if pass {
            out.push(serde_json::json!({ "t": t, "message": msg }));
        }
        Ok(true)
    })
    .map_err(|e| format!("遍历失败：{e}"))?;
    Ok(serde_json::json!({ "channel": channel, "count": out.len(), "messages": out }))
}

pub fn tool_make_layout(
    store: &PackageStore,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let pkg_id = args
        .get("package")
        .and_then(|v| v.as_str())
        .ok_or("缺 package")?;
    let channel = args
        .get("channel")
        .and_then(|v| v.as_u64())
        .ok_or("缺 channel")? as u16;
    let mode = args
        .get("mode")
        .and_then(|v| v.as_str())
        .unwrap_or("scene_plot");
    let root = pack_root(store, pkg_id)?.clone();
    let (windows, tree) = if mode == "plot_only" {
        (
            serde_json::json!({ "plot-1": { "id": "plot-1", "type": "plot", "bindId": channel, "title": "Plot" } }),
            serde_json::json!("plot-1"),
        )
    } else {
        (
            serde_json::json!({
                "scene3d-1": { "id": "scene3d-1", "type": "scene3d", "bindId": channel, "title": "3D 场景" },
                "plot-2": { "id": "plot-2", "type": "plot", "bindId": channel, "title": "Plot" }
            }),
            serde_json::json!({ "type": "split", "direction": "row", "children": ["scene3d-1", "plot-2"], "splitPercentages": [60, 40] }),
        )
    };
    let layout = serde_json::json!({
        "version": 2,
        "outerWindows": {
            "workspace": { "id": "workspace", "title": "工作区" },
            "settings": { "id": "settings", "title": "设置" },
            "layouts": { "id": "layouts", "title": "布局列表" },
            "timeline": { "id": "timeline", "title": "时间轴" }
        },
        "outerTree": { "type": "split", "direction": "column", "children": [
            { "type": "split", "direction": "row", "children": ["workspace", { "type": "split", "direction": "column", "children": ["settings", "layouts"], "splitPercentages": [55, 45] }], "splitPercentages": [78, 22] },
            "timeline"
        ], "splitPercentages": [85, 15] },
        "inner": { "version": 1, "windows": windows, "tree": tree }
    });
    let text = serde_json::to_string_pretty(&layout).map_err(|e| e.to_string())?;
    std::fs::write(root.join("layout.json"), text)
        .map_err(|e| format!("写 layout.json 失败：{e}"))?;
    Ok(
        serde_json::json!({ "written": root.join("layout.json").display().to_string(), "mode": mode, "channel": channel }),
    )
}

pub fn tool_export_clip(
    store: &PackageStore,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let pkg_id = args
        .get("package")
        .and_then(|v| v.as_str())
        .ok_or("缺 package")?;
    let root = pack_root(store, pkg_id)?.clone();
    let out = args
        .get("out")
        .and_then(|v| v.as_str())
        .unwrap_or("/tmp/xv-mcp-clip.mcap")
        .to_string();
    let mut cmd =
        std::process::Command::new(std::env::var("XV_CLI").unwrap_or_else(|_| "xvdata".into()));
    cmd.arg("export-mcap").arg(&root).arg("-o").arg(&out);
    if let Some(t0) = args.get("t0").and_then(|v| v.as_u64()) {
        cmd.arg("--t0").arg(t0.to_string());
    }
    if let Some(t1) = args.get("t1").and_then(|v| v.as_u64()) {
        cmd.arg("--t1").arg(t1.to_string());
    }
    if let Some(topics) = args.get("topics").and_then(|v| v.as_str()) {
        cmd.arg("--topics").arg(topics);
    }
    let output = cmd
        .output()
        .map_err(|e| format!("起不了 xvdata CLI（装了吗？或设 XV_CLI）：{e}"))?;
    if !output.status.success() {
        return Err(format!(
            "export-mcap 失败：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(
        serde_json::json!({ "out": out, "stdout": String::from_utf8_lossy(&output.stdout).trim().to_string() }),
    )
}

/// 处理一条 JSON-RPC 请求：Some(响应)（通知返回 None）。
/// `bridge`：桌面端注入 WebView 的播放桥（None = 播放工具报「未连接」）。
pub fn handle_request_with_bridge(
    msg: &serde_json::Value,
    store: &mut PackageStore,
    bridge: Option<&dyn PlaybackBridge>,
    extra_tools: Option<&serde_json::Value>,
) -> Option<serde_json::Value> {
    // Notifications never execute tools. Only the versioned JSON-RPC
    // envelope is supported, in both CLI and desktop transports.
    let id = msg.get("id")?;
    let error = |code: i32, message: &str| {
        Some(serde_json::json!({
            "jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}
        }))
    };
    if msg["jsonrpc"] != "2.0" || !(id.is_string() || id.is_number()) || !msg["method"].is_string()
    {
        return error(-32600, "Invalid JSON-RPC 2.0 request");
    }
    let method = msg["method"].as_str()?;
    let reply = |result: Result<serde_json::Value, String>| -> Option<serde_json::Value> {
        match result {
            Ok(v) => Some(serde_json::json!({ "jsonrpc":"2.0","id":id,"result":v })),
            Err(e) => error(-32000, &e),
        }
    };
    match method {
        "initialize" => {
            let params = &msg["params"];
            if params["protocolVersion"]
                .as_str()
                .is_none_or(|version| version.trim().is_empty())
                || !params["capabilities"].is_object()
                || !params["clientInfo"]["name"].is_string()
                || !params["clientInfo"]["version"].is_string()
            {
                return error(
                    -32602,
                    "Expected protocolVersion, capabilities and clientInfo",
                );
            }
            // A client proposing an unsupported version receives the only
            // supported version. It must check the reply before proceeding.
            reply(Ok(serde_json::json!({
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": { "tools": {"listChanged":false}, "experimental": {
                    "com.zeadix.traxis":{"playback":bridge.is_some()}
                }},
                "serverInfo": { "name": "xvdata-mcp", "version": env!("CARGO_PKG_VERSION") }
            })))
        }
        "ping" => reply(Ok(serde_json::json!({}))),
        "tools/list" => {
            let mut tools = tools_json();
            if let Some(slot) = tools.as_object_mut().filter(|_| bridge.is_some()) {
                let default_tools;
                let extra = match extra_tools {
                    Some(tools) => tools,
                    None => {
                        default_tools = playback_tools_json();
                        &default_tools
                    }
                };
                if let Some(list) = extra["tools"].as_array() {
                    slot["tools"] = serde_json::Value::Array(
                        slot["tools"]
                            .as_array()
                            .cloned()
                            .unwrap_or_default()
                            .into_iter()
                            .chain(list.iter().cloned())
                            .collect(),
                    );
                }
            }
            reply(Ok(tools))
        }
        "tools/call" => {
            let tool = msg
                .get("params")
                .and_then(|p| p.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let args = msg
                .get("params")
                .and_then(|p| p.get("arguments"))
                .cloned()
                .unwrap_or(serde_json::json!({}));
            if tool.starts_with("playback_") {
                let Some(bridge) = bridge else {
                    return reply(Err("播放控制只在桌面端（xvdata desktop）里可用".into()));
                };
                return match playback_tool(bridge, &tool, &args) {
                    Ok(v) => reply(Ok(
                        serde_json::json!({ "content": [{ "type": "text", "text": serde_json::to_string(&v).unwrap_or_default() }] }),
                    )),
                    Err(e) => reply(Ok(
                        serde_json::json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
                    )),
                };
            }
            let result = match tool.as_str() {
                "open" => tool_open(store, &args),
                "list_channels" => tool_list_channels(store, &args),
                "series" => tool_series(store, &args),
                "query" => tool_query(store, &args),
                "make_layout" => tool_make_layout(store, &args),
                "export_clip" => tool_export_clip(store, &args),
                other => Err(format!("未知工具：{other}")),
            };
            match result {
                Ok(v) => reply(Ok(
                    serde_json::json!({ "content": [{ "type": "text", "text": serde_json::to_string(&v).unwrap_or_default() }] }),
                )),
                Err(e) => reply(Ok(
                    serde_json::json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
                )),
            }
        }
        _ => error(-32601, "Method not found"),
    }
}

/// 处理一条 JSON-RPC 请求：Some(响应)（通知返回 None）。
pub fn handle_request(
    msg: &serde_json::Value,
    store: &mut PackageStore,
) -> Option<serde_json::Value> {
    handle_request_with_bridge(msg, store, None, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_list_series_query_over_a_real_package() {
        let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../apps/web/public/samples/drive");
        if !root.join("index.bin").is_file() {
            return;
        }
        let mut store = PackageStore::default();
        let info = tool_open(
            &mut store,
            &serde_json::json!({ "path": root.display().to_string() }),
        )
        .unwrap();
        let pkg_id = info
            .get("package")
            .and_then(|v| v.as_str())
            .unwrap()
            .to_string();
        assert!(
            info.get("channels").and_then(|v| v.as_u64()).unwrap() >= 6,
            "{info}"
        );
        let list = tool_list_channels(&store, &serde_json::json!({ "package": pkg_id })).unwrap();
        assert!(list["channels"].as_array().unwrap().len() >= 6);
        let json_id = list["channels"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["topic"] == "/mock/json" || c["topic"] == "/vehicle/state")
            .map(|c| c["id"].as_u64().unwrap())
            .expect("has json channel");
        let series = tool_series(
            &store,
            &serde_json::json!({ "package": pkg_id, "channel": json_id, "path": "__size" }),
        )
        .unwrap();
        assert!(series["times"].as_array().unwrap().len() > 10, "{series}");
        let q = tool_query(
            &store,
            &serde_json::json!({ "package": pkg_id, "channel": json_id, "limit": 5 }),
        )
        .unwrap();
        assert_eq!(q["messages"].as_array().unwrap().len(), 5);
        // make_layout 会写 <pkg>/layout.json：拷一份临时包再测，不碰入库的样例
        let tmp = std::env::temp_dir().join(format!("xv-mcp-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        for name in ["index.bin", "manifest.json"] {
            std::fs::copy(root.join(name), tmp.join(name)).unwrap();
        }
        // pack 文件让 query 用得到；make_layout 本身不需要
        for entry in std::fs::read_dir(root.join("tracks"))
            .unwrap()
            .filter_map(Result::ok)
        {
            let target = tmp.join("tracks").join(entry.file_name());
            std::fs::create_dir_all(target.parent().unwrap()).unwrap();
            std::fs::copy(entry.path(), target).unwrap();
        }
        let info2 = tool_open(
            &mut store,
            &serde_json::json!({ "path": tmp.display().to_string() }),
        )
        .unwrap();
        let pkg2 = info2
            .get("package")
            .and_then(|v| v.as_str())
            .unwrap()
            .to_string();
        let layout = tool_make_layout(
            &store,
            &serde_json::json!({ "package": pkg2, "channel": json_id, "mode": "plot_only" }),
        )
        .unwrap();
        assert!(layout["written"].as_str().unwrap().contains("layout.json"));
        assert!(std::fs::read_to_string(tmp.join("layout.json")).is_ok());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn protocol_replies_and_notifications() {
        let mut store = PackageStore::default();
        let init = handle_request(
            &serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion":PROTOCOL_VERSION, "capabilities":{}, "clientInfo":{"name":"test","version":"1"}} }),
            &mut store,
        )
        .unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], "xvdata-mcp");
        assert!(handle_request(
            &serde_json::json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
            &mut store
        )
        .is_none());
        let tools = handle_request(
            &serde_json::json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            &mut store,
        )
        .unwrap();
        assert!(tools["result"]["tools"].as_array().unwrap().len() >= 6);
        let bad = handle_request(
            &serde_json::json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "nope" } }),
            &mut store,
        )
        .unwrap();
        assert_eq!(bad["result"]["isError"], true);
    }
}

#[cfg(test)]
mod playback_tests {
    use super::*;
    use std::sync::Mutex as SyncMutex;

    struct FakeBridge {
        sent: SyncMutex<Vec<(String, serde_json::Value)>>,
    }
    impl FakeBridge {
        fn new() -> Self {
            Self {
                sent: SyncMutex::new(Vec::new()),
            }
        }
    }
    impl PlaybackBridge for FakeBridge {
        fn send(
            &self,
            action: &str,
            payload: &serde_json::Value,
        ) -> Result<serde_json::Value, String> {
            self.sent
                .lock()
                .unwrap()
                .push((action.to_string(), payload.clone()));
            // 模拟查看器的 X5.3 应答（state payload）
            Ok(
                serde_json::json!({ "event": "state", "timeNs": payload["t"].as_u64().unwrap_or(0), "playing": false }),
            )
        }
    }

    #[test]
    fn negotiation_and_playback_discovery_match_transport() {
        let mut store = PackageStore::default();
        let bridge = FakeBridge::new();
        for requested in [PROTOCOL_VERSION, "2024-11-05", "2099-01-01"] {
            let init = serde_json::json!({"jsonrpc":"2.0","id":"client","method":"initialize","params":{
                "protocolVersion":requested,"capabilities":{},"clientInfo":{"name":"probe","version":"1"}}});
            let cli = handle_request(&init, &mut store).unwrap();
            let desktop =
                handle_request_with_bridge(&init, &mut store, Some(&bridge), None).unwrap();
            for (response, playback) in [(cli, false), (desktop, true)] {
                assert_eq!(response["id"], "client");
                assert_eq!(response["result"]["protocolVersion"], PROTOCOL_VERSION);
                assert_eq!(
                    response["result"]["capabilities"]["experimental"]["com.zeadix.traxis"]
                        ["playback"],
                    playback
                );
            }
        }
        let bad = serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}});
        assert_eq!(
            handle_request(&bad, &mut store).unwrap()["error"]["code"],
            -32602
        );
        let list = serde_json::json!({"jsonrpc":"2.0","id":2,"method":"tools/list"});
        let cli = handle_request_with_bridge(&list, &mut store, None, Some(&playback_tools_json()))
            .unwrap();
        let desktop = handle_request_with_bridge(&list, &mut store, Some(&bridge), None).unwrap();
        assert_eq!(
            desktop["result"]["tools"].as_array().unwrap().len(),
            cli["result"]["tools"].as_array().unwrap().len() + 5
        );
        let mut play = serde_json::json!({"jsonrpc":"2.0","method":"tools/call","params":{"name":"playback_play"}});
        assert!(handle_request_with_bridge(&play, &mut store, Some(&bridge), None).is_none());
        play["id"] = 1.into();
        play["jsonrpc"] = "1.0".into();
        assert_eq!(
            handle_request_with_bridge(&play, &mut store, Some(&bridge), None).unwrap()["error"]
                ["code"],
            -32600
        );
        assert!(playback_tool(
            &bridge,
            "playback_set_speed",
            &serde_json::json!({"speed":17})
        )
        .is_err());
        assert!(bridge.sent.lock().unwrap().is_empty());
    }

    #[test]
    fn playback_tools_list_includes_five() {
        let extra = playback_tools_json();
        let mut store = PackageStore::default();
        let reply = handle_request_with_bridge(
            &serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
            &mut store,
            Some(&FakeBridge::new()),
            Some(&extra),
        )
        .unwrap();
        let names: Vec<&str> = reply["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        for n in [
            "playback_state",
            "playback_seek",
            "playback_play",
            "playback_pause",
            "playback_set_speed",
        ] {
            assert!(names.contains(&n), "缺 {n}：{names:?}");
        }
    }

    #[test]
    fn playback_seek_routes_through_the_bridge() {
        let bridge = FakeBridge::new();
        let mut store = PackageStore::default();
        let reply = handle_request_with_bridge(
            &serde_json::json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": "playback_seek", "arguments": { "t": 1_000_000_000 } } }),
            &mut store,
            Some(&bridge),
            None,
        )
        .unwrap();
        // 工具应答带查看器的 state payload（桥的返回值原样回给 MCP 客户端）
        assert_eq!(reply["result"]["isError"], serde_json::Value::Null);
        assert_eq!(reply["result"]["content"][0]["type"], "text");
        let payload: serde_json::Value =
            serde_json::from_str(reply["result"]["content"][0]["text"].as_str().unwrap_or(""))
                .unwrap_or_default();
        assert_eq!(payload["event"], "state");
        assert_eq!(payload["timeNs"], 1_000_000_000u64);
        // 桥收到的动作与参数
        let sent = bridge.sent.lock().unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].0, "seek");
        assert_eq!(sent[0].1["t"], 1_000_000_000u64);
    }

    #[test]
    fn playback_without_bridge_reports_error() {
        let mut store = PackageStore::default();
        let reply = handle_request_with_bridge(
            &serde_json::json!({ "jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": { "name": "playback_play" } }),
            &mut store,
            None,
            None,
        )
        .unwrap();
        assert!(
            reply.get("error").is_some() || reply["result"]["isError"] == serde_json::json!(true),
            "无桥时播放工具应报错：{reply}"
        );
    }
}
