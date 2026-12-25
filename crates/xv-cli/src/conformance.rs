//! 格式一致性向量（R2）：第三方实现照着 `format/conformance/` 自测「读对了没有」。
//!
//! 每个向量声明一个检查与一个预期。有效向量的预期是**应有的解码结果**（摘要），损坏向量的
//! 预期是**应被拒绝的原因类别**：
//!
//! | check              | 输入   | 做什么 |
//! | ---                | ---    | --- |
//! | `index.decode`     | index.bin | 解出 PackageIndex |
//! | `block.decode`     | 一个块 | 解块头与 cell 表，核对负载 CRC，未压缩的块逐条读消息 |
//! | `package.validate` | 目录包 | 解索引、结构校验、逐块 CRC 与读消息、核对 manifest |
//! | `bundle.verify`    | `.xvp` | 同上，经 zip 寻址，外加逐条目 CRC |
//!
//! `run` 对照 expect.json 检查一个目录；`generate` 用参考实现生成向量与 expect.json
//! （`cargo run -p xv-cli --example gen_conformance`）。生成时的预期是手写的：参考实现算出来
//! 的结果与手写预期不一致就直接报错——不让「实现现状」悄悄变成「规范」。

use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use xv_bundle::{BundleReader, BundleWriter};
use xv_format::crc::crc32;
use xv_format::{BlockHeader, Compression, FormatError, PackageIndex, TrackKind, TrackRecord};

use crate::validate;

pub const FORMAT: &str = "xv-conformance/1";
pub const EXPECT_FILE: &str = "expect.json";
/// 这一代格式的向量放在这个子目录。出了新一代就另开目录；旧目录只追加、不修改。
pub const GENERATION_DIR: &str = "gen2";

/// 一组文件：路径 → 内容。生成时是「相对向量路径的文件」，检查时是「包里的文件」。
type Files = Vec<(String, Vec<u8>)>;
type Pkg = BTreeMap<String, Vec<u8>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Check {
    IndexDecode,
    BlockDecode,
    PackageValidate,
    BundleVerify,
}

impl Check {
    pub fn name(self) -> &'static str {
        match self {
            Self::IndexDecode => "index.decode",
            Self::BlockDecode => "block.decode",
            Self::PackageValidate => "package.validate",
            Self::BundleVerify => "bundle.verify",
        }
    }

    fn parse(s: &str) -> Option<Self> {
        [
            Self::IndexDecode,
            Self::BlockDecode,
            Self::PackageValidate,
            Self::BundleVerify,
        ]
        .into_iter()
        .find(|c| c.name() == s)
    }
}

/// 检查没过。`class` 是稳定的短标识：解码错误取自 FormatError 的类别，校验错误就是 validate 的 code。
#[derive(Clone, Debug, PartialEq, Eq)]
struct Rejected {
    class: &'static str,
    detail: String,
}

impl Rejected {
    fn new(class: &'static str, detail: impl Into<String>) -> Self {
        Self {
            class,
            detail: detail.into(),
        }
    }
}

/// FormatError → 类别。第三方实现不必有同样的错误类型，只要在这一类上拒绝。
fn class_of(e: &FormatError) -> &'static str {
    match e {
        FormatError::UnexpectedEof => "unexpected-eof",
        FormatError::InvalidMagic => "invalid-magic",
        FormatError::UnsupportedVersion(_) => "unsupported-version",
        FormatError::BadHeaderLength { .. } => "bad-header-length",
        FormatError::InvalidCompressionCode(_) => "invalid-compression-code",
        FormatError::InvalidTrackKind(_) => "invalid-track-kind",
        FormatError::HeaderCrcMismatch { .. } => "header-crc",
        FormatError::PayloadCrcMismatch { .. } => "payload-crc",
        FormatError::LengthMismatch { .. } => "length-mismatch",
        FormatError::InconsistentIndex(_) | FormatError::InconsistentBlock(_) => "inconsistent",
        FormatError::MessageTooLarge(_) => "message-too-large",
        FormatError::Io(_) => "io",
    }
}

fn reject(e: FormatError) -> Rejected {
    Rejected::new(class_of(&e), e.to_string())
}

fn io_err(path: &Path, e: std::io::Error) -> Rejected {
    Rejected::new("io", format!("{}：{e}", path.display()))
}

// ---------------------------------------------------------------- 摘要

/// u64 一律写成十进制字符串：JSON 数字在 JavaScript 里只有 53 位精度，纳秒时间戳会丢。
fn u64s(v: u64) -> Value {
    v.to_string().into()
}

fn hex(u: u32) -> String {
    format!("{u:08x}")
}

fn kind_name(k: TrackKind) -> &'static str {
    match k {
        TrackKind::Video => "video",
        TrackKind::Image => "image",
        TrackKind::PointCloud => "pointcloud",
        TrackKind::Midrate => "midrate",
        TrackKind::State => "state",
    }
}

fn compression_name(c: Compression) -> &'static str {
    match c {
        Compression::None => "none",
        Compression::Zstd => "zstd",
        Compression::ZstdDict => "zstd-dict",
        Compression::Meshopt => "meshopt",
        Compression::Draco => "draco",
        Compression::PerMessage => "per-message",
    }
}

/// 一个文件的身份证：字节数与 CRC32（格式自己的校验原语，够认出「文件被改过」）。
fn file_identity(bytes: &[u8]) -> Value {
    json!({ "size": bytes.len(), "crc32": hex(crc32(bytes)) })
}

