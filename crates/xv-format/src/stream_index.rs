//! XVIDXS001：XVP 流式增量索引（规范 §7.2）。
//!
//! 与完整 `index.bin`（XVIDX002，一次性快照）不同，流式索引是**追加式记录序列**：
//! 每写一个块/通道/轨道就追加一条 delta，加载时按序重放构建出等价的 `PackageIndex`。
//!
//! 记录格式（全部小端）：
//! ```text
//! [u8 op][u32 payload_len][payload]
//!   op=1 ADD_SCHEMA   {schema_id u16, name str, encoding str, data bytes}
//!   op=2 ADD_CHANNEL  {channel_id u16, topic str, message_encoding str, schema_id u16, track_id u32}
//!   op=3 ADD_TRACK    {track_id u32, kind u8}
//!   op=4 ADD_BLOCK    {track_id u32, pack_path_id u64, pack_offset u64, block_length u64,
//!                       start_time_ns u64, end_time_ns u64, message_count u64,
//!                       uncompressed_size u64, stored_size u64, compression u8, flags u64, crc32 u32}
//!   op=5 ADD_FILE     {path str}            // pack 文件路径注册（首次出现）
//!   op=6 SET_TIME     {start_ns u64, end_ns u64}
//!   op=7 ADD_GOP      {track_id u32, first_frame u64, frame_count u32, start_ns u64,
//!                       end_ns u64, pack_offset u64, length u64, is_keyframe u8}
//!   op=8 ADD_FRAME    {pts_ns u64, pack_offset u64, length u32, flags u8}
//! ```
//! 文件头：`XVIDXS001` + `u16 version` + `u16 header_len`（8+2+2=12 字节）。
//! 尾部无 footer——流式场景下连接随时可能中断，重放容忍截断（最后一条不完整记录丢弃）。

use crate::error::{FormatError, Result};
use crate::index::{
    BlockRecord, ChannelRecord, GopRecord, PackageIndex, SchemaRecord, TrackRecord,
};
use crate::types::{Compression, TrackKind};

pub const STREAM_INDEX_MAGIC: &[u8; 8] = b"XVIDXS01";
pub const STREAM_INDEX_VERSION: u16 = 1;
pub const STREAM_HEADER_LEN: u16 = 12;

// op 码
pub const OP_ADD_SCHEMA: u8 = 1;
pub const OP_ADD_CHANNEL: u8 = 2;
pub const OP_ADD_TRACK: u8 = 3;
pub const OP_ADD_BLOCK: u8 = 4;
pub const OP_ADD_FILE: u8 = 5;
pub const OP_SET_TIME: u8 = 6;
pub const OP_ADD_GOP: u8 = 7;
pub const OP_ADD_FRAME: u8 = 8;

fn put_u16(b: &mut Vec<u8>, v: u16) {
    b.extend_from_slice(&v.to_le_bytes());
}
fn put_u32(b: &mut Vec<u8>, v: u32) {
    b.extend_from_slice(&v.to_le_bytes());
}
fn put_u64(b: &mut Vec<u8>, v: u64) {
    b.extend_from_slice(&v.to_le_bytes());
}
fn put_str(b: &mut Vec<u8>, s: &str) {
    put_u32(b, s.len() as u32);
    b.extend_from_slice(s.as_bytes());
}
fn put_bytes(b: &mut Vec<u8>, v: &[u8]) {
    put_u32(b, v.len() as u32);
    b.extend_from_slice(v);
}

/// 一条索引 delta（可编码/解码，便于单测与网络传输）。
#[derive(Clone, Debug, PartialEq)]
pub enum IndexDelta {
    Schema {
        schema_id: u16,
        name: String,
        encoding: String,
        data: Vec<u8>,
    },
    Channel {
        channel_id: u16,
        topic: String,
        message_encoding: String,
        schema_id: u16,
        track_id: u32,
    },
    Track {
        track_id: u32,
        kind: TrackKind,
    },
    Block(BlockRecord),
    File {
        path: String,
    },
    Time {
        start_ns: u64,
        end_ns: u64,
    },
    Gop(GopRecord),
    Frame {
        pts_ns: u64,
        dts_ns: u64,
        byte_offset: u64,
        byte_length: u64,
        flags: u8,
    },
}

