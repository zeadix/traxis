//! `xvdata ext`：扩展包的打包与校验，以及对着静态注册表的安装管理（X1.1 / X1.7）。
//!
//! 扩展包 `.xvext` 是一个 zip（store）：根下有 `manifest.json`，入口脚本是一个 ES module（默认 `main.js`）。
//! 清单的校验规则与查看器端 `apps/web/src/extensions/manifest.ts` 是同一套——改一边要改另一边。
//!
//! 装进本机的一个目录（默认 `~/.xvdata/extensions`）：每个扩展一个 `<名字>-<版本>.xvext`，目录里另有一份
//! `index.json`（带 sha256 的静态注册表）。把这个目录用一个静态服务器提供出去，查看器就能把它当注册表用。
use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

pub const EXT_PERMISSIONS: [&str; 5] = [
    "data:read",
    "playback:control",
    "layout:read",
    "network",
    "storage",
];
pub const MAX_ENTRY_BYTES: usize = 4 * 1024 * 1024;
const SKIP_DIRS: [&str; 3] = ["node_modules", ".git", "dist"];
/// 脚手架（create-xvdata-extension）生成项目时带的工具文件，不属于扩展本身
const SKIP_FILES: [&str; 4] = [
    "pack.mjs",
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
];

#[derive(Debug)]
pub struct PackResult {
    pub out: PathBuf,
    pub entries: usize,
    pub bytes: usize,
    pub sha256: String,
    pub name: String,
    pub version: String,
}

#[derive(Debug)]
pub struct ManifestInfo {
    pub name: String,
    pub version: String,
    pub display_name: String,
    pub entry: String,
    pub permissions: Vec<String>,
    pub panels: usize,
    pub layers: usize,
    pub transforms: usize,
    pub data_sources: usize,
    pub themes: usize,
    pub description: Option<String>,
    pub homepage: Option<String>,
}

impl ManifestInfo {
    pub fn title(&self) -> String {
        self.display_name.clone()
    }
}

fn is_lower_id(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// 三段数字的主版本，可以带一段预发布 / 构建后缀（`0.1.0-beta.1`）；与查看器端的 VERSION_RE 是同一条规则
fn is_semver(s: &str) -> bool {
    let (core, suffix) = s
        .split_once(['-', '+'])
        .map(|(a, b)| (a, Some(b)))
        .unwrap_or((s, None));
    let parts: Vec<&str> = core.split('.').collect();
    let core_ok = parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.bytes().all(|c| c.is_ascii_digit()));
    let suffix_ok = suffix.is_none_or(|x| {
        !x.is_empty()
            && x.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'.'))
    });
    core_ok && suffix_ok
}

fn is_dependency_version(s: &str) -> bool {
    let core = s
        .strip_prefix(">=")
        .or_else(|| s.strip_prefix(['^', '~']))
        .unwrap_or(s);
    core.split('.').count() == 3
        && core.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 9
                && (part == "0" || !part.starts_with('0'))
                && part.bytes().all(|c| c.is_ascii_digit())
        })
}

fn str_field<'a>(o: &'a Value, k: &str) -> Option<&'a str> {
    o.get(k)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
}

fn list_field<'a>(o: &'a Value, k: &str, errors: &mut Vec<String>) -> Vec<&'a Value> {
    match o.get(k) {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(a)) => {
            if a.iter().any(|x| !x.is_object()) {
                errors.push(format!("{k} 必须是对象数组"));
                Vec::new()
            } else {
                a.iter().collect()
            }
        }
        Some(_) => {
            errors.push(format!("{k} 必须是对象数组"));
            Vec::new()
        }
    }
}