/// 第 `i` 条 GOP / 帧属于哪条轨：区间 first..first+count 覆盖它的那条。
fn owner(
    idx: &PackageIndex,
    first: impl Fn(&TrackRecord) -> u64,
    count: impl Fn(&TrackRecord) -> u64,
    i: usize,
) -> Value {
    idx.tracks
        .iter()
        .find(|t| (first(t)..first(t) + count(t)).contains(&(i as u64)))
        .map(|t| json!(t.track_id))
        .unwrap_or(Value::Null)
}

/// 解出来的索引应有的样子（字段名与规范 §3 对齐；id 类的小整数是数字，其余整数都是字符串）。
pub fn index_summary(idx: &PackageIndex) -> Value {
    let file = |id: u64| {
        idx.file_paths
            .get(id as usize)
            .map(|p| json!(p))
            .unwrap_or(Value::Null)
    };
    json!({
        "source_file_size": u64s(idx.source_file_size),
        "start_ns": u64s(idx.start_time_ns),
        "end_ns": u64s(idx.end_time_ns),
        "file_paths": idx.file_paths,
        "schemas": idx.schemas.iter().map(|s| json!({
            "id": s.schema_id, "name": s.name, "encoding": s.encoding,
            "data_len": s.data.len(), "data_crc32": hex(crc32(&s.data)),
        })).collect::<Vec<_>>(),
        "channels": idx.channels.iter().map(|c| json!({
            "id": c.channel_id, "topic": c.topic, "schema_id": c.schema_id,
            "message_encoding": c.message_encoding,
            // 未入轨通道的 track_id 是 0xFFFFFFFF
            "track_id": if c.track_id == xv_format::UNASSIGNED_TRACK { Value::Null } else { json!(c.track_id) },
        })).collect::<Vec<_>>(),
        "tracks": idx.tracks.iter().map(|t| json!({
            "id": t.track_id, "kind": kind_name(t.kind), "codec": t.codec, "codec_config": t.codec_config,
            "channels": t.channel_ids,
            "block_first": t.block_first, "block_count": t.block_count,
            "gop_first": t.gop_first, "gop_count": t.gop_count,
            "frame_first": u64s(t.frame_first), "frame_count": u64s(t.frame_count),
            "block_target_ms": t.block_target_ms,
            "declared_bitrate": u64s(t.declared_bitrate), "gop_ns": u64s(t.gop_ns),
            "extradata_len": t.extradata.len(), "extradata_crc32": hex(crc32(&t.extradata)),
            "dict_id": t.dict_id,
        })).collect::<Vec<_>>(),
        "blocks": idx.blocks.iter().map(|b| json!({
            "track_id": b.track_id, "file": file(b.pack_path_id),
            "offset": u64s(b.pack_offset), "length": u64s(b.block_length),
            "start_time_ns": u64s(b.start_time_ns), "end_time_ns": u64s(b.end_time_ns),
            "message_count": u64s(b.message_count),
            "uncompressed_size": u64s(b.uncompressed_size), "stored_size": u64s(b.stored_size),
            "compression": compression_name(b.compression), "flags": u64s(b.flags),
        })).collect::<Vec<_>>(),
        "gops": idx.gops.iter().enumerate().map(|(i, g)| json!({
            "track_id": owner(idx, |t| u64::from(t.gop_first), |t| u64::from(t.gop_count), i),
            "start_pts_ns": u64s(g.start_pts_ns), "frame_count": u64s(g.frame_count),
            "file": file(g.pack_path_id), "offset": u64s(g.pack_offset), "byte_length": u64s(g.byte_length),
        })).collect::<Vec<_>>(),
        "frames": idx.frames.iter().enumerate().map(|(i, f)| json!({
            "track_id": owner(idx, |t| t.frame_first, |t| t.frame_count, i),
            "pts_ns": u64s(f.pts_ns), "dts_ns": u64s(f.dts_ns),
            "byte_offset": u64s(f.byte_offset), "byte_length": u64s(f.byte_length),
            "keyframe": f.is_keyframe(),
        })).collect::<Vec<_>>(),
        "dicts": idx.dicts.iter().map(|d| json!({
            "id": d.dict_id, "file": file(d.file_path_id), "length": u64s(d.length),
        })).collect::<Vec<_>>(),
    })
}

/// 块头 96 字节之后是 cell 表，负载紧随其后（规范 §5.2）。
fn payload_start(h: &BlockHeader) -> usize {
    96 + h.cell_table_length as usize
}