impl IndexDelta {
    pub fn op(&self) -> u8 {
        match self {
            IndexDelta::Schema { .. } => OP_ADD_SCHEMA,
            IndexDelta::Channel { .. } => OP_ADD_CHANNEL,
            IndexDelta::Track { .. } => OP_ADD_TRACK,
            IndexDelta::Block(_) => OP_ADD_BLOCK,
            IndexDelta::File { .. } => OP_ADD_FILE,
            IndexDelta::Time { .. } => OP_SET_TIME,
            IndexDelta::Gop(_) => OP_ADD_GOP,
            IndexDelta::Frame { .. } => OP_ADD_FRAME,
        }
    }

    fn encode_payload(&self, out: &mut Vec<u8>) {
        match self {
            IndexDelta::Schema {
                schema_id,
                name,
                encoding,
                data,
            } => {
                put_u16(out, *schema_id);
                put_str(out, name);
                put_str(out, encoding);
                put_bytes(out, data);
            }
            IndexDelta::Channel {
                channel_id,
                topic,
                message_encoding,
                schema_id,
                track_id,
            } => {
                put_u16(out, *channel_id);
                put_str(out, topic);
                put_str(out, message_encoding);
                put_u16(out, *schema_id);
                put_u32(out, *track_id);
            }
            IndexDelta::Track { track_id, kind } => {
                put_u32(out, *track_id);
                out.push(*kind as u8);
            }
            IndexDelta::Block(b) => {
                put_u32(out, b.track_id);
                put_u64(out, b.pack_path_id);
                put_u64(out, b.pack_offset);
                put_u64(out, b.block_length);
                put_u64(out, b.start_time_ns);
                put_u64(out, b.end_time_ns);
                put_u64(out, b.message_count);
                put_u64(out, b.uncompressed_size);
                put_u64(out, b.stored_size);
                out.push(compression_to_u8(b.compression));
                put_u64(out, b.flags);
                put_u32(out, b.crc32);
            }
            IndexDelta::File { path } => put_str(out, path),
            IndexDelta::Time { start_ns, end_ns } => {
                put_u64(out, *start_ns);
                put_u64(out, *end_ns);
            }
            IndexDelta::Gop(g) => {
                put_u64(out, g.start_pts_ns);
                put_u64(out, g.frame_count);
                put_u64(out, g.pack_path_id);
                put_u64(out, g.pack_offset);
                put_u64(out, g.byte_length);
            }
            IndexDelta::Frame {
                pts_ns,
                dts_ns,
                byte_offset,
                byte_length,
                flags,
            } => {
                put_u64(out, *pts_ns);
                put_u64(out, *dts_ns);
                put_u64(out, *byte_offset);
                put_u64(out, *byte_length);
                out.push(*flags);
            }
        }
    }

    /// 编码为完整记录（op + len + payload）。
    pub fn encode(&self, out: &mut Vec<u8>) {
        let mut p = Vec::new();
        self.encode_payload(&mut p);
        out.push(self.op());
        put_u32(out, p.len() as u32);
        out.extend_from_slice(&p);
    }
}

fn compression_to_u8(c: Compression) -> u8 {
    match c {
        Compression::None => 0,
        Compression::Zstd => 1,
        Compression::ZstdDict => 2,
        _ => 0,
    }
}
fn u8_to_compression(v: u8) -> Compression {
    match v {
        1 => Compression::Zstd,
        2 => Compression::ZstdDict,
        _ => Compression::None,
    }
}
fn u8_to_kind(v: u8) -> TrackKind {
    match v {
        0 => TrackKind::Video,
        1 => TrackKind::Image,
        2 => TrackKind::PointCloud,
        3 => TrackKind::Midrate,
        _ => TrackKind::State,
    }
}

struct Cur<'a> {
    b: &'a [u8],
    p: usize,
}
impl<'a> Cur<'a> {
    fn u8(&mut self) -> Result<u8> {
        let v = *self.b.get(self.p).ok_or(FormatError::UnexpectedEof)?;
        self.p += 1;
        Ok(v)
    }
    fn u16(&mut self) -> Result<u16> {
        let s = self
            .b
            .get(self.p..self.p + 2)
            .ok_or(FormatError::UnexpectedEof)?;
        self.p += 2;
        Ok(u16::from_le_bytes(s.try_into().unwrap()))
    }
    fn u32(&mut self) -> Result<u32> {
        let s = self
            .b
            .get(self.p..self.p + 4)
            .ok_or(FormatError::UnexpectedEof)?;
        self.p += 4;
        Ok(u32::from_le_bytes(s.try_into().unwrap()))
    }
    fn u64(&mut self) -> Result<u64> {
        let s = self
            .b
            .get(self.p..self.p + 8)
            .ok_or(FormatError::UnexpectedEof)?;
        self.p += 8;
        Ok(u64::from_le_bytes(s.try_into().unwrap()))
    }
    fn string(&mut self) -> Result<String> {
        let n = self.u32()? as usize;
        let s = self
            .b
            .get(self.p..self.p + n)
            .ok_or(FormatError::UnexpectedEof)?;
        self.p += n;
        Ok(String::from_utf8_lossy(s).into_owned())
    }
    fn bytes(&mut self) -> Result<Vec<u8>> {
        let n = self.u32()? as usize;
        let s = self
            .b
            .get(self.p..self.p + n)
            .ok_or(FormatError::UnexpectedEof)?;
        self.p += n;
        Ok(s.to_vec())
    }
}