/// 校验一份清单（已经是 JSON 值）。通过返回摘要，否则把全部问题拼成一条错误。
pub fn validate_manifest(raw: &Value) -> Result<ManifestInfo, String> {
    let mut errors: Vec<String> = Vec::new();
    if !raw.is_object() {
        return Err("manifest.json 不是一个对象".into());
    }
    let name = str_field(raw, "name");
    match name {
        None => errors.push("缺 name".into()),
        Some(n) if !is_lower_id(n) => {
            errors.push(format!("name 只能是小写字母、数字与连字符：{n}"))
        }
        _ => {}
    }
    let version = str_field(raw, "version");
    match version {
        None => errors.push("缺 version".into()),
        Some(v) if !is_semver(v) => errors.push(format!("version 要是语义化版本（1.2.0）：{v}")),
        _ => {}
    }
    if !matches!(
        raw.get("engines").and_then(Value::as_str),
        Some("3.0.0" | ">=3.0.0" | "^3.0.0" | "~3.0.0")
    ) {
        errors.push("仅支持扩展 API v3，请在清单中声明 engines 为 >=3.0.0".into());
    }
    let mut permissions: Vec<String> = Vec::new();
    match raw.get("permissions") {
        None | Some(Value::Null) => {}
        Some(Value::Array(a)) => {
            for p in a {
                match p.as_str() {
                    Some(s) if EXT_PERMISSIONS.contains(&s) => {
                        if !permissions.iter().any(|x| x == s) {
                            permissions.push(s.to_string());
                        }
                    }
                    Some(s) => errors.push(format!("不认识的能力：{s}")),
                    None => errors.push("permissions 里只能是字符串".into()),
                }
            }
        }
        Some(_) => errors.push("permissions 必须是数组".into()),
    }
    if raw.get("contributes").is_some_and(|v| !v.is_object()) {
        errors.push("contributes 必须是对象".into());
    }
    let contributes = Value::Object(
        raw.get("contributes")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default(),
    );
    if let Some(raw_dependencies) = raw.get("dependencies") {
        if let Some(dependencies) = raw_dependencies.as_array().filter(|rows| rows.len() <= 16) {
            let mut seen = BTreeSet::new();
            if !dependencies.iter().all(|row| {
                row.as_object().is_some_and(|object| object.len() == 2)
                    && str_field(row, "name").is_some_and(|id| {
                        id.len() <= 128 && Some(id) != name && is_lower_id(id) && seen.insert(id)
                    })
                    && str_field(row, "version").is_some_and(is_dependency_version)
            }) || (!dependencies.is_empty() && contributes.get("models").is_some())
            {
                errors.push(
                    "扩展依赖需要有效且唯一的 name 与 version，模型资源包不能声明依赖".into(),
                );
            }
        } else {
            errors.push("dependencies 必须是最多包含 16 项的数组".into());
        }
    }
    let mut n_panels = 0usize;
    let mut n_layers = 0usize;
    let mut n_transforms = 0usize;
    let mut n_sources = 0usize;
    let mut n_themes = 0usize;
    /** 一条贡献项的标识：合法的小写标识就返回；否则记一条错误（`what` 是中文类别） */
    fn id_of(
        item: &Value,
        field: &str,
        what: &str,
        seen: &mut BTreeSet<String>,
        errors: &mut Vec<String>,
    ) -> Option<String> {
        let id = str_field(item, field);
        match id {
            Some(x) if is_lower_id(x) => {
                if seen.insert(x.to_string()) {
                    Some(x.to_string())
                } else {
                    errors.push(format!("{what}的 {field} 重复：{x}"));
                    None
                }
            }
            _ => {
                errors.push(format!(
                    "{what}的 {field} 只能是小写字母、数字与连字符：{}",
                    item.get(field)
                        .map(|v| v
                            .as_str()
                            .map(str::to_string)
                            .unwrap_or_else(|| v.to_string()))
                        .unwrap_or_default()
                ));
                None
            }
        }
    }
    let is_token = |k: &str| k.strip_prefix("--").is_some_and(is_lower_id);
    // 面板：type 不重复，title 必填
    let mut seen = BTreeSet::new();
    for p in list_field(&contributes, "panels", &mut errors) {
        let ty = id_of(p, "type", "面板", &mut seen, &mut errors);
        if ty.is_some() {
            if str_field(p, "title").is_some() {
                n_panels += 1;
            } else {
                errors.push(format!("面板 {} 缺 title", ty.unwrap_or_default()));
            }
        }
    }
    // 图层：name 不重复
    let mut seen = BTreeSet::new();
    for l in list_field(&contributes, "layers", &mut errors) {
        if id_of(l, "name", "图层", &mut seen, &mut errors).is_some() {
            n_layers += 1;
        }
    }
    // 消息转换：name 必填（不要求是小写标识），topicPattern 可省
    for t in list_field(&contributes, "transforms", &mut errors) {
        if str_field(t, "name").is_some() {
            n_transforms += 1;
        } else {
            errors.push("消息转换缺 name".into());
        }
    }
    // 数据源：id 不重复，title 必填
    let mut seen = BTreeSet::new();
    for d in list_field(&contributes, "dataSources", &mut errors) {
        let id = id_of(d, "id", "数据源", &mut seen, &mut errors);
        if id.is_some() {
            if str_field(d, "title").is_some() {
                n_sources += 1;
            } else {
                errors.push(format!("数据源 {} 缺 title", id.unwrap_or_default()));
            }
        }
    }
    // 皮肤：id 不重复，title 必填，tokens 是对象（键 --小写-连字符，值字符串）
    let mut seen = BTreeSet::new();
    for th in list_field(&contributes, "themes", &mut errors) {
        let id = id_of(th, "id", "皮肤", &mut seen, &mut errors);
        if id.is_none() {
            continue;
        }
        let id = id.unwrap_or_default();
        if str_field(th, "title").is_none() {
            errors.push(format!("皮肤 {id} 缺 title"));
        }
        match th.get("tokens").and_then(Value::as_object) {
            Some(tokens) => {
                let bad = tokens.iter().find(|(k, v)| !is_token(k) || !v.is_string());
                if let Some((k, _)) = bad {
                    errors.push(format!(
                        "皮肤 {id} 的令牌不合法（键要是 --小写-连字符，值要是字符串）：{k}"
                    ));
                } else if str_field(th, "title").is_some() {
                    n_themes += 1;
                }
            }
            None => errors.push(format!("皮肤 {id} 缺 tokens")),
        }
    }
    let panels = n_panels;
    let layers = n_layers;
    let transforms = n_transforms;
    let data_sources = n_sources;
    let themes = n_themes;

    // 可连的地址只接受内容安全策略的来源写法：不许引号、空白、分号、逗号
    let mut hosts = 0usize;
    if let Some(h) = raw.get("hosts") {
        match h {
            Value::Null => {}
            Value::Array(a) if a.iter().all(Value::is_string) => {
                for s in a.iter().filter_map(Value::as_str) {
                    if !is_csp_source(s) {
                        errors.push(format!("可连的地址只能是内容安全策略的来源写法（https://host[:port][/path]）：{s}"));
                    } else {
                        hosts += 1;
                    }
                }
            }
            _ => errors.push("hosts 必须是字符串数组".into()),
        }
    }
    if hosts > 0 && !permissions.iter().any(|p| p == "network") {
        errors.push("写了 hosts，但 permissions 里没有 network".into());
    }

    let entry = str_field(raw, "entry").unwrap_or("main.js").to_string();
    if entry.starts_with('/')
        || entry.contains("..")
        || !(entry.ends_with(".js") || entry.ends_with(".mjs"))
    {
        errors.push(format!("entry 要是包内相对路径的 .js / .mjs：{entry}"));
    }
    if !errors.is_empty() {
        return Err(format!("扩展清单不合法：\n  - {}", errors.join("\n  - ")));
    }
    let name = name.unwrap_or_default().to_string();
    Ok(ManifestInfo {
        display_name: str_field(raw, "displayName").unwrap_or(&name).to_string(),
        name,
        version: version.unwrap_or_default().to_string(),
        entry,
        permissions,
        panels,
        layers,
        transforms,
        data_sources,
        themes,
        description: str_field(raw, "description").map(str::to_string),
        homepage: str_field(raw, "homepage").map(str::to_string),
    })
}

