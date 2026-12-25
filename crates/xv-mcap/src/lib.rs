//! xv-mcap：面向转换的最小 MCAP 读取器。
//!
//! 已按真实录制校验的字节布局（MCAP 0.x）：
//! - 记录 = `opcode u8 + length u64 + payload`
//! - Chunk：`start u64, end u64, uncompressed_size u64, uncompressed_crc u32,
//!   compression str(u32len+utf8), records_length u64, records`（compression 为字符串
//!   ""/"zstd"/"lz4"，**不是** u8 枚举）
//! - Message：`channel_id u16, sequence u32, log_time u64, publish_time u64, data`
//! - Footer（文件尾）：`summary_start u64, summary_offset_start u64, summary_crc u32`；
//!   summary_start == 0 表示无 summary 段
//! - Statistics：`message_count u64, schema_count u16, channel_count u32,
//!   attachment_count u32, metadata_count u32, chunk_count u32,
//!   message_start_time u64, message_end_time u64`
//!
//! 职责边界：只做读；轨道规划/转码/写 XVP 由 xv-convert 完成。

use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use xv_format::bytes::Reader;
use xv_format::error::{FormatError, Result};

pub const MCAP_MAGIC: [u8; 8] = [0x89, b'M', b'C', b'A', b'P', 0x30, b'\r', b'\n'];

// opcodes
pub const OP_HEADER: u8 = 0x01;
pub const OP_FOOTER: u8 = 0x02;
pub const OP_SCHEMA: u8 = 0x03;
pub const OP_CHANNEL: u8 = 0x04;
pub const OP_MESSAGE: u8 = 0x05;
pub const OP_CHUNK: u8 = 0x06;
pub const OP_STATISTICS: u8 = 0x0B;
pub const OP_DATA_END: u8 = 0x0F;