/// 一个块应有的样子：块头字段、cell 表、消息（未压缩的块）、负载 CRC 是否对得上。
fn block_summary(bytes: &[u8]) -> Result<Value, Rejected> {
    let h = BlockHeader::decode(bytes).map_err(reject)?;
    let start = payload_start(&h);
    let end = start + h.stored_size as usize;
    let payload = bytes.get(start..end).ok_or_else(|| {
        Rejected::new(
            "block.payload_range",
            format!("负载区间越界：{start}..{end}"),
        )
    })?;
    // 负载 CRC 覆盖「各 cell 未压缩字节拼接」；未压缩的块就是存储负载本身
    if h.compression == Compression::None && crc32(payload) != h.payload_crc32 {
        return Err(Rejected::new(
            "payload-crc",
            format!(
                "payload crc mismatch: expected {:#x}, found {:#x}",
                h.payload_crc32,
                crc32(payload)
            ),
        ));
    }
    let mut cells_json = Value::Null;
    let mut messages_json = Value::Null;
    if h.cell_table_length > 0 {
        let table = bytes
            .get(h.cell_table_offset as usize..(h.cell_table_offset + h.cell_table_length) as usize)
            .ok_or_else(|| Rejected::new("block.cell_table", "cell 表区间越界"))?;
        let cells = xv_format::decode_cell_table(table, h.start_time_ns).map_err(reject)?;
        cells_json = cells
            .iter()
            .map(|c| {
                json!({
                    "channel_id": c.channel_id, "message_count": u64s(c.message_count),
                    "start_time_ns": u64s(c.start_time_ns), "duration_ns": u64s(c.duration_ns),
                    "uncompressed_size": u64s(c.uncompressed_size), "stored_size": u64s(c.stored_size),
                    "payload_offset": u64s(c.payload_offset),
                })
            })
            .collect();
        if h.compression == Compression::None {
            let mut messages = Vec::new();
            for c in &cells {
                let at = start + c.payload_offset as usize;
                let stored = bytes
                    .get(at..at + c.stored_size as usize)
                    .ok_or_else(|| Rejected::new("block.cell_range", format!("cell 越界：{at}")))?;
                for m in xv_format::decode_messages(stored).map_err(reject)? {
                    messages.push(json!({
                        "channel_id": m.channel_id, "sequence": m.sequence,
                        "log_time_ns": u64s(m.log_time_ns), "publish_time_ns": u64s(m.publish_time_ns),
                        "data_len": m.data.len(), "data_crc32": hex(crc32(&m.data)),
                    }));
                }
            }
            messages_json = messages.into();
        }
    }
    Ok(json!({
        "track_id": h.track_id, "flags": h.flags, "compression": compression_name(h.compression),
        "start_time_ns": u64s(h.start_time_ns), "end_time_ns": u64s(h.end_time_ns),
        "message_count": h.message_count,
        "uncompressed_size": u64s(h.uncompressed_size), "stored_size": u64s(h.stored_size),
        "cell_table_offset": u64s(h.cell_table_offset), "cell_table_length": u64s(h.cell_table_length),
        "secondary_index_offset": u64s(h.secondary_index_offset),
        "secondary_index_length": u64s(h.secondary_index_length),
        "payload_crc32": hex(h.payload_crc32),
        "cells": cells_json,
        "messages": messages_json,
    }))
}

/// 目录包与单文件包共用的检查：`files` 是包内全部文件（路径 → 内容）。
fn package_summary(files: &Pkg) -> Result<Value, Rejected> {
    let missing = |name: &str| Rejected::new("missing-entry", format!("包里没有 {name}"));
    let index_bytes = files.get("index.bin").ok_or_else(|| missing("index.bin"))?;
    let idx = PackageIndex::decode(index_bytes).map_err(reject)?;
    // 结构一致性（区间引用、计数）：读取器打开包时该做的那一遍
    idx.validate().map_err(reject)?;
    let packs: HashMap<String, Vec<u8>> = idx
        .file_paths
        .iter()
        .filter_map(|p| files.get(p).cloned().map(|d| (p.clone(), d)))
        .collect();
    let report =
        validate::validate(idx.clone(), &packs).map_err(|e| Rejected::new("validate-failed", e))?;
    if let Some(e) = report.errors.first() {
        return Err(Rejected::new(e.code, e.message.clone()));
    }
    let mut blocks = Vec::new();
    for b in &idx.blocks {
        let path = idx
            .file_paths
            .get(b.pack_path_id as usize)
            .ok_or_else(|| Rejected::new("block.pack_ref", "pack_path_id 越界"))?;
        let pack = packs
            .get(path)
            .ok_or_else(|| Rejected::new("missing-pack", path.clone()))?;
        let bytes = pack
            .get(b.pack_offset as usize..(b.pack_offset + b.block_length) as usize)
            .ok_or_else(|| {
                Rejected::new("block.data_range", format!("{path} @ {}", b.pack_offset))
            })?;
        let mut s = block_summary(bytes)?;
        // 包里看块：file / offset 取自索引
        s["file"] = json!(path);
        s["offset"] = u64s(b.pack_offset);
        blocks.push(s);
    }
    let manifest = files
        .get("manifest.json")
        .ok_or_else(|| missing("manifest.json"))?;
    let m: Value = serde_json::from_slice(manifest)
        .map_err(|e| Rejected::new("manifest.json", e.to_string()))?;
    let fv = m
        .get("format_version")
        .and_then(Value::as_u64)
        .ok_or_else(|| Rejected::new("manifest.format_version", "缺 format_version"))?;
    if fv != u64::from(xv_format::FORMAT_VERSION) {
        return Err(Rejected::new(
            "manifest.format_version",
            format!("format_version = {fv}"),
        ));
    }
    let size = m
        .pointer("/index/size")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<u64>().ok())
        .ok_or_else(|| Rejected::new("manifest.index_size", "缺 index.size"))?;
    if size as usize != index_bytes.len() {
        return Err(Rejected::new(
            "manifest.index_size",
            format!("manifest 写 {size}，实际 {}", index_bytes.len()),
        ));
    }
    Ok(json!({
        "index": index_summary(&idx),
        "manifest": { "format_version": fv, "index_size": u64s(size) },
        "files": files.iter().map(|(p, d)| json!({ "path": p, "size": d.len(), "crc32": hex(crc32(d)) })).collect::<Vec<_>>(),
        "blocks": blocks,
    }))
}

fn bundle_summary(bytes: &[u8]) -> Result<Value, Rejected> {
    let reader = BundleReader::parse(bytes).map_err(reject)?;
    // 逐条目 CRC32：验证工具打开包时核对一遍
    reader.verify_all().map_err(reject)?;
    let entries = reader
        .entries()
        .iter()
        .map(|e| json!({ "name": e.name, "size": u64s(e.size), "crc32": hex(e.crc32) }))
        .collect::<Vec<_>>();
    let mut files = BTreeMap::new();
    for e in reader.entries() {
        files.insert(
            e.name.clone(),
            reader.entry_data(&e.name).map_err(reject)?.to_vec(),
        );
    }
    let mut out = package_summary(&files)?;
    out["entries"] = entries.into();
    Ok(out)
}