/// 地址的语法（与查看器端 manifest.ts 的 CSP_SOURCE 是同一条规则）：
/// `scheme:`、`scheme://host[:port][/path]`；主机名以点分段，最左一段可以是 `*`（`https://*.example.com`）。
/// 引号、空白、分号、逗号、尖括号、花括号、方括号、反斜杠一律不许——这些能拼出别的策略指令。
/// 不支持 IPv6 字面量（要方括号）。
fn is_csp_source(s: &str) -> bool {
    if s.is_empty() || s.len() > 200 {
        return false;
    }
    let bad_path = |c: char| {
        c.is_whitespace()
            || matches!(
                c,
                '"' | '\'' | '`' | ';' | ',' | '<' | '>' | '\\' | '{' | '}' | '[' | ']'
            )
    };
    let (scheme, rest) = s.split_once(':').unwrap_or(("", ""));
    let mut cs = scheme.chars();
    let scheme_ok = cs.next().is_some_and(|c| c.is_ascii_alphabetic())
        && cs.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'));
    if !scheme_ok {
        return false;
    }
    let Some(rest) = rest.strip_prefix("//") else {
        return rest.is_empty();
    };
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };
    let (host, port) = authority.rsplit_once(':').unwrap_or((authority, ""));
    let host_ok = !host.is_empty()
        && host.split('.').enumerate().all(|(i, label)| {
            (i == 0 && label == "*")
                || (!label.is_empty()
                    && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        });
    let port_ok = port.is_empty() || port == "*" || port.bytes().all(|c| c.is_ascii_digit());
    // path 要么为空，要么以 / 开头
    let path_ok = (path.is_empty() || path.starts_with('/')) && !path.contains(bad_path);
    scheme_ok && host_ok && port_ok && path_ok
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let d = Sha256::digest(bytes);
    d.iter().map(|b| format!("{b:02x}")).collect()
}

