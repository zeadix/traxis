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
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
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
pub const OP_ATTACHMENT: u8 = 0x09;
pub const OP_METADATA: u8 = 0x0C;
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
    pub metadata: std::collections::BTreeMap<String, String>,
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

/// A message view valid until the reader advances. Use the owned iterator
/// instead when queuing messages for later processing.
#[derive(Debug, PartialEq, Eq)]
pub struct McapMessageRef<'a> {
    pub channel_id: u16,
    pub sequence: u32,
    pub log_time_ns: u64,
    pub publish_time_ns: u64,
    pub data: &'a [u8],
}

/// A normal borrowed message plus an optional view with a little-endian u32
/// payload length inserted between the MCAP message fields and the data.
/// Both slices refer to the same validated, stream-owned chunk.
#[cfg(all(feature = "zstd-c", not(target_arch = "wasm32")))]
#[derive(Debug)]
pub struct FramedMessage<'a> {
    pub message: McapMessageRef<'a>,
    pub frame: Option<&'a [u8]>,
    /// CRC of the complete reframed byte slice, when a large tail was shared
    /// with the verified MCAP chunk.
    pub frame_crc: Option<u32>,
}

impl McapMessageRef<'_> {
    /// Detach the payload only when it must outlive the current chunk.
    pub fn into_owned(self) -> McapMessage {
        McapMessage {
            channel_id: self.channel_id,
            sequence: self.sequence,
            log_time_ns: self.log_time_ns,
            publish_time_ns: self.publish_time_ns,
            data: self.data.to_vec(),
        }
    }
}

// ---------------------------------------------------------------- 底层记录读取

fn read_exact(r: &mut impl Read, n: usize) -> Result<Vec<u8>> {
    // A forged record length must not allocate the whole declared length up front.
    let mut buf = Vec::new();
    read_into(r, n, &mut buf)?;
    Ok(buf)
}

fn read_into(r: &mut impl Read, n: usize, buf: &mut Vec<u8>) -> Result<()> {
    buf.clear();
    buf.reserve(n.min(1024 * 1024));
    r.take(n as u64).read_to_end(buf)?;
    if buf.len() != n {
        return Err(FormatError::UnexpectedEof);
    }
    Ok(())
}