fn read_file(path: &Path) -> Result<Vec<u8>, Rejected> {
    std::fs::read(path).map_err(|e| io_err(path, e))
}

fn read_dir(root: &Path) -> Result<Pkg, Rejected> {
    fn walk(root: &Path, rel: PathBuf, out: &mut Pkg) -> Result<(), Rejected> {
        let dir = root.join(&rel);
        let mut entries: Vec<_> = std::fs::read_dir(&dir)
            .map_err(|e| io_err(&dir, e))?
            .collect::<Result<_, _>>()
            .map_err(|e| io_err(&dir, e))?;
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let r = rel.join(e.file_name());
            if e.file_type().map_err(|e| io_err(&dir, e))?.is_dir() {
                walk(root, r, out)?;
            } else {
                out.insert(
                    r.to_string_lossy().replace('\\', "/"),
                    read_file(&e.path())?,
                );
            }
        }
        Ok(())
    }
    let mut out = BTreeMap::new();
    walk(root, PathBuf::new(), &mut out)?;
    Ok(out)
}

/// 对一个向量跑它声明的检查：有效 → 应有的摘要；否则 → 拒绝类别。
fn evaluate(check: Check, path: &Path) -> Result<Value, Rejected> {
    match check {
        Check::IndexDecode => PackageIndex::decode(&read_file(path)?)
            .map(|idx| index_summary(&idx))
            .map_err(reject),
        Check::BlockDecode => block_summary(&read_file(path)?),
        Check::PackageValidate => package_summary(&read_dir(path)?),
        Check::BundleVerify => bundle_summary(&read_file(path)?),
    }
}

// ---------------------------------------------------------------- 检查一个目录

pub struct VectorResult {
    pub id: String,
    pub pass: bool,
    pub detail: String,
}

#[derive(Default)]
pub struct Report {
    pub results: Vec<VectorResult>,
}

impl Report {
    pub fn failures(&self) -> usize {
        self.results.iter().filter(|r| !r.pass).count()
    }

    /// 一行结论（给 CLI 与测试）。
    pub fn summary(&self) -> String {
        format!(
            "一致性向量：{} 个，{} 个符合预期",
            self.results.len(),
            self.results.len() - self.failures()
        )
    }
}

fn get_str<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("expect.json 里有向量缺 `{key}`"))
}

/// 向量文件与登记的身份（字节数、CRC32）对不上的那一条：被改过，或没重新生成。
fn identity_mismatch(v: &Value, path: &Path) -> Option<String> {
    let list = v["identity"].as_array()?;
    list.iter().find_map(|f| {
        let sub = get_str(f, "path").ok()?;
        let label = || {
            if sub.is_empty() {
                path.display().to_string()
            } else {
                path.join(sub).display().to_string()
            }
        };
        let bytes = read_file(&path.join(sub)).ok()?;
        let got = file_identity(&bytes);
        (got["size"] != f["size"] || got["crc32"] != f["crc32"]).then(|| {
            format!(
                "向量文件与登记不一致：{}（登记 {} 字节 / {}，实际 {} 字节 / {}）",
                label(),
                f["size"],
                f["crc32"],
                got["size"],
                got["crc32"]
            )
        })
    })
}

/// 对照 `expect.json` 检查 `root` 下的向量。
pub fn run(root: &Path) -> Result<Report, String> {
    let expect_path = root.join(EXPECT_FILE);
    let text = std::fs::read_to_string(&expect_path)
        .map_err(|e| format!("{}：{e}", expect_path.display()))?;
    let expect: Value = serde_json::from_str(&text)
        .map_err(|e| format!("{} 不是合法 JSON：{e}", expect_path.display()))?;
    if get_str(&expect, "format")? != FORMAT {
        return Err(format!("{} 的 format 不是 {FORMAT}", expect_path.display()));
    }
    let vectors = expect["vectors"]
        .as_array()
        .ok_or_else(|| format!("{} 里没有 vectors 数组", expect_path.display()))?;
    let mut report = Report::default();
    for v in vectors {
        let id = get_str(v, "id")?.to_string();
        let rel = get_str(v, "path")?;
        let check =
            Check::parse(get_str(v, "check")?).ok_or_else(|| format!("{id}：不认识的 check"))?;
        let valid = v["valid"]
            .as_bool()
            .ok_or_else(|| format!("{id}：缺 valid"))?;
        let path = root.join(rel);
        let (pass, detail) = match identity_mismatch(v, &path) {
            Some(msg) => (false, msg),
            None => match (evaluate(check, &path), valid) {
                (Ok(got), true) => match &v["summary"] {
                    want if *want == got => (true, "读出的摘要与登记的一致".into()),
                    want => (
                        false,
                        format!("摘要与登记的不一致\n  登记：{want}\n  实际：{got}"),
                    ),
                },
                (Err(r), false) if v["error"].as_str() == Some(r.class) => {
                    (true, format!("按预期拒绝：{}", r.class))
                }
                (Err(r), false) => (
                    false,
                    format!(
                        "被拒绝，但类别是 {}（登记 {}）：{}",
                        r.class, v["error"], r.detail
                    ),
                ),
                (Err(r), true) => (
                    false,
                    format!("应能读出，实际被拒绝（{}）：{}", r.class, r.detail),
                ),
                (Ok(got), false) => (
                    false,
                    format!("应被拒绝（登记 {}），实际读出了：{got}", v["error"]),
                ),
            },
        };
        report.results.push(VectorResult { id, pass, detail });
    }
    Ok(report)
}

// ---------------------------------------------------------------- 生成