/// 把目录打成扩展包。条目顺序确定：manifest.json 第一，其余按路径排序（同样的内容打出同样的字节）。
pub fn pack(dir: &Path, out: &Path) -> Result<PackResult, String> {
    if !dir.is_dir() {
        return Err(format!("不是目录：{}", dir.display()));
    }
    let manifest_bytes = std::fs::read(dir.join("manifest.json"))
        .map_err(|e| format!("读不到 {}/manifest.json：{e}", dir.display()))?;
    let raw: Value = serde_json::from_slice(&manifest_bytes)
        .map_err(|e| format!("manifest.json 不是合法的 JSON：{e}"))?;
    let info = validate_manifest(&raw)?;
    let out_abs = normalize(out);
    let mut files: BTreeMap<String, PathBuf> = BTreeMap::new();
    collect_files(dir, dir, &out_abs, &mut files)?;
    if !files.contains_key(&info.entry) {
        return Err(format!(
            "目录里没有入口文件 {}（清单的 entry 指向它）",
            info.entry
        ));
    }
    let mut w = xv_bundle::BundleWriter::new();
    w.add("manifest.json", &manifest_bytes)
        .map_err(|e| format!("打包失败：{e}"))?;
    for (rel, path) in &files {
        if rel == "manifest.json" {
            continue;
        }
        let data = std::fs::read(path).map_err(|e| format!("读取失败 {}：{e}", path.display()))?;
        if rel == &info.entry && data.len() > MAX_ENTRY_BYTES {
            return Err(format!(
                "入口文件太大（{:.1} MB，上限 4 MB）",
                data.len() as f64 / 1024.0 / 1024.0
            ));
        }
        w.add(rel, &data)
            .map_err(|e| format!("打包失败（{rel}）：{e}"))?;
    }
    let entries = w.entry_count();
    let bytes = w.finish().map_err(|e| format!("打包失败：{e}"))?;
    let sha256 = sha256_hex(&bytes);
    if let Some(parent) = out_abs.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("建不出目录 {}：{e}", parent.display()))?;
    }
    let partial = out_abs.with_extension("xvext.partial");
    std::fs::write(&partial, &bytes).map_err(|e| format!("写不出 {}：{e}", partial.display()))?;
    std::fs::rename(&partial, &out_abs)
        .map_err(|e| format!("改名失败 {}：{e}", out_abs.display()))?;
    Ok(PackResult {
        out: out_abs,
        entries,
        bytes: bytes.len(),
        sha256,
        name: info.name,
        version: info.version,
    })
}

/// 只读清单里的名字与版本（`pack` 不给 -o 时用来起默认文件名）
pub fn peek_name_version(dir: &Path) -> Result<(String, String), String> {
    let bytes = std::fs::read(dir.join("manifest.json"))
        .map_err(|e| format!("读不到 {}/manifest.json：{e}", dir.display()))?;
    let raw: Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("manifest.json 不是合法的 JSON：{e}"))?;
    let info = validate_manifest(&raw)?;
    Ok((info.name, info.version))
}

fn normalize(p: &Path) -> PathBuf {
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|c| c.join(p))
            .unwrap_or_else(|_| p.to_path_buf())
    }
}

fn collect_files(
    root: &Path,
    dir: &Path,
    out_file: &Path,
    into: &mut BTreeMap<String, PathBuf>,
) -> Result<(), String> {
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .map_err(|e| format!("读目录失败 {}：{e}", dir.display()))?
        .filter_map(Result::ok)
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let path = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.')
            || name.ends_with(".xvext")
            || SKIP_DIRS.contains(&name.as_str())
            || SKIP_FILES.contains(&name.as_str())
        {
            continue;
        }
        if path.is_dir() {
            collect_files(root, &path, out_file, into)?;
        } else if normalize(&path) != out_file {
            let rel = path
                .strip_prefix(root)
                .map(|r| r.to_string_lossy().replace('\\', "/"))
                .unwrap_or(name);
            into.insert(rel, path);
        }
    }
    Ok(())
}