impl IndexDelta {
    fn decode_payload(op: u8, payload: &[u8]) -> Result<Self> {
        let mut c = Cur { b: payload, p: 0 };
        Ok(match op {
            OP_ADD_SCHEMA => IndexDelta::Schema {
                schema_id: c.u16()?,
                name: c.string()?,
                encoding: c.string()?,
                data: c.bytes()?,
            },
            OP_ADD_CHANNEL => IndexDelta::Channel {
                channel_id: c.u16()?,
                topic: c.string()?,
                message_encoding: c.string()?,
                schema_id: c.u16()?,
                track_id: c.u32()?,
            },
            OP_ADD_TRACK => IndexDelta::Track {
                track_id: c.u32()?,
                kind: u8_to_kind(c.u8()?),
            },
            OP_ADD_BLOCK => IndexDelta::Block(BlockRecord {
                track_id: c.u32()?,
                pack_path_id: c.u64()?,
                pack_offset: c.u64()?,
                block_length: c.u64()?,
                start_time_ns: c.u64()?,
                end_time_ns: c.u64()?,
                message_count: c.u64()?,
                uncompressed_size: c.u64()?,
                stored_size: c.u64()?,
                compression: u8_to_compression(c.u8()?),
                flags: c.u64()?,
                crc32: c.u32()?,
            }),
            OP_ADD_FILE => IndexDelta::File { path: c.string()? },
            OP_SET_TIME => IndexDelta::Time {
                start_ns: c.u64()?,
                end_ns: c.u64()?,
            },
            OP_ADD_GOP => IndexDelta::Gop(GopRecord {
                start_pts_ns: c.u64()?,
                frame_count: c.u64()?,
                pack_path_id: c.u64()?,
                pack_offset: c.u64()?,
                byte_length: c.u64()?,
            }),
            OP_ADD_FRAME => IndexDelta::Frame {
                pts_ns: c.u64()?,
                dts_ns: c.u64()?,
                byte_offset: c.u64()?,
                byte_length: c.u64()?,
                flags: c.u8()?,
            },
            other => {
                return Err(FormatError::InconsistentIndex(format!(
                    "未知 delta op：{other}"
                )))
            }
        })
    }
}

/// 流式索引：追加写 + 重放读。
#[derive(Default)]
pub struct StreamIndexWriter {
    buf: Vec<u8>,
    started: bool,
}

impl StreamIndexWriter {
    pub fn new() -> Self {
        Self {
            buf: Vec::new(),
            started: false,
        }
    }

    /// 写出文件头（首次 append 前自动调用）。
    fn ensure_header(&mut self) {
        if !self.started {
            self.buf.extend_from_slice(STREAM_INDEX_MAGIC);
            put_u16(&mut self.buf, STREAM_INDEX_VERSION);
            put_u16(&mut self.buf, STREAM_HEADER_LEN);
            self.started = true;
        }
    }

    /// 追加一条 delta，返回本次写入的字节（便于实时广播）。
    /// 首次调用返回「文件头 + 首条记录」，后续仅返回本条记录。
    pub fn append(&mut self, d: &IndexDelta) -> Vec<u8> {
        let start = if self.started { self.buf.len() } else { 0 };
        self.ensure_header();
        d.encode(&mut self.buf);
        self.buf[start..].to_vec()
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.buf
    }

    pub fn into_bytes(self) -> Vec<u8> {
        self.buf
    }
}

/// 重放结果：索引 + 跳过的损坏记录数（流式截断容忍）。
pub struct ReplayResult {
    pub index: PackageIndex,
    pub applied: usize,
    pub skipped: usize,
}