/// 一个待写的向量：`files` 的键是相对 `rel` 的路径（空串 = 向量文件本身）。
struct Spec {
    id: &'static str,
    rel: String,
    check: Check,
    /// 手写预期：有效（应读出登记的摘要），或损坏且应被 `error` 这一类拒绝
    valid: bool,
    error: Option<&'static str>,
    /// 一句话说明，进 expect.json
    about: &'static str,
    files: Files,
}

fn put_u16(bytes: &mut [u8], at: usize, v: u16) {
    bytes[at..at + 2].copy_from_slice(&v.to_le_bytes());
}

fn put_u64(bytes: &mut [u8], at: usize, v: u64) {
    bytes[at..at + 8].copy_from_slice(&v.to_le_bytes());
}

/// 与转换器写出来的同一形状的 manifest（规范 §6）：u64 一律十进制字符串。
fn manifest_for(idx: &PackageIndex, index_len: usize) -> Vec<u8> {
    let tracks: Vec<Value> = idx
        .tracks
        .iter()
        .map(|t| {
            json!({
                "track_id": t.track_id, "kind": kind_name(t.kind), "codec": t.codec,
                "codec_config": serde_json::from_str::<Value>(&t.codec_config).unwrap_or(Value::Null),
                "channel_ids": t.channel_ids, "block_target_ms": t.block_target_ms,
                "declared_bitrate": u64s(t.declared_bitrate), "lossy": t.kind == TrackKind::Video,
            })
        })
        .collect();
    json!({
        "format_version": xv_format::FORMAT_VERSION,
        "generator_version": "xvdata conformance vectors",
        "source": { "file_size": "0", "fast_hash": "", "full_sha256": null },
        "index": { "size": index_len.to_string() },
        "time": { "start_ns": u64s(idx.start_time_ns), "end_ns": u64s(idx.end_time_ns) },
        "tracks": tracks,
        "conversion": { "argv": [], "ffmpeg_version": "", "xvdata_version": "conformance" },
        "package_bitrate": "0",
        "message_count": u64s(idx.blocks.iter().map(|b| b.message_count).sum()),
        "block_count": u64s(idx.blocks.len() as u64),
        "gop_count": u64s(idx.gops.len() as u64),
        "frame_count": u64s(idx.frames.len() as u64),
    })
    .to_string()
    .into_bytes()
}

/// 单文件包：条目顺序固定（规范 §8：index.bin → dicts → tracks → manifest.json）。
fn zip_files(files: &Pkg, skip: &[&str]) -> Vec<u8> {
    fn order(name: &str) -> u8 {
        match name {
            "index.bin" => 0,
            n if n.starts_with("dicts/") => 1,
            n if n.starts_with("tracks/") => 2,
            "manifest.json" => 4,
            _ => 3,
        }
    }
    let mut names: Vec<&String> = files
        .keys()
        .filter(|n| !skip.contains(&n.as_str()))
        .collect();
    names.sort_by_key(|n| (order(n), *n));
    let mut w = BundleWriter::new();
    for n in names {
        w.add(n, &files[n]).expect("写入器只吃合法的名字");
    }
    w.finish().expect("内存写入不会失败")
}