/// 校验一个扩展包：zip 能读、清单合法、入口文件在（且不太大）。
pub fn validate(bytes: &[u8]) -> Result<(ManifestInfo, usize), String> {
    let reader = xv_bundle::BundleReader::parse(bytes)
        .map_err(|e| format!("不是扩展包（读不出 zip 的中央目录）：{e}"))?;
    let manifest = reader
        .entry_data("manifest.json")
        .map_err(|_| "包里没有 manifest.json".to_string())?;
    let raw: Value = serde_json::from_slice(manifest)
        .map_err(|e| format!("manifest.json 不是合法的 JSON：{e}"))?;
    let info = validate_manifest(&raw)?;
    let entry = reader
        .entry_data(&info.entry)
        .map_err(|_| format!("包里没有入口文件 {}", info.entry))?;
    if entry.len() > MAX_ENTRY_BYTES {
        return Err(format!(
            "入口文件太大（{:.1} MB，上限 4 MB）",
            entry.len() as f64 / 1024.0 / 1024.0
        ));
    }
    let mut names = reader
        .entries()
        .iter()
        .map(|e| e.name.as_str())
        .collect::<Vec<_>>();
    names.sort();
    if names
        .iter()
        .any(|n| n.starts_with('/') || n.split('/').any(|s| s == "..") || n.contains('\\'))
    {
        return Err("包里有不安全的条目名（绝对路径或 ..）".into());
    }
    Ok((info, entry.len()))
}

pub fn describe(info: &ManifestInfo, entry_bytes: usize, sha256: &str) -> String {
    let mut contrib = Vec::new();
    for (n, what) in [
        (info.panels, "面板"),
        (info.layers, "图层"),
        (info.transforms, "转换器"),
        (info.data_sources, "数据源"),
        (info.themes, "皮肤"),
    ] {
        if n > 0 {
            contrib.push(format!("{what} {n}"));
        }
    }
    format!(
        "{} {}{}\n  权限：{}\n  贡献：{}\n  入口：{}（{} 字节）\n  sha256：{}",
        info.name,
        info.version,
        if info.display_name != info.name {
            format!("（{}）", info.display_name)
        } else {
            String::new()
        },
        if info.permissions.is_empty() {
            "无".to_string()
        } else {
            info.permissions.join("、")
        },
        if contrib.is_empty() {
            "无".to_string()
        } else {
            contrib.join("、")
        },
        info.entry,
        entry_bytes,
        sha256,
    )
}

// ---- 本机的扩展目录与注册表 ----

/// 默认的扩展目录：`$XV_EXT_DIR`，否则家目录下的 `.xvdata/extensions`。
pub fn default_dir() -> PathBuf {
    if let Some(d) = std::env::var_os("XV_EXT_DIR") {
        return PathBuf::from(d);
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_default();
    home.join(".xvdata").join("extensions")
}

fn file_sha256(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("读取失败 {}：{e}", path.display()))?;
    Ok(sha256_hex(&bytes))
}

/// 目录里已经装了的：名字 → (版本, 文件名, 清单信息)
pub fn installed(dir: &Path) -> Result<BTreeMap<String, (String, PathBuf, ManifestInfo)>, String> {
    let mut out = BTreeMap::new();
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Ok(out),
    };
    for e in entries.filter_map(Result::ok) {
        let path = e.path();
        if path.extension().and_then(|x| x.to_str()) != Some("xvext") {
            continue;
        }
        let bytes = match std::fs::read(&path) {
            Ok(b) => b,
            Err(_) => continue,
        };
        if let Ok((info, _)) = validate(&bytes) {
            out.insert(
                info.name.clone(),
                (info.version.clone(), path.clone(), info),
            );
        }
    }
    Ok(out)
}

fn http_get(url: &str, max_bytes: usize) -> Result<Vec<u8>, String> {
    let resp = ureq::get(url)
        .timeout(Duration::from_secs(60))
        .call()
        .map_err(|e| format!("取 {url} 失败：{e}"))?;
    let mut buf = Vec::new();
    resp.into_reader()
        .take(max_bytes as u64 + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("下载 {url} 失败：{e}"))?;
    if buf.len() > max_bytes {
        return Err(format!("{url} 太大（超过 {} MB）", max_bytes / 1024 / 1024));
    }
    Ok(buf)
}