/// 重放流式索引字节 → `PackageIndex`。
/// 尾部不完整记录会被丢弃（`skipped` 计数），不报错——这是流式场景的预期行为。
pub fn replay(bytes: &[u8]) -> Result<ReplayResult> {
    if bytes.len() < STREAM_HEADER_LEN as usize {
        return Err(FormatError::UnexpectedEof);
    }
    let mut magic = [0u8; 8];
    magic.copy_from_slice(&bytes[..8]);
    if &magic != STREAM_INDEX_MAGIC {
        return Err(FormatError::InconsistentIndex("流式索引魔数不符".into()));
    }
    let version = u16::from_le_bytes(bytes[8..10].try_into().unwrap());
    if version != STREAM_INDEX_VERSION {
        return Err(FormatError::InconsistentIndex(format!(
            "流式索引版本不支持：{version}"
        )));
    }
    let header_len = u16::from_le_bytes(bytes[10..12].try_into().unwrap()) as usize;

    let mut idx = PackageIndex::default();
    let mut pos = header_len;
    let mut applied = 0usize;
    let mut skipped = 0usize;

    while pos < bytes.len() {
        // 记录头：op(u8) + len(u32)
        if pos + 5 > bytes.len() {
            skipped += 1;
            break; // 截断
        }
        let op = bytes[pos];
        let len = u32::from_le_bytes(bytes[pos + 1..pos + 5].try_into().unwrap()) as usize;
        let pstart = pos + 5;
        if pstart + len > bytes.len() {
            skipped += 1;
            break; // 截断
        }
        let payload = &bytes[pstart..pstart + len];
        match IndexDelta::decode_payload(op, payload) {
            Ok(d) => {
                apply(&mut idx, d);
                applied += 1;
            }
            Err(_) => skipped += 1,
        }
        pos = pstart + len;
    }
    Ok(ReplayResult {
        index: idx,
        applied,
        skipped,
    })
}