/// 读取一条记录头（opcode + length），返回 (opcode, payload_len)。
fn next_record_head(r: &mut impl Read) -> Result<(u8, u64)> {
    let mut head = [0u8; 9];
    r.read_exact(&mut head)?;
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
    let mut metadata = std::collections::BTreeMap::new();
    let mut fields = Reader::new(r.len_prefixed_bytes()?);
    while fields.remaining() > 0 {
        metadata.insert(fields.str()?, fields.str()?);
    }
    Ok(McapChannel {
        id,
        schema_id,
        topic,
        message_encoding,
        metadata,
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
    let mut data = Vec::new();
    ChunkDecoder::default().parse_into(payload, &mut data)?;
    Ok(data)
}

// Keep a single decoder per stream. Do not retain unusually large chunks
// while processing the rest of a recording.
const REUSE_LIMIT: usize = 4 * 1024 * 1024;

// MCAP writers often flush a chunk immediately after an oversized message.
// Allow room for small records ahead of it without parsing the chunk twice.
#[cfg(all(feature = "zstd-c", not(target_arch = "wasm32")))]
const TAIL_START: usize = 64 * 1024;

#[derive(Default)]
struct ChunkDecoder {
    #[cfg(feature = "zstd-c")]
    zstd: Option<zstd::bulk::Decompressor<'static>>,
    #[cfg(feature = "zstd-c")]
    prefix: Option<zstd::stream::raw::Decoder<'static>>,
    #[cfg(all(feature = "zstd-c", not(target_arch = "wasm32")))]
    checked_tail: Option<u32>,
}

/// A planning hint is not a validated message. It must only be used before
/// a second, full scan via next_ref() that validates every chunk and CRC.
#[derive(Debug)]
pub struct MessageHint {
    pub channel_id: u16,
    pub log_time_ns: u64,
    pub data_len: u64,
}

pub enum PlanningItem<T> {
    Message(T),
    Hint(MessageHint),
}

impl ChunkDecoder {
    #[cfg(feature = "zstd-c")]
    fn single_message(
        &mut self,
        records: &[u8],
        expected: u64,
        allow: &dyn Fn(u16) -> bool,
    ) -> Option<MessageHint> {
        use zstd::stream::raw::Operation;
        use zstd::zstd_safe::{get_frame_content_size, DParameter};

        // Limit this optimization to ordinary, large, known-size frames. Never
        // allocate a buffer based on a possibly corrupt message length.
        if !(512 * 1024..=REUSE_LIMIT as u64).contains(&expected)
            || get_frame_content_size(records).ok().flatten() != Some(expected)
            || zstd::zstd_safe::find_frame_compressed_size(records) != Ok(records.len())
        {
            return None;
        }
        if self.prefix.is_none() {
            let mut decoder = zstd::stream::raw::Decoder::new().ok()?;
            decoder.set_parameter(DParameter::WindowLogMax(22)).ok()?;
            self.prefix = Some(decoder);
        }
        let decoder = self.prefix.as_mut()?;
        decoder.reinit().ok()?;
        // One MCAP record header (9) and one Message header (22).
        let mut prefix = [0u8; 31];
        if decoder
            .run_on_buffers(records, &mut prefix)
            .ok()?
            .bytes_written
            != prefix.len()
        {
            return None;
        }
        let mut r = Reader::new(&prefix);
        if r.u8().ok()? != OP_MESSAGE || r.u64().ok()? != expected - 9 {
            return None;
        }
        let message = parse_message(&prefix[9..]).ok()?;
        allow(message.channel_id).then_some(MessageHint {
            channel_id: message.channel_id,
            log_time_ns: message.log_time_ns,
            data_len: expected - prefix.len() as u64,
        })
    }

    fn parse_into(&mut self, payload: &[u8], data: &mut Vec<u8>) -> Result<()> {
        self.read_chunk(payload, data, None).map(|_| ())
    }

    fn read_chunk(
        &mut self,
        payload: &[u8],
        data: &mut Vec<u8>,
        _allow: Option<&dyn Fn(u16) -> bool>,
    ) -> Result<Option<MessageHint>> {
        let mut r = Reader::new(payload);
        let _start = r.u64()?;
        let _end = r.u64()?;
        let expected = r.u64()?;
        let crc = r.u32()?;
        let compression = std::str::from_utf8(r.len_prefixed_bytes()?)
            .map_err(|_| FormatError::InconsistentIndex("invalid utf-8 in string".into()))?;
        let records_length = r.u64()?;
        if records_length != r.remaining() as u64 {
            return Err(FormatError::UnexpectedEof);
        }
        if cfg!(target_arch = "wasm32") && expected > 128 * 1024 * 1024 {
            return Err(FormatError::InconsistentBlock(
                "chunk exceeds browser limit".into(),
            ));
        }
        let records = &payload[r.position()..];
        #[cfg(feature = "zstd-c")]
        if compression == "zstd" && _start == _end {
            if let Some(hint) =
                _allow.and_then(|allow| self.single_message(records, expected, allow))
            {
                data.clear();
                return Ok(Some(hint));
            }
        }
        self.decompress(compression, records, expected, data)?;
        // Full reads always check the decompressed payload.
        // Use runtime CPU dispatch there and keep the WASM reader self-contained.
        #[cfg(all(feature = "zstd-c", not(target_arch = "wasm32")))]
        {
            self.checked_tail = (crc != 0 && data.len() >= 512 * 1024)
                .then(|| crc32fast::hash(&data[TAIL_START..]));
        }
        let checksum = || {
            #[cfg(all(feature = "zstd-c", not(target_arch = "wasm32")))]
            if let Some(tail) = self.checked_tail {
                return xv_format::crc::append_crc(
                    crc32fast::hash(&data[..TAIL_START]),
                    tail,
                    data.len() - TAIL_START,
                );
            }
            xv_format::crc::extend_payload(0, data)
        };
        if crc != 0 && checksum() != crc {
            return Err(FormatError::InconsistentBlock(
                "MCAP chunk CRC mismatch".into(),
            ));
        }
        if data.len() as u64 != expected {
            return Err(FormatError::InconsistentBlock(
                "invalid uncompressed size".into(),
            ));
        }
        Ok(None)
    }
}

fn parse_message(payload: &[u8]) -> Result<McapMessageRef<'_>> {
    if payload.len() < 22 {
        return Err(FormatError::UnexpectedEof);
    }
    let mut r = Reader::new(payload);
    let channel_id = r.u16()?;
    let sequence = r.u32()?;
    let log_time_ns = r.u64()?;
    let publish_time_ns = r.u64()?;
    Ok(McapMessageRef {
        channel_id,
        sequence,
        log_time_ns,
        publish_time_ns,
        data: &payload[22..],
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
            let payload = read_exact(
                &mut f,
                usize::try_from(len).map_err(|_| FormatError::UnexpectedEof)?,
            )?;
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

    let footer = size - FOOTER_RECORD_LEN - 8;
    if summary_start != 0 {
        let end = if summary_offset_start == 0 {
            footer
        } else {
            summary_offset_start
        };
        if !(8..=footer).contains(&summary_start) || !(summary_start..=footer).contains(&end) {
            return Err(FormatError::InconsistentIndex(
                "invalid MCAP summary offsets".into(),
            ));
        }
        f.seek(SeekFrom::Start(summary_start))?;
        walk_records(&mut (&mut f).take(end - summary_start), &mut summary, false)?;
    }
    // Statistics and repeated schemas/channels are individually optional in MCAP.
    let incomplete = summary.statistics.as_ref().is_some_and(|st| {
        st.channel_count as usize > summary.channels.len()
            || st.schema_count as usize > summary.schemas.len()
    });
    if summary_start == 0
        || summary.channels.is_empty()
        || incomplete
        || summary
            .channels
            .iter()
            .any(|ch| ch.schema_id != 0 && !summary.schemas.iter().any(|s| s.id == ch.schema_id))
    {
        summary.channels.clear();
        summary.schemas.clear();
        f.seek(SeekFrom::Start(8))?;
        walk_records(&mut BufReader::new(f).take(footer - 8), &mut summary, true)?;
    }
    Ok(summary)
}

fn register<T: PartialEq>(records: &mut Vec<T>, item: T, id: impl Fn(&T) -> u16) -> Result<()> {
    if let Some(existing) = records.iter().find(|r| id(r) == id(&item)) {
        if existing != &item {
            return Err(FormatError::InconsistentIndex(
                "conflicting MCAP registration".into(),
            ));
        }
    } else {
        records.push(item);
    }
    Ok(())
}

/// 走查记录流，收集 Schema/Channel/Statistics/Header。
/// summary 段不含 Chunk；数据段 fallback 路径需要解压 chunk 内的注册记录。
fn walk_records(
    r: &mut std::io::Take<impl Read>,
    summary: &mut McapSummary,
    decompress_chunks: bool,
) -> Result<()> {
    let mut decoder = ChunkDecoder::default();
    let mut uncompressed = Vec::new();
    while r.limit() > 0 {
        let (op, len) = next_record_head(r)?;
        if len > r.limit() {
            return Err(FormatError::UnexpectedEof);
        }
        if !matches!(
            op,
            OP_HEADER | OP_SCHEMA | OP_CHANNEL | OP_STATISTICS | OP_CHUNK | OP_FOOTER | OP_DATA_END
        ) {
            if std::io::copy(&mut r.take(len), &mut std::io::sink())? != len {
                return Err(FormatError::UnexpectedEof);
            }
            continue;
        }
        let payload = read_exact(
            r,
            usize::try_from(len).map_err(|_| FormatError::UnexpectedEof)?,
        )?;
        match op {
            OP_HEADER => {
                let mut rr = Reader::new(&payload);
                summary.profile = parse_str(&payload, &mut rr)?;
                summary.library = parse_str(&payload, &mut rr)?;
            }
            OP_SCHEMA => register(&mut summary.schemas, parse_schema(&payload)?, |s| s.id)?,
            OP_CHANNEL => register(&mut summary.channels, parse_channel(&payload)?, |c| c.id)?,
            OP_STATISTICS => {
                summary.statistics = Some(parse_statistics(&payload)?);
            }
            OP_CHUNK if decompress_chunks => {
                decoder.parse_into(&payload, &mut uncompressed)?;
                walk_inner(&uncompressed, summary)?;
                if uncompressed.capacity() > REUSE_LIMIT {
                    uncompressed = Vec::new();
                }
            }
            OP_FOOTER | OP_DATA_END => break,
            _ => {}
        }
    }
    Ok(())
}

fn inner_record<'a>(r: &mut Reader<'a>) -> Result<(u8, &'a [u8])> {
    let op = r.u8()?;
    let len = usize::try_from(r.u64()?).map_err(|_| FormatError::UnexpectedEof)?;
    Ok((op, r.bytes(len)?))
}

fn walk_inner(records: &[u8], summary: &mut McapSummary) -> Result<()> {
    let mut r = Reader::new(records);
    while r.remaining() != 0 {
        let (op, payload) = inner_record(&mut r)?;
        match op {
            OP_SCHEMA => register(&mut summary.schemas, parse_schema(payload)?, |s| s.id)?,
            OP_CHANNEL => register(&mut summary.channels, parse_channel(payload)?, |c| c.id)?,
            _ => {}
        }
    }
    Ok(())
}

impl ChunkDecoder {
    fn decompress(
        &mut self,
        compression: &str,
        records: &[u8],
        expected: u64,
        out: &mut Vec<u8>,
    ) -> Result<()> {
        // Reserve the expected payload plus the overflow probe for common chunks.
        // An untrusted size must not force a large allocation before decoding.
        out.clear();
        let capacity = expected.min(REUSE_LIMIT as u64) as usize + 1;
        match compression {
            "" => {
                if records.len() as u64 != expected {
                    return Err(FormatError::InconsistentBlock(
                        "invalid uncompressed size".into(),
                    ));
                }
                out.extend_from_slice(records);
                Ok(())
            }
            "zstd" => {
                // A complete small chunk fits the existing allocation bound. Bulk
                // decoding avoids a second streaming buffer and repeated copies.
                // A malformed size, unknown content length or multiple frames must
                // still go through the bounded stream decoder and overflow probe.
                #[cfg(feature = "zstd-c")]
                if expected <= REUSE_LIMIT as u64
                    && zstd::zstd_safe::get_frame_content_size(records)
                        .ok()
                        .flatten()
                        == Some(expected)
                    && zstd::zstd_safe::find_frame_compressed_size(records) == Ok(records.len())
                {
                    let decoder = self.zstd.get_or_insert_with(Default::default);
                    // A few extra header bytes on a 3 MiB camera frame
                    // must not double the buffer past the reuse limit and
                    // make the next record allocate it all over again.
                    let size = expected as usize;
                    if size > REUSE_LIMIT / 2 {
                        out.reserve_exact(size.next_multiple_of(64 * 1024).min(REUSE_LIMIT));
                    } else {
                        out.reserve(size);
                    }
                    decoder
                        .decompress_to_buffer(records, out)
                        .map_err(|_| FormatError::InconsistentBlock("zstd decode error".into()))?;
                    return Ok(());
                }
                out.reserve(capacity);
                #[cfg(feature = "zstd-c")]
                let dec = zstd::stream::read::Decoder::with_buffer(records)?;
                #[cfg(not(feature = "zstd-c"))]
                let dec = ruzstd::decoding::StreamingDecoder::new(records)
                    .map_err(|_| FormatError::InconsistentBlock("zstd frame error".into()))?;
                dec.take(expected.saturating_add(1))
                    .read_to_end(out)
                    .map_err(|_| FormatError::InconsistentBlock("zstd decode error".into()))?;
                Ok(())
            }
            "lz4" => {
                out.reserve(capacity);
                let dec = lz4_flex::frame::FrameDecoder::new(records);
                dec.take(expected.saturating_add(1))
                    .read_to_end(out)
                    .map_err(|_| FormatError::InconsistentBlock("lz4 decode error".into()))?;
                Ok(())
            }
            other => Err(FormatError::InvalidCompressionCode(other.len() as u8)),
        }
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
    decoder: ChunkDecoder,
    /// Offset and total length of each top-level Attachment or Metadata record.
    pub auxiliary: Vec<(u64, u64)>,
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
        let reader = BufReader::with_capacity(1 << 20, src);
        Ok(Self {
            reader,
            eof: false,
            chunk: Vec::new(),
            chunk_pos: 0,
            decoder: ChunkDecoder::default(),
            auxiliary: Vec::new(),
        })
    }

    /// Borrow from the current chunk until the next read. The owned iterator
    /// below shares this exact path, including CRC and length validation.
    pub fn next_ref(&mut self) -> Result<Option<McapMessageRef<'_>>> {
        match self.read_next(None)? {
            Some(PlanningItem::Message(message)) => Ok(Some(message)),
            None => Ok(None),
            Some(PlanningItem::Hint(_)) => unreachable!("full reads cannot return hints"),
        }
    }

    /// For synchronous consumers of large messages only. Reuse four bytes of
    /// the already consumed inner record header. The next read starts beyond
    /// this message and the original input is never written. Top-level
    /// messages have no spare prefix in the buffer.
    #[cfg(all(feature = "zstd-c", not(target_arch = "wasm32")))]
    pub fn next_framed(&mut self, minimum_data: usize) -> Result<Option<FramedMessage<'_>>> {
        if self.eof {
            return Ok(None);
        }
        let item = self.next_payload(None);
        let chunk = &mut self.chunk;
        let tail = self.decoder.checked_tail;
        let result = item.and_then(move |item| {
            let range = match item {
                Some(PlanningItem::Message(range)) => range,
                Some(PlanningItem::Hint(_)) => unreachable!("full reads cannot return hints"),
                None => return Ok(None),
            };
            const HEADER: usize = 22;
            let len = range.len().saturating_sub(HEADER);
            if range.start < 4
                || range.len() < HEADER
                || len < minimum_data
                || len > u32::MAX as usize
            {
                return Ok(Some(FramedMessage {
                    message: parse_message(&chunk[range])?,
                    frame: None,
                    frame_crc: None,
                }));
            }
            let start = range.start - 4;
            // Rewritten headers, including those of earlier messages, must
            // precede the entire shared suffix and this must be the last record.
            let intact = range.end == chunk.len() && range.start + HEADER <= TAIL_START;
            let bytes = &mut chunk[start..range.end];
            bytes.copy_within(4..4 + HEADER, 0);
            bytes[HEADER..HEADER + 4].copy_from_slice(&(len as u32).to_le_bytes());
            let frame_crc = tail.filter(|_| intact).map(|tail| {
                let prefix = TAIL_START - start;
                xv_format::crc::append_crc(
                    crc32fast::hash(&bytes[..prefix]),
                    tail,
                    bytes.len() - prefix,
                )
            });
            Ok(Some(FramedMessage {
                message: McapMessageRef {
                    data: &bytes[HEADER + 4..],
                    ..parse_message(&bytes[..HEADER])?
                },
                frame: Some(bytes),
                frame_crc,
            }))
        });
        if !matches!(result, Ok(Some(_))) {
            self.eof = true;
        }
        result
    }

    /// Read a planning hint only for explicitly allowed channels. The caller
    /// must perform a subsequent complete validated scan before publishing.
    #[cfg(feature = "zstd-c")]
    pub fn next_for_plan(
        &mut self,
        allow: &dyn Fn(u16) -> bool,
    ) -> Result<Option<PlanningItem<McapMessageRef<'_>>>> {
        self.read_next(Some(allow))
    }

    fn read_next(
        &mut self,
        allow: Option<&dyn Fn(u16) -> bool>,
    ) -> Result<Option<PlanningItem<McapMessageRef<'_>>>> {
        if self.eof {
            return Ok(None);
        }
        let message = self.next_payload(allow).and_then(|item| match item {
            Some(PlanningItem::Message(range)) => {
                parse_message(&self.chunk[range]).map(|m| Some(PlanningItem::Message(m)))
            }
            Some(PlanningItem::Hint(hint)) => Ok(Some(PlanningItem::Hint(hint))),
            None => Ok(None),
        });
        if !matches!(message, Ok(Some(_))) {
            self.eof = true;
        }
        message
    }

    fn next_payload(
        &mut self,
        allow: Option<&dyn Fn(u16) -> bool>,
    ) -> Result<Option<PlanningItem<std::ops::Range<usize>>>> {
        loop {
            while self.chunk_pos < self.chunk.len() {
                let mut r = Reader::new(&self.chunk[self.chunk_pos..]);
                let (op, payload) = inner_record(&mut r)?;
                self.chunk_pos += r.position();
                if op == OP_MESSAGE {
                    return Ok(Some(PlanningItem::Message(
                        self.chunk_pos - payload.len()..self.chunk_pos,
                    )));
                }
            }
            if self.chunk.capacity() > REUSE_LIMIT {
                self.chunk = Vec::new();
                self.chunk_pos = 0;
            }
            let (op, len) = next_record_head(&mut self.reader)?;
            match op {
                OP_MESSAGE => {
                    // Top-level payloads have no chunk envelope. Read directly
                    // into reusable storage instead of constructing a record.
                    let len = usize::try_from(len).map_err(|_| FormatError::UnexpectedEof)?;
                    read_into(&mut self.reader, len, &mut self.chunk)?;
                    self.chunk_pos = len;
                    return Ok(Some(PlanningItem::Message(0..len)));
                }
                OP_CHUNK => {
                    let len = usize::try_from(len).map_err(|_| FormatError::UnexpectedEof)?;
                    let hint = if let Some(payload) = self.reader.buffer().get(..len) {
                        let hint = self.decoder.read_chunk(payload, &mut self.chunk, allow)?;
                        self.reader.consume(len);
                        hint
                    } else {
                        let payload = read_exact(&mut self.reader, len)?;
                        self.decoder.read_chunk(&payload, &mut self.chunk, allow)?
                    };
                    self.chunk_pos = 0;
                    if let Some(hint) = hint {
                        return Ok(Some(PlanningItem::Hint(hint)));
                    }
                }
                OP_DATA_END if len == 4 => {
                    let mut crc = [0; 4];
                    self.reader.read_exact(&mut crc)?;
                    return Ok(None);
                }
                OP_FOOTER | OP_DATA_END => {
                    return Err(FormatError::InconsistentBlock(
                        "invalid or missing DataEnd".into(),
                    ))
                }
                _ => {
                    if matches!(op, OP_ATTACHMENT | OP_METADATA) {
                        self.auxiliary.push((
                            self.reader.stream_position()? - 9,
                            len.checked_add(9).ok_or(FormatError::UnexpectedEof)?,
                        ));
                    }
                    self.reader.seek_relative(
                        i64::try_from(len).map_err(|_| FormatError::UnexpectedEof)?,
                    )?;
                }
            }
        }
    }
}