fn gen2(g: &xv_format::fixtures::GoldenPackage) -> Result<Vec<Spec>, String> {
    let mut pkg: Pkg = g.files.iter().cloned().collect();
    pkg.insert("index.bin".into(), g.index_bytes.clone());
    pkg.insert(
        "manifest.json".into(),
        manifest_for(&g.index, g.index_bytes.len()),
    );
    let bundle = zip_files(&pkg, &[]);
    let single = |b: Vec<u8>| vec![(String::new(), b)];
    let with = |edit: &dyn Fn(&mut Pkg)| -> Files {
        let mut p = pkg.clone();
        edit(&mut p);
        p.into_iter().collect()
    };
    let corrupt = |id: &'static str,
                   name: &str,
                   check: Check,
                   error: &'static str,
                   about: &'static str,
                   files| Spec {
        id,
        rel: format!("{GENERATION_DIR}/corrupt/{name}"),
        check,
        valid: false,
        error: Some(error),
        about,
        files,
    };
    // state 块里负载真正开始的地方（块头 96B + cell 表）；视频块没有 cell 表，负载从 96 起
    let state_payload = 96
        + BlockHeader::decode(&g.state_block)
            .map_err(|e| e.to_string())?
            .cell_table_length as usize;

    let mut specs = vec![
        Spec {
            id: "index",
            rel: format!("{GENERATION_DIR}/index.bin"),
            check: Check::IndexDecode,
            valid: true,
            error: None,
            about: "Minimal package index: one video track (1 block, 2 GOPs, 4 frames), one state track (2 blocks, 6 messages), one dictionary.",
            files: single(g.index_bytes.clone()),
        },
        Spec {
            id: "block-video",
            rel: format!("{GENERATION_DIR}/block-video.bin"),
            check: Check::BlockDecode,
            valid: true,
            error: None,
            about: "Video block: two GOPs of two frames, no cell table; the payload CRC covers the stored bytes.",
            files: single(g.video_block.clone()),
        },
        Spec {
            id: "block-state",
            rel: format!("{GENERATION_DIR}/block-state.bin"),
            check: Check::BlockDecode,
            valid: true,
            error: None,
            about: "State block: three messages on two channels, grouped into two cells, uncompressed.",
            files: single(g.state_block.clone()),
        },
        Spec {
            id: "package-dir",
            rel: format!("{GENERATION_DIR}/package-dir"),
            check: Check::PackageValidate,
            valid: true,
            error: None,
            about: "The whole package as a directory: index.bin, manifest.json, one dictionary and two pack files.",
            files: pkg.clone().into_iter().collect(),
        },
        Spec {
            id: "package-bundle",
            rel: format!("{GENERATION_DIR}/package.xvp"),
            check: Check::BundleVerify,
            valid: true,
            error: None,
            about: "The same package as a single-file .xvp (zip, stored, fixed entry order). It must decode to exactly what package-dir does.",
            files: single(bundle.clone()),
        },
    ];

    // ---- 损坏：索引
    let mut v = g.index_bytes.clone();
    v[0] = b'Y';
    specs.push(corrupt(
        "index-bad-magic",
        "index-bad-magic.bin",
        Check::IndexDecode,
        "invalid-magic",
        "Index whose magic is not XVIDX002.",
        single(v),
    ));
    let mut v = g.index_bytes.clone();
    put_u16(&mut v, 8, 3);
    specs.push(corrupt(
        "index-version-3",
        "index-version-3.bin",
        Check::IndexDecode,
        "unsupported-version",
        "Index header claiming format_version 3, which this reader does not know.",
        single(v),
    ));
    let mut v = g.index_bytes.clone();
    put_u16(&mut v, 10, 81);
    specs.push(corrupt(
        "index-header-length",
        "index-header-length.bin",
        Check::IndexDecode,
        "bad-header-length",
        "Index header_length is 81 instead of 80.",
        single(v),
    ));
    let v = g.index_bytes[..g.index_bytes.len() - 5].to_vec();
    specs.push(corrupt(
        "index-length-mismatch",
        "index-length-mismatch.bin",
        Check::IndexDecode,
        "length-mismatch",
        "Index with its last five bytes cut off: index_length no longer matches the file size.",
        single(v),
    ));
    let mut v = g.index_bytes[..g.index_bytes.len() - 5].to_vec();
    let n = v.len() as u64;
    put_u64(&mut v, 72, n);
    specs.push(corrupt("index-truncated", "index-truncated.bin", Check::IndexDecode, "unexpected-eof", "Index cut short with index_length patched to match: the body ends in the middle of a record.", single(v)));

    // ---- 损坏：块
    let mut v = g.state_block.clone();
    v[0] = b'Y';
    specs.push(corrupt(
        "block-bad-magic",
        "block-bad-magic.bin",
        Check::BlockDecode,
        "invalid-magic",
        "Block whose magic is not XVBLK002.",
        single(v),
    ));
    let mut v = g.state_block.clone();
    v[36] ^= 0xff; // 块头里的 message_count，块头 CRC 没跟着改
    specs.push(corrupt(
        "block-bad-header-crc",
        "block-bad-header-crc.bin",
        Check::BlockDecode,
        "header-crc",
        "Block header edited (message_count) without updating header_crc32.",
        single(v),
    ));
    let mut v = g.state_block.clone();
    v[state_payload + 2] ^= 0xff;
    specs.push(corrupt(
        "block-bad-payload-crc",
        "block-bad-payload-crc.bin",
        Check::BlockDecode,
        "payload-crc",
        "One byte of an uncompressed payload flipped: the payload CRC no longer matches.",
        single(v),
    ));
    let v = g.state_block[..40].to_vec();
    specs.push(corrupt(
        "block-truncated",
        "block-truncated.bin",
        Check::BlockDecode,
        "unexpected-eof",
        "Block cut off after 40 bytes, inside the header.",
        single(v),
    ));

    // ---- 损坏：目录包
    let file_of = |bi: usize| g.index.file_paths[g.index.blocks[bi].pack_path_id as usize].clone();
    let offset_of = |bi: usize| g.index.blocks[bi].pack_offset as usize;
    specs.push(corrupt(
        "package-bad-track-range",
        "package-bad-track-range",
        Check::PackageValidate,
        "inconsistent",
        "Package whose index says the state track has 9 blocks; only 2 exist.",
        with(&|p| {
            let mut idx = g.index.clone();
            idx.tracks[1].block_count = 9;
            p.insert("index.bin".into(), idx.encode().expect("结构合法才能编码"));
        }),
    ));
    specs.push(corrupt(
        "package-bad-payload-crc",
        "package-bad-payload-crc",
        Check::PackageValidate,
        "block.payload_crc",
        "Package with one byte flipped inside a stored block payload.",
        with(&|p| {
            let at = offset_of(1) + state_payload + 2;
            p.get_mut(&file_of(1)).expect("包里有这块的 pack")[at] ^= 0xff;
        }),
    ));
    specs.push(corrupt(
        "package-bad-header-crc",
        "package-bad-header-crc",
        Check::PackageValidate,
        "block.header_crc",
        "Package with a block header edited and header_crc32 left as it was.",
        with(&|p| {
            let at = offset_of(0) + 36;
            p.get_mut(&file_of(0)).expect("包里有这块的 pack")[at] ^= 0xff;
        }),
    ));
    specs.push(corrupt(
        "package-bad-manifest",
        "package-bad-manifest",
        Check::PackageValidate,
        "manifest.index_size",
        "Package whose manifest.json states the wrong size for index.bin.",
        with(&|p| {
            let mut m: Value =
                serde_json::from_slice(&p["manifest.json"]).expect("自己写的 manifest");
            m["index"]["size"] = json!((g.index_bytes.len() + 1).to_string());
            p.insert("manifest.json".into(), m.to_string().into_bytes());
        }),
    ));

    // ---- 损坏：单文件包
    specs.push(corrupt(
        "bundle-no-index",
        "bundle-no-index.xvp",
        Check::BundleVerify,
        "missing-entry",
        ".xvp without an index.bin entry.",
        single(zip_files(&pkg, &["index.bin"])),
    ));
    let mut bad_index = g.index_bytes.clone();
    bad_index[0] = b'Y';
    let mut p = pkg.clone();
    p.insert("index.bin".into(), bad_index);
    specs.push(corrupt(
        "bundle-bad-index",
        "bundle-bad-index.xvp",
        Check::BundleVerify,
        "invalid-magic",
        ".xvp whose index.bin entry has a bad magic.",
        single(zip_files(&p, &[])),
    ));
    let reader = BundleReader::parse(&bundle).map_err(|e| e.to_string())?;
    let entry = reader
        .entry(&file_of(1))
        .ok_or("bundle 缺 state 轨的 pack")?;
    let mut v = bundle.clone();
    let at = entry.data_offset as usize + state_payload + 2;
    v[at] ^= 0xff;
    specs.push(corrupt(
        "bundle-bad-entry-crc",
        "bundle-bad-entry-crc.xvp",
        Check::BundleVerify,
        "payload-crc",
        ".xvp with one data byte flipped: the zip entry's CRC32 no longer matches.",
        single(v),
    ));
    let v = bundle[..bundle.len() - 16].to_vec();
    specs.push(corrupt(
        "bundle-truncated",
        "bundle-truncated.xvp",
        Check::BundleVerify,
        "unexpected-eof",
        ".xvp cut short, so the end-of-central-directory record is gone.",
        single(v),
    ));
    Ok(specs)
}