/// 读一份注册表（静态 JSON：{ schema: 1, extensions: [{ name, url, sha256, … }] }）。
pub fn read_registry(url: &str) -> Result<Vec<Value>, String> {
    let text = if url.starts_with("http://") || url.starts_with("https://") {
        String::from_utf8_lossy(&http_get(url, 4 * 1024 * 1024)?).into_owned()
    } else {
        std::fs::read_to_string(url).map_err(|e| format!("读不到注册表 {url}：{e}"))?
    };
    let v: Value =
        serde_json::from_str(&text).map_err(|e| format!("注册表不是合法的 JSON：{e}"))?;
    if v.get("schema").and_then(Value::as_i64) != Some(1) {
        return Err("这不是一份扩展注册表（要 { schema: 1, extensions: […] }）".into());
    }
    let list = v
        .get("extensions")
        .and_then(Value::as_array)
        .ok_or("这不是一份扩展注册表（要 { schema: 1, extensions: […] }）")?;
    if list
        .iter()
        .any(|e| str_field(e, "name").is_none() || str_field(e, "url").is_none())
    {
        return Err("注册表条目缺 name / url".into());
    }
    Ok(list.clone())
}

fn fetch_entry_bytes(entry: &Value, registry: &str) -> Result<Vec<u8>, String> {
    let url = str_field(entry, "url").unwrap_or_default();
    let url =
        if url.starts_with("http://") || url.starts_with("https://") || Path::new(&url).is_file() {
            url.to_string()
        } else {
            // 注册表里的相对地址：相对于注册表自己
            let base = registry.trim_end_matches('/');
            format!(
                "{}/{}",
                base.rsplit_once('/').map(|(a, _)| a).unwrap_or(""),
                url
            )
        };
    if Path::new(&url).is_file() {
        std::fs::read(&url).map_err(|e| format!("读取失败 {url}：{e}"))
    } else {
        http_get(&url, 64 * 1024 * 1024)
    }
}

/// 重写扩展目录里的 index.json（带 sha256 的静态注册表，地址是目录内的相对文件名）。
pub fn write_index(dir: &Path) -> Result<(), String> {
    let mut extensions = Vec::new();
    for (name, (version, path, info)) in installed(dir)? {
        extensions.push(json!({
            "name": name,
            "title": info.title(),
            "description": info.description,
            "version": version,
            "url": path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            "sha256": file_sha256(&path)?,
            "permissions": info.permissions,
            "homepage": info.homepage,
        }));
    }
    let index = json!({
        "schema": 1,
        "updated": chrono_now_date(),
        "extensions": extensions,
    });
    let text = serde_json::to_string_pretty(&index).map_err(|e| e.to_string())? + "\n";
    std::fs::write(dir.join("index.json"), text)
        .map_err(|e| format!("写不出 {}/index.json：{e}", dir.display()))
}

fn chrono_now_date() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // 只到日期：天数换成公历（民用历法公式），不带时区
    let days = (secs / 86_400) as i64;
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[derive(Debug)]
pub struct InstallOutcome {
    pub name: String,
    pub version: String,
    pub file: PathBuf,
    /// 同名的旧版本被替换掉了
    pub replaced: bool,
}

/// 把扩展包的字节装进目录：校验、（给了就）核对 sha256、去掉同名旧包、写入、重写 index.json。
pub fn install_bytes(
    dir: &Path,
    bytes: &[u8],
    expect_sha256: Option<&str>,
) -> Result<InstallOutcome, String> {
    let actual = sha256_hex(bytes);
    if let Some(want) = expect_sha256 {
        if !actual.eq_ignore_ascii_case(want.trim()) {
            return Err(format!("sha256 对不上：期望 {want}，实际 {actual}"));
        }
    }
    let (info, _) = validate(bytes)?;
    std::fs::create_dir_all(dir).map_err(|e| format!("建不出目录 {}：{e}", dir.display()))?;
    let mut replaced = false;
    for (name, (_, old, _)) in installed(dir)? {
        if name == info.name {
            std::fs::remove_file(&old)
                .map_err(|e| format!("删不掉旧版本 {}：{e}", old.display()))?;
            replaced = true;
        }
    }
    let file = dir.join(format!("{}-{}.xvext", info.name, info.version));
    std::fs::write(&file, bytes).map_err(|e| format!("写不出 {}：{e}", file.display()))?;
    write_index(dir)?;
    Ok(InstallOutcome {
        name: info.name,
        version: info.version,
        file,
        replaced,
    })
}