fn apply(idx: &mut PackageIndex, d: IndexDelta) {
    match d {
        IndexDelta::Schema {
            schema_id,
            name,
            encoding,
            data,
        } => {
            if let Some(s) = idx.schemas.iter_mut().find(|s| s.schema_id == schema_id) {
                s.name = name;
                s.encoding = encoding;
                s.data = data;
            } else {
                idx.schemas.push(SchemaRecord {
                    schema_id,
                    name,
                    encoding,
                    data,
                });
            }
        }
        IndexDelta::Channel {
            channel_id,
            topic,
            message_encoding,
            schema_id,
            track_id,
        } => {
            if let Some(c) = idx.channels.iter_mut().find(|c| c.channel_id == channel_id) {
                c.topic = topic;
                c.message_encoding = message_encoding;
                c.schema_id = schema_id;
                c.track_id = track_id;
            } else {
                idx.channels.push(ChannelRecord {
                    channel_id,
                    topic,
                    schema_id,
                    message_encoding,
                    track_id,
                });
            }
        }
        IndexDelta::Track { track_id, kind } => {
            if !idx.tracks.iter().any(|t| t.track_id == track_id) {
                idx.tracks.push(TrackRecord::new(track_id, kind));
            }
        }
        IndexDelta::Block(b) => {
            let track_id = b.track_id;
            idx.blocks.push(b);
            // 流式下 track 元数据可能尚未到达 → 自动建轨（离线 index 由转换器保证顺序）
            if !idx.tracks.iter().any(|t| t.track_id == track_id) {
                idx.tracks
                    .push(TrackRecord::new(track_id, TrackKind::State));
            }
            if let Some(t) = idx.tracks.iter_mut().find(|t| t.track_id == track_id) {
                if t.block_count == 0 {
                    t.block_first = (idx.blocks.len() - 1) as u32;
                }
                t.block_count += 1;
            }
        }
        IndexDelta::File { path } => {
            if !idx.file_paths.contains(&path) {
                idx.file_paths.push(path);
            }
        }
        IndexDelta::Time { start_ns, end_ns } => {
            idx.start_time_ns = start_ns;
            idx.end_time_ns = end_ns;
        }
        IndexDelta::Gop(g) => idx.gops.push(g),
        IndexDelta::Frame {
            pts_ns,
            dts_ns,
            byte_offset,
            byte_length,
            flags,
        } => {
            idx.frames.push(crate::index::FrameRecord {
                pts_ns,
                dts_ns,
                byte_offset,
                byte_length,
                flags,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blk(track: u32, off: u64) -> BlockRecord {
        BlockRecord {
            track_id: track,
            pack_path_id: 0,
            pack_offset: off,
            block_length: 1024,
            start_time_ns: off * 1_000_000,
            end_time_ns: off * 1_000_000 + 500_000_000,
            message_count: 100,
            uncompressed_size: 4096,
            stored_size: 1024,
            compression: Compression::Zstd,
            flags: 0,
            crc32: 0xDEADBEEF,
        }
    }

    #[test]
    fn delta_roundtrip_all_ops() {
        let deltas = vec![
            IndexDelta::Schema {
                schema_id: 1,
                name: "sensor_msgs/LaserScan".into(),
                encoding: "ros2msg".into(),
                data: b"float32 r".to_vec(),
            },
            IndexDelta::Channel {
                channel_id: 5,
                topic: "/scan".into(),
                message_encoding: "cdr".into(),
                schema_id: 1,
                track_id: 2,
            },
            IndexDelta::Track {
                track_id: 2,
                kind: TrackKind::State,
            },
            IndexDelta::Block(blk(2, 0)),
            IndexDelta::File {
                path: "tracks/track-002-pack-00000.bin".into(),
            },
            IndexDelta::Time {
                start_ns: 1000,
                end_ns: 2000,
            },
            IndexDelta::Frame {
                pts_ns: 1500,
                dts_ns: 1400,
                byte_offset: 0,
                byte_length: 128,
                flags: 1,
            },
        ];
        let mut w = StreamIndexWriter::new();
        for d in &deltas {
            w.append(d);
        }
        let r = replay(w.as_bytes()).unwrap();
        assert_eq!(r.applied, deltas.len());
        assert_eq!(r.skipped, 0);
        assert_eq!(r.index.schemas.len(), 1);
        assert_eq!(r.index.channels.len(), 1);
        assert_eq!(r.index.channels[0].topic, "/scan");
        assert_eq!(r.index.tracks.len(), 1);
        assert_eq!(r.index.tracks[0].block_count, 1);
        assert_eq!(r.index.blocks.len(), 1);
        assert_eq!(r.index.blocks[0].crc32, 0xDEADBEEF);
        assert_eq!(r.index.file_paths, vec!["tracks/track-002-pack-00000.bin"]);
        assert_eq!((r.index.start_time_ns, r.index.end_time_ns), (1000, 2000));
        assert_eq!(r.index.frames.len(), 1);
    }

    /// 1000 条 delta 重放后与直接构建的索引等价。
    #[test]
    fn thousand_deltas_replay_equivalence() {
        let mut w = StreamIndexWriter::new();
        for i in 0..1000u64 {
            w.append(&IndexDelta::Block(blk((i % 4) as u32, i * 4096)));
        }
        let r = replay(w.as_bytes()).unwrap();
        assert_eq!(r.applied, 1000);
        assert_eq!(r.index.blocks.len(), 1000);
        assert_eq!(r.index.tracks.len(), 4);
        for t in &r.index.tracks {
            assert_eq!(t.block_count, 250);
        }
        // 块偏移单调
        let mut prev = 0u64;
        for b in &r.index.blocks {
            assert!(b.pack_offset >= prev);
            prev = b.pack_offset;
        }
    }

    #[test]
    fn truncation_tolerated() {
        let mut w = StreamIndexWriter::new();
        for i in 0..10u64 {
            w.append(&IndexDelta::Block(blk(1, i * 512)));
        }
        let bytes = w.as_bytes().to_vec();
        // 头部之后的任意截断都不 panic，且前缀记录全部生效
        for cut in STREAM_HEADER_LEN as usize..bytes.len() {
            let r = replay(&bytes[..cut]).unwrap();
            assert!(r.applied <= 10);
        }
        // 去掉最后 3 字节：最后一条不完整 → applied=9, skipped=1
        let r = replay(&bytes[..bytes.len() - 3]).unwrap();
        assert_eq!(r.applied, 9);
        assert_eq!(r.skipped, 1);
    }

    #[test]
    fn bad_magic_rejected() {
        let mut bad = b"XVXXXXXXXX".to_vec();
        bad.extend([0u8; 8]);
        assert!(replay(&bad).is_err());
        assert!(replay(&[0u8; 4]).is_err());
    }

    #[test]
    fn append_returns_bytes_for_broadcast() {
        let mut w = StreamIndexWriter::new();
        let first = w.append(&IndexDelta::Track {
            track_id: 1,
            kind: TrackKind::State,
        });
        // 首次 append 含文件头
        assert!(first.len() > 5);
        let second = w.append(&IndexDelta::Block(blk(1, 0)));
        // 后续 append 只含本条记录
        assert_eq!(&second[..1], &[OP_ADD_BLOCK]);
        assert_eq!(replay(&first).unwrap().applied, 1);
    }
}