/// `target` 是向量自己的路径：单文件向量就写在这上面，目录包写进它里面。
fn write_files(target: &Path, files: &[(String, Vec<u8>)]) -> Result<(), String> {
    for (rel, data) in files {
        let path = if rel.is_empty() {
            target.to_path_buf()
        } else {
            target.join(rel)
        };
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("{}：{e}", parent.display()))?;
        }
        std::fs::write(&path, data).map_err(|e| format!("{}：{e}", path.display()))?;
    }
    Ok(())
}

fn copy_tree(from: &Path, to: &Path) -> Result<(), String> {
    std::fs::create_dir_all(to).map_err(|e| format!("{}：{e}", to.display()))?;
    for e in std::fs::read_dir(from).map_err(|e| format!("{}：{e}", from.display()))? {
        let e = e.map_err(|e| e.to_string())?;
        if e.file_type().map_err(|e| e.to_string())?.is_dir() {
            copy_tree(&e.path(), &to.join(e.file_name()))?;
        } else {
            std::fs::copy(e.path(), to.join(e.file_name())).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// 向量之间的关系与手写的关键计数：单文件包读出来必须与目录包一样；单独放的索引、块与包里
/// 那几段是同一份字节；条目、轨、块、消息的个数与规范描述的这个包相符。
fn cross_checks(vectors: &[Value]) -> Result<(), String> {
    let by_id = |id: &str| {
        vectors
            .iter()
            .find(|v| v["id"] == id)
            .ok_or_else(|| format!("缺向量 {id}"))
    };
    let dir = &by_id("package-dir")?["summary"];
    let mut same = by_id("package-bundle")?["summary"].clone();
    let has_entries = same
        .as_object_mut()
        .is_some_and(|o| o.remove("entries").is_some());
    if !has_entries {
        return Err("单文件包的摘要没有 entries".into());
    }
    if same != *dir {
        return Err(format!("单文件包与目录包的摘要不一致\n{same}\n{dir}"));
    }
    if by_id("package-bundle")?["summary"]["entries"]
        .as_array()
        .map(Vec::len)
        != Some(5)
    {
        return Err("单文件包应有 5 个条目".into());
    }
    // 包里的块多了 file / offset 两个来自索引的字段，比的时候去掉
    for (id, pointer, drop) in [
        ("index", "/index", 0),
        ("block-video", "/blocks/0", 2),
        ("block-state", "/blocks/1", 2),
    ] {
        let mut part = dir
            .pointer(pointer)
            .ok_or_else(|| format!("目录包摘要缺 {pointer}"))?
            .clone();
        if drop > 0 {
            let o = part.as_object_mut().ok_or("块的摘要不是对象")?;
            o.remove("file");
            o.remove("offset");
        }
        if by_id(id)?["summary"] != part {
            return Err(format!(
                "{id} 与包里 {pointer} 那一段的摘要不一致\n{}\n{part}",
                by_id(id)?["summary"]
            ));
        }
    }
    let idx = &dir["index"];
    for (what, got, want) in [
        ("tracks", idx["tracks"].as_array().map(Vec::len), Some(2)),
        (
            "channels",
            idx["channels"].as_array().map(Vec::len),
            Some(3),
        ),
        ("schemas", idx["schemas"].as_array().map(Vec::len), Some(2)),
        ("blocks", idx["blocks"].as_array().map(Vec::len), Some(3)),
        ("gops", idx["gops"].as_array().map(Vec::len), Some(2)),
        ("frames", idx["frames"].as_array().map(Vec::len), Some(4)),
        (
            "messages in block 1",
            dir["blocks"][1]["messages"].as_array().map(Vec::len),
            Some(3),
        ),
        (
            "cells in block 1",
            dir["blocks"][1]["cells"].as_array().map(Vec::len),
            Some(2),
        ),
        (
            "files in the package",
            dir["files"].as_array().map(Vec::len),
            Some(5),
        ),
    ] {
        if got != want {
            return Err(format!("{what}：手写预期 {want:?}，参考实现读出 {got:?}"));
        }
    }
    // 每一个拒绝类别都至少要有一个向量盖到（README 的类别表与向量表因此始终对得上）
    let covered: Vec<&str> = vectors.iter().filter_map(|v| v["error"].as_str()).collect();
    for class in [
        "invalid-magic",
        "unsupported-version",
        "bad-header-length",
        "length-mismatch",
        "unexpected-eof",
        "header-crc",
        "payload-crc",
        "inconsistent",
        "missing-entry",
        "block.header_crc",
        "block.payload_crc",
        "manifest.index_size",
    ] {
        if !covered.contains(&class) {
            return Err(format!("没有向量盖到拒绝类别 {class}"));
        }
    }
    Ok(())
}

/// 用参考实现生成向量与 expect.json。手写预期（有效 / 应被哪一类拒绝、关键计数、向量之间的
/// 关系）与算出来的结果对不上就返回 Err，仓库里什么都不改。
pub fn generate(root: &Path) -> Result<Report, String> {
    let staged = std::env::temp_dir().join(format!("xv-conformance-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&staged);
    let out = (|| {
        let g = xv_format::fixtures::golden_package();
        let specs = gen2(&g)?;
        let mut vectors = Vec::new();
        for spec in &specs {
            let dir = staged.join(&spec.rel);
            write_files(&dir, &spec.files)?;
            let outcome = evaluate(spec.check, &dir);
            let mut v = json!({
                "id": spec.id, "path": spec.rel, "check": spec.check.name(), "valid": spec.valid, "about": spec.about,
            });
            match (&outcome, spec.valid) {
                (Ok(summary), true) => v["summary"] = summary.clone(),
                (Err(r), false) if spec.error == Some(r.class) => v["error"] = json!(r.class),
                (Err(r), false) => {
                    return Err(format!(
                        "{}：手写预期是 {:?}，参考实现拒绝的类别是 {}（{}）",
                        spec.id, spec.error, r.class, r.detail
                    ))
                }
                (Err(r), true) => {
                    return Err(format!(
                        "{}：应能读出，参考实现拒绝了（{}：{}）",
                        spec.id, r.class, r.detail
                    ))
                }
                (Ok(s), false) => {
                    return Err(format!(
                        "{}：应被拒绝（{:?}），参考实现读出了 {s}",
                        spec.id, spec.error
                    ))
                }
            }
            v["identity"] = spec
                .files
                .iter()
                .map(|(rel, data)| {
                    let mut f = file_identity(data);
                    f["path"] = json!(rel);
                    f
                })
                .collect();
            vectors.push(v);
        }
        cross_checks(&vectors)?;
        // 整个 gen 目录重写：删掉的向量不会留下来；README.md 是手写的，不动
        let gen = root.join(GENERATION_DIR);
        if gen.exists() {
            std::fs::remove_dir_all(&gen).map_err(|e| format!("{}：{e}", gen.display()))?;
        }
        copy_tree(&staged.join(GENERATION_DIR), &gen)?;
        let text = serde_json::to_string_pretty(&json!({ "format": FORMAT, "generation": xv_format::FORMAT_VERSION, "vectors": vectors }))
            .map_err(|e| e.to_string())?;
        std::fs::write(root.join(EXPECT_FILE), text + "\n").map_err(|e| e.to_string())?;
        run(root)
    })();
    let _ = std::fs::remove_dir_all(&staged);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo_conformance() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../format/conformance")
    }

    #[test]
    fn committed_vectors_match_expect_file() {
        let report = run(&repo_conformance()).unwrap();
        for r in &report.results {
            assert!(r.pass, "{}：{}", r.id, r.detail);
        }
        assert!(report.results.len() >= 20, "{}", report.summary());
    }

    /// 重新生成必须逐字节复现已提交的文件：改了解码器或写入器而没有重新生成向量，这里先红。
    #[test]
    fn generating_again_reproduces_the_committed_files() {
        let root = repo_conformance();
        let before = std::fs::read(root.join(EXPECT_FILE)).unwrap();
        let mut committed: BTreeMap<PathBuf, Vec<u8>> = BTreeMap::new();
        collect(&root.join(GENERATION_DIR), &mut committed);
        // 生成到临时目录里再比：测试不往仓库里写东西
        let tmp = std::env::temp_dir().join(format!("xv-conformance-repro-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let report = generate(&tmp).unwrap();
        assert_eq!(report.failures(), 0, "{}", report.summary());
        let same = std::fs::read(tmp.join(EXPECT_FILE)).unwrap() == before;
        let mut fresh: BTreeMap<PathBuf, Vec<u8>> = BTreeMap::new();
        collect(&tmp.join(GENERATION_DIR), &mut fresh);
        // collect 记的是相对各自 gen 目录的路径，两边直接比
        let _ = std::fs::remove_dir_all(&tmp);
        assert!(
            same,
            "expect.json 与已提交的不同：cargo run -p xv-cli --example gen_conformance 后提交"
        );
        assert_eq!(
            committed, fresh,
            "向量文件与已提交的不同：cargo run -p xv-cli --example gen_conformance 后提交"
        );
    }

    fn collect(dir: &Path, out: &mut BTreeMap<PathBuf, Vec<u8>>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let e = e.unwrap();
            if e.file_type().unwrap().is_dir() {
                collect(&e.path(), out);
            } else {
                out.insert(
                    e.path().strip_prefix(dir).unwrap().to_path_buf(),
                    std::fs::read(e.path()).unwrap(),
                );
            }
        }
    }

    /// README 的向量表要列全每一个向量：expect.json 加了向量、README 没跟上，这里红。
    #[test]
    fn readme_lists_every_vector() {
        let readme = std::fs::read_to_string(repo_conformance().join("README.md")).unwrap();
        let report = run(&repo_conformance()).unwrap();
        for r in &report.results {
            assert!(
                readme.contains(&format!("`{}`", r.id)),
                "README.md 的向量表缺 `{}`",
                r.id
            );
        }
    }
}