pub fn remove(dir: &Path, name: &str) -> Result<String, String> {
    let all = installed(dir)?;
    let Some((version, path, _)) = all.get(name) else {
        let mut known: Vec<&str> = all.keys().map(String::as_str).collect();
        known.sort();
        return Err(format!(
            "{} 里没有扩展 {name}{}",
            dir.display(),
            if known.is_empty() {
                String::new()
            } else {
                format!("（已安装：{}）", known.join("、"))
            }
        ));
    };
    let path = path.clone();
    let version = version.clone();
    std::fs::remove_file(&path).map_err(|e| format!("删不掉 {}：{e}", path.display()))?;
    write_index(dir)?;
    Ok(format!("已移除 {name} {version}"))
}

pub fn fetch_for_install(
    target: &str,
    registry: Option<&str>,
    expect: Option<&str>,
) -> Result<(Vec<u8>, Option<String>, String), String> {
    // 本地文件
    if Path::new(target).is_file() {
        let bytes = std::fs::read(target).map_err(|e| format!("读取失败 {target}：{e}"))?;
        let from = Path::new(target).display().to_string();
        return Ok((bytes, expect.map(str::to_string), from));
    }
    // 地址
    if target.starts_with("http://") || target.starts_with("https://") {
        let bytes = http_get(target, 64 * 1024 * 1024)?;
        let from = target.to_string();
        return Ok((bytes, expect.map(str::to_string), from));
    }
    // 名字：去注册表里找
    let registry = registry.ok_or(
        "按名字安装要给注册表地址：--registry <url>（或者直接给 .xvext 的地址 / 本地文件）",
    )?;
    let entries = read_registry(registry)?;
    let entry = entries
        .iter()
        .find(|e| str_field(e, "name") == Some(target))
        .ok_or_else(|| format!("注册表里没有 {target}"))?;
    let sha = str_field(entry, "sha256")
        .ok_or_else(|| format!("注册表条目 {target} 没带 sha256，不装来路不明的包"))?;
    Ok((
        fetch_entry_bytes(entry, registry)?,
        Some(sha.to_string()),
        registry.to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("xv-ext-test-{}-{}", std::process::id(), name));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    fn write_pkg(dir: &Path) {
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(
            dir.join("manifest.json"),
            r#"{"name":"demo-ext","engines":">=3.0.0","version":"0.1.0","permissions":["data:read"],"contributes":{"panels":[{"type":"hello","title":"Hello"}]}}"#,
        )
        .unwrap();
        std::fs::write(
            dir.join("main.js"),
            "xvdata.registerPanel('hello', { mount: (body) => { body.textContent = 'hi'; } });",
        )
        .unwrap();
        std::fs::write(dir.join("sub").join("logo.svg"), "<svg/>").unwrap();
        std::fs::write(dir.join(".hidden"), "x").unwrap();
        std::fs::create_dir_all(dir.join("node_modules")).unwrap();
        std::fs::write(dir.join("node_modules").join("x.js"), "x").unwrap();
    }

    #[test]
    fn pack_then_validate_round_trips_and_is_deterministic() {
        let root = tmp("pack");
        let src = root.join("src");
        write_pkg(&src);
        let a = pack(&src, &root.join("a.xvext")).unwrap();
        let b = pack(&src, &root.join("b.xvext")).unwrap();
        assert_eq!(a.sha256, b.sha256, "同样的内容要打出同样的字节");
        assert_eq!(
            a.entries, 3,
            "manifest.json、main.js、sub/logo.svg；点开头的与 node_modules 不进包"
        );
        let bytes = std::fs::read(&a.out).unwrap();
        let (info, entry_len) = validate(&bytes).unwrap();
        assert_eq!(info.name, "demo-ext");
        assert_eq!(info.entry, "main.js");
        assert_eq!(info.panels, 1);
        assert!(entry_len > 20);
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn only_api_three_packages_are_accepted() {
        let mut manifest = json!({"name":"engine-test","version":"2.0.0"});
        assert!(validate_manifest(&manifest)
            .unwrap_err()
            .contains("engines"));
        for target in ["*", "2.0.0", ">=2.0.0", "^2.0.0", ">=3.1.0", "4.0.0"] {
            manifest["engines"] = json!(target);
            assert!(validate_manifest(&manifest)
                .unwrap_err()
                .contains("engines"));
        }
        for target in ["3.0.0", "^3.0.0", "~3.0.0", ">=3.0.0"] {
            manifest["engines"] = json!(target);
            assert!(validate_manifest(&manifest).is_ok());
        }
    }

    #[test]
    fn invalid_manifests_are_rejected_with_every_problem() {
        let bad = json!({"name": "Bad Name", "permissions": ["fly"], "contributes": {"panels": [{"type": "x"}]}, "entry": "../evil.js"});
        let err = validate_manifest(&bad).unwrap_err();
        assert!(err.contains("name 只能是"), "{err}");
        assert!(err.contains("不认识的能力：fly"), "{err}");
        assert!(err.contains("缺 title"), "{err}");
        assert!(err.contains("entry 要是"), "{err}");
        let hosts_no_network = json!({"name": "a", "engines": ">=3.0.0", "version": "1.0.0", "hosts": ["https://x.example"]});
        assert!(validate_manifest(&hosts_no_network)
            .unwrap_err()
            .contains("没有 network"));
        let inject = json!({"name": "a", "engines": ">=3.0.0", "version": "1.0.0", "permissions": ["network"], "hosts": ["https://a.b; script-src *"]});
        assert!(validate_manifest(&inject).unwrap_err().contains("来源写法"));
        let ok = json!({"name": "a", "engines": ">=3.0.0", "version": "1.0.0", "permissions": ["network"], "hosts": ["https://*.example.com", "wss://robot:9001"]});
        assert!(
            validate_manifest(&ok).is_ok(),
            "{:?}",
            validate_manifest(&ok).err()
        );
        for good in [
            "https:",
            "https://robot",
            "http://localhost:8080/api/v1",
            "wss://*.example.com:9001/ws",
            "https://*",
        ] {
            assert!(is_csp_source(good), "{good} 应当算合法的来源");
        }
        for bad in [
            "https://",
            "https://*..com",
            "https://a.*.com",
            "https://x:abc",
            "https://x y",
            "https://x/'self'",
            "robot",
            "*",
        ] {
            assert!(!is_csp_source(bad), "{bad} 不应当算合法的来源");
        }
        assert!(
            is_semver("1.2.3")
                && is_semver("0.1.0-beta.1")
                && !is_semver("1.2")
                && !is_semver("v1.2.3")
        );
    }

    #[test]
    fn missing_entry_is_an_error() {
        let root = tmp("noentry");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("manifest.json"),
            r#"{"name":"demo-ext","engines":">=3.0.0","version":"0.1.0"}"#,
        )
        .unwrap();
        let err = pack(&root, &root.join("out.xvext")).unwrap_err();
        assert!(err.contains("没有入口文件"), "{err}");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn install_manage_remove_round_trip() {
        let root = tmp("install");
        let src = root.join("src");
        write_pkg(&src);
        let pkg = pack(&src, &root.join("demo.xvext")).unwrap();
        let dir = root.join("exts");
        let bytes = std::fs::read(&pkg.out).unwrap();
        let wrong = install_bytes(&dir, &bytes, Some("0000"));
        assert!(wrong.unwrap_err().contains("sha256 对不上"));
        let ok = install_bytes(&dir, &bytes, Some(&pkg.sha256)).unwrap();
        assert_eq!(ok.name, "demo-ext");
        assert!(dir.join("demo-ext-0.1.0.xvext").is_file());
        let index: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("index.json")).unwrap())
                .unwrap();
        assert_eq!(index["schema"], 1);
        assert_eq!(index["extensions"][0]["name"], "demo-ext");
        assert_eq!(index["extensions"][0]["sha256"], pkg.sha256);
        assert_eq!(index["extensions"][0]["url"], "demo-ext-0.1.0.xvext");
        // 再装一个新版本：旧包被替换
        std::fs::write(
            src.join("manifest.json"),
            r#"{"name":"demo-ext","engines":">=3.0.0","version":"0.2.0"}"#,
        )
        .unwrap();
        let pkg2 = pack(&src, &root.join("demo2.xvext")).unwrap();
        install_bytes(&dir, &std::fs::read(&pkg2.out).unwrap(), None).unwrap();
        assert!(!dir.join("demo-ext-0.1.0.xvext").exists());
        assert!(dir.join("demo-ext-0.2.0.xvext").is_file());
        assert!(remove(&dir, "demo-ext").unwrap().contains("已移除"));
        assert!(remove(&dir, "demo-ext").unwrap_err().contains("没有扩展"));
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(19_723), (2024, 1, 1));
        std::fs::remove_dir_all(&root).unwrap();
    }
}