impl<R: Read + Seek> Iterator for MessageStream<R> {
    type Item = Result<McapMessage>;

    fn next(&mut self) -> Option<Self::Item> {
        self.next_ref()
            .transpose()
            .map(|m| m.map(McapMessageRef::into_owned))
    }
}

pub const CRATE_VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod size_tests {
    use super::*;

    #[cfg(feature = "zstd-c")]
    #[test]
    fn adjacent_large_frames_keep_the_validated_chunk_allocation() {
        let mut decoder = ChunkDecoder::default();
        let mut decoded = Vec::new();
        let mut raw = vec![19u8; 3 * 1024 * 1024 + 5];
        let mut read = |bytes: &[u8], out: &mut Vec<u8>| {
            let coded = zstd::bulk::compress(bytes, 1).unwrap();
            decoder
                .decompress("zstd", &coded, bytes.len() as u64, out)
                .unwrap();
            assert_eq!(out.as_slice(), bytes);
            assert!(out.capacity() <= REUSE_LIMIT);
        };
        read(&raw, &mut decoded);
        let ptr = decoded.as_ptr();
        raw.extend_from_slice(&[1; 6]);
        read(&raw, &mut decoded);
        assert_eq!(ptr, decoded.as_ptr());
        raw.resize(REUSE_LIMIT, 20);
        read(&raw, &mut decoded);
    }
    #[cfg(feature = "zstd-c")]
    #[test]
    fn zstd_single_and_concatenated_frames_keep_the_same_length_checks() {
        let mut decoder = ChunkDecoder::default();
        let mut decoded = Vec::new();
        let data: Vec<u8> = (0..65537).map(|i| i as u8).collect();
        let size = data.len() as u64;
        let mut coded = zstd::bulk::compress(&data, 3).unwrap();
        decoder
            .decompress("zstd", &coded, size, &mut decoded)
            .unwrap();
        assert_eq!(decoded, data);
        decoder.decompress("zstd", &coded, 5, &mut decoded).unwrap();
        assert_eq!(
            decoded.len(),
            6,
            "one overflow byte must be visible to parse_chunk"
        );
        coded.extend(zstd::bulk::compress(&data, 3).unwrap());
        decoder
            .decompress("zstd", &coded, 2 * size, &mut decoded)
            .unwrap();
        assert_eq!(decoded, data.repeat(2));
        coded.pop();
        assert!(decoder
            .decompress("zstd", &coded, 2 * size, &mut decoded)
            .is_err());
    }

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

#[cfg(test)]
mod stream_tests {
    use super::*;
    use std::io::Cursor;
    fn records(bytes: &mut Vec<u8>, op: u8, payload: &[u8]) {
        bytes.push(op);
        bytes.extend_from_slice(&(payload.len() as u64).to_le_bytes());
        bytes.extend(payload);
    }

    #[cfg(feature = "zstd-c")]
    fn chunk(inner: &[u8]) -> Vec<u8> {
        let mut out = vec![0; 16];
        out.extend_from_slice(&(inner.len() as u64).to_le_bytes());
        out.extend_from_slice(&xv_format::crc::extend_payload(0, inner).to_le_bytes());
        xv_format::bytes::put_str(&mut out, "zstd");
        let frame = zstd::bulk::compress(inner, 3).unwrap();
        out.extend_from_slice(&(frame.len() as u64).to_le_bytes());
        out.extend(frame);
        out
    }

    #[cfg(all(feature = "zstd-c", not(target_arch = "wasm32")))]
    #[test]
    fn framed_reads_reuse_only_consumed_headers_after_crc_validation() {
        let mut source = MCAP_MAGIC.to_vec();
        let mut inner = Vec::new();
        let mut msg: Vec<u8> = (0..22).collect();
        msg.resize(22 + 65536, 7);
        records(&mut source, OP_MESSAGE, &msg);
        records(&mut inner, OP_MESSAGE, &msg);
        records(&mut inner, OP_MESSAGE, &msg[..22]);
        records(&mut inner, OP_MESSAGE, &msg);
        let mut coded = chunk(&inner);
        records(&mut source, OP_CHUNK, &coded);
        records(&mut source, OP_DATA_END, &[0; 4]);
        let mut reader = MessageStream::open_from(Cursor::new(&source)).unwrap();
        let top = reader.next_framed(65536).unwrap().unwrap();
        assert!(top.frame.is_none());
        assert_eq!(top.message, parse_message(&msg).unwrap());
        for i in 0..2 {
            if i == 1 {
                let empty = reader.next_framed(65536).unwrap().unwrap();
                assert!(empty.frame.is_none());
                assert!(empty.message.data.is_empty());
            }
            let item = reader.next_framed(65536).unwrap().unwrap();
            let frame = item.frame.unwrap();
            assert!(std::ptr::eq(
                &frame[xv_format::MESSAGE_PREFIX_LENGTH..],
                item.message.data
            ));
            assert_eq!(item.message, parse_message(&msg).unwrap());
            let mut expected = Vec::new();
            xv_format::encode_message(
                &mut expected,
                &xv_format::MessageRecord {
                    channel_id: item.message.channel_id,
                    sequence: item.message.sequence,
                    log_time_ns: item.message.log_time_ns,
                    publish_time_ns: item.message.publish_time_ns,
                    data: item.message.data,
                },
            )
            .unwrap();
            assert_eq!(frame, expected);
        }
        assert!(reader.next_framed(0).unwrap().is_none());
        coded[24] ^= 1;
        let mut bad = MCAP_MAGIC.to_vec();
        records(&mut bad, OP_CHUNK, &coded);
        let mut reader = MessageStream::open_from(Cursor::new(bad)).unwrap();
        assert!(reader
            .next_framed(0)
            .unwrap_err()
            .to_string()
            .contains("CRC"));
        assert!(reader.next_framed(0).unwrap().is_none());
    }

    #[cfg(feature = "zstd-c")]
    #[test]
    fn hints_are_only_for_opted_in_single_messages_and_never_bypass_full_crc() {
        let mut payload = vec![0; 22];
        payload[..2].copy_from_slice(&42u16.to_le_bytes());
        payload[6..14].copy_from_slice(&713u64.to_le_bytes());
        payload.resize(22 + 512 * 1024, 7);
        let mut one = Vec::new();
        records(&mut one, OP_MESSAGE, &payload);
        let mut single = chunk(&one);
        let mut source = MCAP_MAGIC.to_vec();
        for _ in 0..3 {
            records(&mut source, OP_CHUNK, &single);
        }
        records(&mut one, OP_MESSAGE, &payload[..22]);
        records(&mut source, OP_CHUNK, &chunk(&one));
        records(&mut source, OP_DATA_END, &[0; 4]);
        let mut reader = MessageStream::open_from(Cursor::new(&source)).unwrap();
        assert!(
            matches!(reader.next_for_plan(&|_| false).unwrap(), Some(PlanningItem::Message(m)) if m.data == &payload[22..])
        );
        for _ in 0..2 {
            let Some(PlanningItem::Hint(h)) = reader.next_for_plan(&|id| id == 42).unwrap() else {
                panic!("expected one header")
            };
            assert_eq!(
                (h.channel_id, h.log_time_ns, h.data_len),
                (42, 713, 512 * 1024)
            );
        }
        assert!(
            matches!(reader.next_for_plan(&|_| true).unwrap(), Some(PlanningItem::Message(m)) if m.data == &payload[22..])
        );
        assert!(reader.next_ref().unwrap().unwrap().data.is_empty());
        assert!(reader.next_ref().unwrap().is_none());

        single[24] ^= 1;
        let mut bad = MCAP_MAGIC.to_vec();
        records(&mut bad, OP_CHUNK, &single);
        let mut full = MessageStream::open_from(Cursor::new(bad)).unwrap();
        assert!(full.next_ref().unwrap_err().to_string().contains("CRC"));
    }

    #[cfg(all(feature = "zstd-c", not(target_arch = "wasm32")))]
    #[test]
    fn framed_crc_requires_an_intact_verified_suffix_in_the_current_chunk() {
        let big: Vec<_> = (0..600_000).map(|n| (n % 245) as u8).collect();
        let mut source = MCAP_MAGIC.to_vec();
        let mut inner = Vec::new();
        records(&mut inner, OP_MESSAGE, &big);
        let mut coded = chunk(&inner);
        records(&mut source, OP_CHUNK, &coded);
        // A chunk without its own checksum must not inherit the previous one.
        coded[24..28].fill(0);
        records(&mut source, OP_CHUNK, &coded);
        // The second rewrite starts before the suffix. The first record's
        // bytes are not part of the second record's XVP checksum.
        inner.clear();
        records(&mut inner, OP_MESSAGE, &big[..321]);
        records(&mut inner, OP_MESSAGE, &big);
        records(&mut source, OP_CHUNK, &chunk(&inner));
        // Neither a non-final message nor a later header in the suffix qualifies.
        records(&mut inner, OP_MESSAGE, &big);
        records(&mut source, OP_CHUNK, &chunk(&inner));
        let mut corrupt = chunk(&inner);
        corrupt[24] ^= 1;
        records(&mut source, OP_CHUNK, &corrupt);
        let mut reader = MessageStream::open_from(Cursor::new(source)).unwrap();
        for shared in [true, false, false, true, false, false, false] {
            let item = reader.next_framed(0).unwrap().unwrap();
            assert_eq!(
                item.frame_crc,
                shared.then(|| crc32fast::hash(item.frame.unwrap()))
            );
        }
        assert!(reader
            .next_framed(0)
            .unwrap_err()
            .to_string()
            .contains("CRC"));
        assert!(reader.next_framed(0).unwrap().is_none());
    }

    #[test]
    fn borrowed_and_owned_reads_share_the_cursor_and_release_large_buffers() {
        let mut src = MCAP_MAGIC.to_vec();
        let mut msg = vec![0; 22];
        msg[0..2].copy_from_slice(&42u16.to_le_bytes());
        msg[2..6].copy_from_slice(&506u32.to_le_bytes());
        msg[6..14].copy_from_slice(&u64::MAX.to_le_bytes());
        msg[14..22].copy_from_slice(&2u64.to_le_bytes());
        msg.resize(REUSE_LIMIT + 1, 9);
        records(&mut src, OP_MESSAGE, &msg);
        let offset = src.len() as u64;
        records(&mut src, OP_METADATA, &[0; 123]);
        msg.truncate(23);
        msg[22] = 7;
        records(&mut src, OP_MESSAGE, &msg);
        records(&mut src, OP_MESSAGE, &msg[..22]);
        records(&mut src, OP_DATA_END, &[0; 4]);

        let mut reader = MessageStream::open_from(Cursor::new(src)).unwrap();
        let first = reader.next_ref().unwrap().unwrap();
        assert_eq!(first.channel_id, 42);
        assert_eq!(first.sequence, 506);
        assert_eq!(first.log_time_ns, u64::MAX);
        assert_eq!(first.publish_time_ns, 2);
        assert_eq!(first.data.len(), REUSE_LIMIT + 1 - 22);
        assert_eq!(first.data.last(), Some(&9));
        let second = reader.next().unwrap().unwrap();
        assert!(reader.chunk.capacity() <= REUSE_LIMIT);
        assert!(reader.next_ref().unwrap().unwrap().data.is_empty());
        assert_eq!(second.data, [7]);
        assert!(reader.next_ref().unwrap().is_none());
        assert_eq!(reader.auxiliary, [(offset, 132)]);
    }

    #[test]
    fn invalid_reused_chunk_never_exposes_stale_messages() {
        let mut inner = Vec::new();
        records(&mut inner, OP_MESSAGE, &[0; 23]);
        let mut chunk = vec![0; 40];
        chunk[16..24].copy_from_slice(&(inner.len() as u64).to_le_bytes());
        chunk[24..28].copy_from_slice(&xv_format::crc::crc32(&inner).to_le_bytes());
        chunk[32..40].copy_from_slice(&(inner.len() as u64).to_le_bytes());
        chunk.extend(inner);
        let mut src = MCAP_MAGIC.to_vec();
        records(&mut src, OP_CHUNK, &chunk);
        *chunk.last_mut().unwrap() ^= 1;
        records(&mut src, OP_CHUNK, &chunk);
        records(&mut src, OP_DATA_END, &[0; 4]);
        let mut reader = MessageStream::open_from(Cursor::new(src)).unwrap();
        assert_eq!(reader.next_ref().unwrap().unwrap().data, [0]);
        assert!(reader.next_ref().is_err());
        assert!(reader.next().is_none());
        assert!(reader.next_ref().unwrap().is_none());
    }

    #[test]
    fn reads_interleaved_chunks_and_top_level_and_requires_data_end() {
        let mut src = MCAP_MAGIC.to_vec();
        let mut msg = vec![0; 22];
        records(&mut src, OP_MESSAGE, &msg);
        msg[0] = 1;
        let mut inner = Vec::new();
        records(&mut inner, OP_MESSAGE, &msg);
        let mut chunk = vec![0; 40];
        chunk[16..24].copy_from_slice(&(inner.len() as u64).to_le_bytes());
        chunk[32..40].copy_from_slice(&(inner.len() as u64).to_le_bytes());
        chunk.extend(&inner);
        records(&mut src, OP_CHUNK, &chunk);
        msg[0] = 2;
        records(&mut src, OP_MESSAGE, &msg);
        let end = src.len();
        records(&mut src, OP_DATA_END, &[0; 4]);
        let read = |s: &[u8]| {
            MessageStream::open_from(Cursor::new(s))
                .unwrap()
                .map(|r| r.map(|m| m.channel_id))
                .collect::<Result<Vec<_>>>()
        };
        assert_eq!(read(&src).unwrap(), [0, 1, 2]);
        assert!(read(&src[..end]).is_err());
        assert!(read(&src[..end + 3]).is_err());
        assert!(read(&src[..end + 12]).is_err());
    }
}