/// 无 schema 通道的 sentinel。
pub const NO_SCHEMA: u16 = 0xFFFF;
/// footer 记录总长：opcode(1) + length(8) + payload(20)。
const FOOTER_RECORD_LEN: u64 = 29;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McapSchema {
    pub id: u16,
    pub name: String,
    pub encoding: String,
    pub data: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McapChannel {
    pub id: u16,
    pub schema_id: u16,
    pub topic: String,
    pub message_encoding: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McapStatistics {
    pub message_count: u64,
    pub schema_count: u16,
    pub channel_count: u32,
    pub chunk_count: u32,
    pub message_start_time: u64,
    pub message_end_time: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct McapSummary {
    pub profile: String,
    pub library: String,
    pub schemas: Vec<McapSchema>,
    pub channels: Vec<McapChannel>,
    pub statistics: Option<McapStatistics>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McapMessage {
    pub channel_id: u16,
    pub sequence: u32,
    pub log_time_ns: u64,
    pub publish_time_ns: u64,
    pub data: Vec<u8>,
}

// ---------------------------------------------------------------- 底层记录读取

fn read_exact(r: &mut impl Read, n: usize) -> Result<Vec<u8>> {
    let mut buf = vec![0u8; n];
    r.read_exact(&mut buf)?;
    Ok(buf)
}

/// 读取一条记录头（opcode + length），返回 (opcode, payload_len)。
fn next_record_head(r: &mut impl Read) -> Result<(u8, u64)> {
    let head = read_exact(r, 9)?;
    let op = head[0];
    let len = u64::from_le_bytes(head[1..9].try_into().unwrap());
    Ok((op, len))
}

fn parse_str(_payload: &[u8], r: &mut Reader<'_>) -> Result<String> {
    r.str()
}

fn parse_schema(payload: &[u8]) -> Result<McapSchema> {
    let mut r = Reader::new(payload);
    Ok(McapSchema {
        id: r.u16()?,
        name: parse_str(payload, &mut r)?,
        encoding: parse_str(payload, &mut r)?,
        data: r.len_prefixed_bytes()?.to_vec(),
    })
}

fn parse_channel(payload: &[u8]) -> Result<McapChannel> {
    let mut r = Reader::new(payload);
    let id = r.u16()?;
    let schema_id = r.u16()?;
    let topic = parse_str(payload, &mut r)?;
    let message_encoding = parse_str(payload, &mut r)?;
    // 其余为 metadata map（u32 计数 + (str,str)[]），转换器不消费
    Ok(McapChannel {
        id,
        schema_id,
        topic,
        message_encoding,
    })
}

fn parse_statistics(payload: &[u8]) -> Result<McapStatistics> {
    let mut r = Reader::new(payload);
    let message_count = r.u64()?;
    let schema_count = r.u16()?;
    let channel_count = r.u32()?;
    let _attachment_count = r.u32()?;
    let _metadata_count = r.u32()?;
    let chunk_count = r.u32()?;
    let message_start_time = r.u64()?;
    let message_end_time = r.u64()?;
    Ok(McapStatistics {
        message_count,
        schema_count,
        channel_count,
        chunk_count,
        message_start_time,
        message_end_time,
    })
}

/// Decode and validate one MCAP Chunk payload (without the record header).
pub fn parse_chunk(payload: &[u8]) -> Result<Vec<u8>> {
    let mut r = Reader::new(payload);
    r.u64()?; // start
    r.u64()?; // end
    let expected = r.u64()?;
    let crc = r.u32()?;
    let compression = parse_str(payload, &mut r)?;
    let records_length = r.u64()?;
    let length = usize::try_from(records_length).map_err(|_| FormatError::UnexpectedEof)?;
    if 40usize
        .checked_add(compression.len())
        .and_then(|n| n.checked_add(length))
        != Some(payload.len())
    {
        return Err(FormatError::UnexpectedEof);
    }
    if cfg!(target_arch = "wasm32") && expected > 128 * 1024 * 1024 {
        return Err(FormatError::InconsistentBlock(
            "chunk exceeds browser limit".into(),
        ));
    }
    let data = decompress_chunk(&compression, &payload[payload.len() - length..], expected)?;
    if crc != 0 && xv_format::crc::extend_payload(0, &data) != crc {
        return Err(FormatError::InconsistentBlock(
            "MCAP chunk CRC mismatch".into(),
        ));
    }
    if data.len() as u64 != expected {
        return Err(FormatError::InconsistentBlock(
            "invalid uncompressed size".into(),
        ));
    }
    Ok(data)
}

fn parse_message(payload: &[u8]) -> Result<McapMessage> {
    if payload.len() < 22 {
        return Err(FormatError::UnexpectedEof);
    }
    let mut r = Reader::new(payload);
    let channel_id = r.u16()?;
    let sequence = r.u32()?;
    let log_time_ns = r.u64()?;
    let publish_time_ns = r.u64()?;
    Ok(McapMessage {
        channel_id,
        sequence,
        log_time_ns,
        publish_time_ns,
        data: payload[22..].to_vec(),
    })
}

// ---------------------------------------------------------------- summary 读取

/// 读取文件级元信息（footer -> summary 段；无 summary 时扫描数据段注册记录）。
/// 不解压任何 chunk 的消息内容（仅注册记录所在 chunk 除外，见 fallback 注释）。
pub fn read_summary(path: &Path) -> Result<McapSummary> {
    let f = File::open(path)?;
    let size = f.metadata()?.len();
    read_summary_from(f, size)
}

/// F3：从字节流读 summary（wasm/内存管线用；size 供尾部定位）。
pub fn read_summary_from<R: Read + Seek>(mut f: R, size: u64) -> Result<McapSummary> {
    if size < MCAP_MAGIC.len() as u64 + FOOTER_RECORD_LEN + MCAP_MAGIC.len() as u64 {
        return Err(FormatError::UnexpectedEof);
    }
    // magic
    let magic = read_exact(&mut f, 8)?;
    if magic != MCAP_MAGIC {
        return Err(FormatError::InvalidMagic);
    }
    // 首记录固定为 Header（profile/library）
    let mut summary = McapSummary::default();
    {
        f.seek(SeekFrom::Start(8))?;
        let (op, len) = next_record_head(&mut f)?;
        if op == OP_HEADER {
            let payload = read_exact(&mut f, len as usize)?;
            let mut rr = Reader::new(&payload);
            summary.profile = parse_str(&payload, &mut rr)?;
            summary.library = parse_str(&payload, &mut rr)?;
        }
    }
    // 尾部 footer：[footer 记录][magic]
    f.seek(SeekFrom::End(-((FOOTER_RECORD_LEN + 8) as i64)))?;
    let tail = read_exact(&mut f, FOOTER_RECORD_LEN as usize + 8)?;
    if tail[FOOTER_RECORD_LEN as usize..] != MCAP_MAGIC {
        return Err(FormatError::InvalidMagic);
    }
    let (op, len) = {
        let mut r = Reader::new(&tail);
        (r.u8()?, r.u64()?)
    };
    if op != OP_FOOTER || len != 20 {
        return Err(FormatError::InconsistentIndex(
            "footer record not found at tail".into(),
        ));
    }
    let mut r = Reader::new(&tail[9..]);
    let summary_start = r.u64()?;
    let summary_offset_start = r.u64()?;

    if summary_start != 0 && summary_offset_start > summary_start {
        // summary 段：[summary_start, summary_offset_start)
        f.seek(SeekFrom::Start(summary_start))?;
        let mut br = f.take(summary_offset_start - summary_start);
        walk_records(&mut br, &mut summary, false)?;
        Ok(summary)
    } else {
        // 无 summary：扫描数据段的 Schema/Channel 注册（chunk 内部也可能有注册记录，
        // 此路径需要解压全部 chunk 才能保证完整注册表--转换器对无 summary 文件
        // 会先 `mcap recover`）
        f.seek(SeekFrom::Start(8))?;
        let mut br = BufReader::new(&mut f);
        walk_records(&mut br, &mut summary, true)?;
        Ok(summary)
    }
}

/// 走查记录流，收集 Schema/Channel/Statistics/Header。
/// summary 段不含 Chunk；数据段 fallback 路径需要解压 chunk 内的注册记录。
fn walk_records(
    r: &mut impl Read,
    summary: &mut McapSummary,
    decompress_chunks: bool,
) -> Result<()> {
    loop {
        let (op, len) = match next_record_head(r) {
            Ok(v) => v,
            Err(FormatError::Io(_)) => break, // EOF
            Err(e) => return Err(e),
        };
        let payload = read_exact(r, len as usize)?;
        match op {
            OP_HEADER => {
                let mut rr = Reader::new(&payload);
                summary.profile = parse_str(&payload, &mut rr)?;
                summary.library = parse_str(&payload, &mut rr)?;
            }
            OP_SCHEMA => summary.schemas.push(parse_schema(&payload)?),
            OP_CHANNEL => summary.channels.push(parse_channel(&payload)?),
            OP_STATISTICS => {
                summary.statistics = Some(parse_statistics(&payload)?);
            }
            OP_CHUNK if decompress_chunks => {
                let uncompressed = parse_chunk(&payload)?;
                walk_inner(&uncompressed, summary)?;
            }
            OP_FOOTER | OP_DATA_END => break,
            _ => {}
        }
    }
    Ok(())
}

fn walk_inner(records: &[u8], summary: &mut McapSummary) -> Result<()> {
    let mut pos = 0usize;
    while pos + 9 <= records.len() {
        let op = records[pos];
        let len = u64::from_le_bytes(records[pos + 1..pos + 9].try_into().unwrap()) as usize;
        let payload_end = (pos + 9).saturating_add(len);
        if payload_end > records.len() {
            return Err(FormatError::UnexpectedEof);
        }
        let payload = &records[pos + 9..payload_end];
        match op {
            OP_SCHEMA => summary.schemas.push(parse_schema(payload)?),
            OP_CHANNEL => summary.channels.push(parse_channel(payload)?),
            _ => {}
        }
        pos = payload_end;
    }
    Ok(())
}

fn decompress_chunk(compression: &str, records: &[u8], expected: u64) -> Result<Vec<u8>> {
    // Reserve the expected payload plus the overflow probe for common chunks.
    // An untrusted size must not force a large allocation before decoding.
    let capacity = expected.min(4 * 1024 * 1024) as usize + 1;
    match compression {
        "" => Ok(records.to_vec()),
        "zstd" => {
            let mut out = Vec::with_capacity(capacity);
            let dec = ruzstd::decoding::StreamingDecoder::new(records)
                .map_err(|_| FormatError::InconsistentBlock("zstd frame error".into()))?;
            dec.take(expected.saturating_add(1))
                .read_to_end(&mut out)
                .map_err(|_| FormatError::InconsistentBlock("zstd decode error".into()))?;
            Ok(out)
        }
        "lz4" => {
            let mut out = Vec::with_capacity(capacity);
            let dec = lz4_flex::frame::FrameDecoder::new(records);
            dec.take(expected.saturating_add(1))
                .read_to_end(&mut out)
                .map_err(|_| FormatError::InconsistentBlock("lz4 decode error".into()))?;
            Ok(out)
        }
        other => Err(FormatError::InvalidCompressionCode(other.len() as u8)),
    }
}

// ---------------------------------------------------------------- 消息流

/// 顺序消息流：沿数据段逐记录走查，chunk 解压后在内存中逐消息产出。
/// F3：泛型消息流（内存 Cursor / 文件 BufReader 通用）
pub struct MessageStream<R: Read + Seek = BufReader<File>> {
    reader: BufReader<R>,
    eof: bool,
    chunk: Vec<u8>,
    chunk_pos: usize,
}

impl MessageStream {
    pub fn open(path: &Path) -> Result<Self> {
        let f = File::open(path)?;
        Self::open_from(BufReader::new(f))
    }
}

/// F3：泛型消息流实现（内存 Cursor / 任意 Read+Seek）。
impl<R: Read + Seek> MessageStream<R> {
    /// 从任意 Read+Seek（内存 Cursor 等）打开。
    pub fn open_from(mut src: R) -> Result<Self> {
        let magic = read_exact(&mut src, 8)?;
        if magic != MCAP_MAGIC {
            return Err(FormatError::InvalidMagic);
        }
        let mut reader = BufReader::with_capacity(1 << 20, src);
        reader.seek(SeekFrom::Start(8))?;
        Ok(Self {
            reader,
            eof: false,
            chunk: Vec::new(),
            chunk_pos: 0,
        })
    }

    fn fill_next_chunk(&mut self) -> Result<bool> {
        loop {
            if self.eof {
                return Ok(false);
            }
            let (op, len) = match next_record_head(&mut self.reader) {
                Ok(v) => v,
                Err(FormatError::Io(_)) => {
                    self.eof = true;
                    return Ok(false);
                }
                Err(e) => return Err(e),
            };
            let payload = read_exact(&mut self.reader, len as usize)?;
            match op {
                OP_CHUNK => {
                    self.chunk = parse_chunk(&payload)?;
                    self.chunk_pos = 0;
                    return Ok(true);
                }
                OP_FOOTER | OP_DATA_END => {
                    self.eof = true;
                    return Ok(false);
                }
                _ => {} // Schema/Channel/MessageIndex 等在顶层出现时跳过
            }
        }
    }

    fn next_in_chunk(&mut self) -> Option<Result<McapMessage>> {
        while self.chunk_pos + 9 <= self.chunk.len() {
            let op = self.chunk[self.chunk_pos];
            let len = u64::from_le_bytes(
                self.chunk[self.chunk_pos + 1..self.chunk_pos + 9]
                    .try_into()
                    .unwrap(),
            ) as usize;
            let payload_end = (self.chunk_pos + 9).saturating_add(len);
            if payload_end > self.chunk.len() {
                self.chunk_pos = self.chunk.len();
                return Some(Err(FormatError::UnexpectedEof));
            }
            let payload = &self.chunk[self.chunk_pos + 9..payload_end];
            self.chunk_pos = payload_end;
            if op == OP_MESSAGE {
                return Some(parse_message(payload));
            }
            // chunk 内的 Schema/Channel 注册记录：跳过（注册表来自 summary/前置扫描）
        }
        None
    }
}

impl<R: Read + Seek> Iterator for MessageStream<R> {
    type Item = Result<McapMessage>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if let Some(msg) = self.next_in_chunk() {
                return Some(msg);
            }
            match self.fill_next_chunk() {
                Ok(true) => continue,
                Ok(false) => return None,
                Err(e) => {
                    self.eof = true;
                    return Some(Err(e));
                }
            }
        }
    }
}

pub const CRATE_VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod size_tests {
    use super::*;
    #[test]
    fn checks_entire_chunk_including_partial_word() {
        let data: Vec<_> = (0..4099).map(|n| (n * 17) as u8).collect();
        let mut chunk = vec![0; 40];
        let len = (data.len() as u64).to_le_bytes();
        chunk[16..24].copy_from_slice(&len);
        chunk[24..28].copy_from_slice(&xv_format::crc::crc32(&data).to_le_bytes());
        chunk[32..40].copy_from_slice(&len);
        chunk.extend_from_slice(&data);
        assert_eq!(parse_chunk(&chunk).unwrap(), data);
        for i in [40, 53, chunk.len() - 1] {
            chunk[i] ^= 1;
            assert!(parse_chunk(&chunk).is_err());
            chunk[i] ^= 1;
        }
    }

    #[test]
    fn rejects_inconsistent_chunk_lengths() {
        let mut chunk = vec![0; 41];
        chunk[32] = 1;
        chunk[16] = 1;
        assert_eq!(parse_chunk(&chunk).unwrap(), [0]);
        chunk[24] = 1;
        assert!(parse_chunk(&chunk).is_err());
        chunk[24..28].copy_from_slice(&xv_format::crc::crc32(&[0]).to_le_bytes());
        assert_eq!(parse_chunk(&chunk).unwrap(), [0]);
        chunk[16] = 2;
        assert!(parse_chunk(&chunk).is_err());
        chunk[32..40].fill(255);
        assert!(parse_chunk(&chunk).is_err());
    }
}
