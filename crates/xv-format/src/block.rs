//! 块（XVBLK002）：块头、cell 表、消息帧、二级索引的编解码与构建器（规范 §5）。
//!
//! 块内布局：`[块头 96B][cell 表][负载][二级索引]`。
//! 压缩经闭包注入（`Fn(&[u8]) -> Option<Vec<u8>>`），本 crate 不依赖任何压缩库。

use crate::bytes::{put_u16, put_u32, put_u64, Reader};
use crate::crc::crc32;
use crate::error::{FormatError, Result};
use crate::index::FrameRecord;
use crate::types::*;
use crate::varint::write_uvarint;

// ---------------------------------------------------------------- 块头

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BlockHeader {
    pub track_id: u32,
    pub flags: u8,
    pub compression: Compression,
    pub start_time_ns: u64,
    pub end_time_ns: u64,
    pub message_count: u32,
    /// 未压缩负载大小（cell 轨 = 各 cell 未压缩字节之和；视频轨 = 存储大小）。
    pub uncompressed_size: u64,
    pub stored_size: u64,
    /// 相对块起点；无 cell 表时为 0。
    pub cell_table_offset: u64,
    pub cell_table_length: u64,
    /// 相对块起点。
    pub secondary_index_offset: u64,
    pub secondary_index_length: u64,
    /// 未压缩负载的 CRC32（视频轨为存储负载）。
    pub payload_crc32: u32,
}

impl BlockHeader {
    pub fn encode(&self) -> [u8; BLOCK_HEADER_LENGTH as usize] {
        let mut out = [0u8; BLOCK_HEADER_LENGTH as usize];
        out[..8].copy_from_slice(&BLOCK_MAGIC);
        out[8..10].copy_from_slice(&FORMAT_VERSION.to_le_bytes());
        out[10..12].copy_from_slice(&BLOCK_HEADER_LENGTH.to_le_bytes());
        out[12..16].copy_from_slice(&self.track_id.to_le_bytes());
        out[16] = self.flags;
        out[17] = self.compression.code();
        // reserved u16 @18..20 保持 0
        out[20..28].copy_from_slice(&self.start_time_ns.to_le_bytes());
        out[28..36].copy_from_slice(&self.end_time_ns.to_le_bytes());
        out[36..40].copy_from_slice(&self.message_count.to_le_bytes());
        out[40..48].copy_from_slice(&self.uncompressed_size.to_le_bytes());
        out[48..56].copy_from_slice(&self.stored_size.to_le_bytes());
        out[56..64].copy_from_slice(&self.cell_table_offset.to_le_bytes());
        out[64..72].copy_from_slice(&self.cell_table_length.to_le_bytes());
        out[72..80].copy_from_slice(&self.secondary_index_offset.to_le_bytes());
        out[80..88].copy_from_slice(&self.secondary_index_length.to_le_bytes());
        out[88..92].copy_from_slice(&self.payload_crc32.to_le_bytes());
        let header_crc32 = crc32(&out[..92]);
        out[92..96].copy_from_slice(&header_crc32.to_le_bytes());
        out
    }

    pub fn decode(bytes: &[u8]) -> Result<Self> {
        if bytes.len() < BLOCK_HEADER_LENGTH as usize {
            return Err(FormatError::UnexpectedEof);
        }
        let mut r = Reader::new(bytes);
        if r.bytes(8)? != BLOCK_MAGIC {
            return Err(FormatError::InvalidMagic);
        }
        let version = r.u16()?;
        if version != FORMAT_VERSION {
            return Err(FormatError::UnsupportedVersion(version));
        }
        let header_length = r.u16()?;
        if header_length != BLOCK_HEADER_LENGTH {
            return Err(FormatError::BadHeaderLength {
                expected: BLOCK_HEADER_LENGTH,
                found: header_length,
            });
        }
        let track_id = r.u32()?;
        let flags = r.u8()?;
        let compression = Compression::from_code(r.u8()?)?;
        let _reserved = r.u16()?;
        let start_time_ns = r.u64()?;
        let end_time_ns = r.u64()?;
        let message_count = r.u32()?;
        let uncompressed_size = r.u64()?;
        let stored_size = r.u64()?;
        let cell_table_offset = r.u64()?;
        let cell_table_length = r.u64()?;
        let secondary_index_offset = r.u64()?;
        let secondary_index_length = r.u64()?;
        let payload_crc32 = r.u32()?;
        let header_crc32 = r.u32()?;
        if header_crc32 != crc32(&bytes[..92]) {
            return Err(FormatError::HeaderCrcMismatch {
                expected: header_crc32,
                found: crc32(&bytes[..92]),
            });
        }
        Ok(Self {
            track_id,
            flags,
            compression,
            start_time_ns,
            end_time_ns,
            message_count,
            uncompressed_size,
            stored_size,
            cell_table_offset,
            cell_table_length,
            secondary_index_offset,
            secondary_index_length,
            payload_crc32,
        })
    }
}

// ---------------------------------------------------------------- cell 表

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CellRecord {
    pub channel_id: u16,
    pub message_count: u64,
    pub start_time_ns: u64,
    pub duration_ns: u64,
    pub uncompressed_size: u64,
    pub stored_size: u64,
    /// 负载区内偏移（存储字节流中的位置，绝对值）。
    pub payload_offset: u64,
}

pub fn encode_cell_table(cells: &[CellRecord], block_start_time: u64) -> Vec<u8> {
    let mut out = Vec::new();
    write_uvarint(&mut out, cells.len() as u64);
    let mut prev_payload_offset: Option<u64> = None;
    for c in cells {
        put_u16(&mut out, c.channel_id);
        write_uvarint(&mut out, c.message_count);
        write_uvarint(&mut out, c.start_time_ns.saturating_sub(block_start_time));
        write_uvarint(&mut out, c.duration_ns);
        write_uvarint(&mut out, c.uncompressed_size);
        write_uvarint(&mut out, c.stored_size);
        let offset = match prev_payload_offset {
            Some(p) => c.payload_offset.saturating_sub(p),
            None => c.payload_offset,
        };
        write_uvarint(&mut out, offset);
        prev_payload_offset = Some(c.payload_offset);
    }
    out
}

pub fn decode_cell_table(bytes: &[u8], block_start_time: u64) -> Result<Vec<CellRecord>> {
    let mut r = Reader::new(bytes);
    let n = r.uvarint()? as usize;
    if n > (1 << 22) {
        return Err(FormatError::InconsistentBlock(
            "cell count unreasonably large".into(),
        ));
    }
    let mut cells = Vec::with_capacity(n.min(4096));
    let mut prev_payload_offset: Option<u64> = None;
    for _ in 0..n {
        let channel_id = r.u16()?;
        let message_count = r.uvarint()?;
        let start_delta = r.uvarint()?;
        let duration_ns = r.uvarint()?;
        let uncompressed_size = r.uvarint()?;
        let stored_size = r.uvarint()?;
        let offset_field = r.uvarint()?;
        let payload_offset = match prev_payload_offset {
            Some(p) => p
                .checked_add(offset_field)
                .ok_or_else(|| FormatError::InconsistentBlock("payload_offset overflow".into()))?,
            None => offset_field,
        };
        cells.push(CellRecord {
            channel_id,
            message_count,
            start_time_ns: block_start_time
                .checked_add(start_delta)
                .ok_or_else(|| FormatError::InconsistentBlock("cell start_time overflow".into()))?,
            duration_ns,
            uncompressed_size,
            stored_size,
            payload_offset,
        });
        prev_payload_offset = Some(payload_offset);
    }
    Ok(cells)
}

// ---------------------------------------------------------------- 消息帧

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MessageRecord<T = Vec<u8>> {
    pub channel_id: u16,
    pub sequence: u32,
    pub log_time_ns: u64,
    pub publish_time_ns: u64,
    pub data: T,
}

pub fn encode_message(buf: &mut Vec<u8>, m: &MessageRecord<impl AsRef<[u8]>>) -> Result<()> {
    let data = m.data.as_ref();
    if data.len() > u32::MAX as usize {
        return Err(FormatError::MessageTooLarge(data.len()));
    }
    put_u16(buf, m.channel_id);
    put_u32(buf, m.sequence);
    put_u64(buf, m.log_time_ns);
    put_u64(buf, m.publish_time_ns);
    put_u32(buf, data.len() as u32);
    buf.extend_from_slice(data);
    Ok(())
}

pub fn decode_message(bytes: &[u8], pos: &mut usize) -> Result<MessageRecord> {
    let mut r = Reader::new(&bytes[*pos..]);
    let channel_id = r.u16()?;
    let sequence = r.u32()?;
    let log_time_ns = r.u64()?;
    let publish_time_ns = r.u64()?;
    let data = r.len_prefixed_bytes()?.to_vec();
    *pos += r.position();
    Ok(MessageRecord {
        channel_id,
        sequence,
        log_time_ns,
        publish_time_ns,
        data,
    })
}

/// 解析一整段 cell 负载（或未压缩块负载）中的全部消息。
pub fn decode_messages(bytes: &[u8]) -> Result<Vec<MessageRecord>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < bytes.len() {
        out.push(decode_message(bytes, &mut pos)?);
    }
    Ok(out)
}

// ---------------------------------------------------------------- 二级索引

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SecondaryIndexEntry {
    pub channel_id: u16,
    pub log_time_ns: u64,
    pub cell_id: u64,
    /// cell 内绝对偏移（指向消息前缀起点）。
    pub offset_in_cell: u64,
    /// data 字节数（不含 26 字节前缀）。
    pub message_length: u64,
    pub flags: u64,
}

pub fn encode_secondary(entries: &[SecondaryIndexEntry], block_start_time: u64) -> Vec<u8> {
    let mut out = Vec::new();
    for e in entries {
        write_uvarint(&mut out, e.channel_id as u64);
        write_uvarint(&mut out, e.log_time_ns.saturating_sub(block_start_time));
        write_uvarint(&mut out, e.cell_id);
        write_uvarint(&mut out, e.offset_in_cell);
        write_uvarint(&mut out, e.message_length);
        write_uvarint(&mut out, e.flags);
    }
    out
}

pub fn decode_secondary(bytes: &[u8], block_start_time: u64) -> Result<Vec<SecondaryIndexEntry>> {
    let mut r = Reader::new(bytes);
    let mut out = Vec::new();
    while r.remaining() > 0 {
        let channel_id = r.uvarint()? as u16;
        out.push(SecondaryIndexEntry {
            channel_id,
            log_time_ns: block_start_time
                .checked_add(r.uvarint()?)
                .ok_or_else(|| FormatError::InconsistentBlock("log_time overflow".into()))?,
            cell_id: r.uvarint()?,
            offset_in_cell: r.uvarint()?,
            message_length: r.uvarint()?,
            flags: r.uvarint()?,
        });
    }
    Ok(out)
}

// ---------------------------------------------------------------- 块构建器（非视频轨）

/// state/midrate 轨块构建器：消息按到达顺序分组成 cell（同通道连续、未压缩 <= 64KiB），
/// 同时生成二级索引。压缩对整块全有或全无（任一 cell 不可压缩则整块存储原样）。
pub struct BlockBuilder {
    track_id: u32,
    cells: Vec<CellAccum>,
    secondary: Vec<SecondaryIndexEntry>,
    message_count: u32,
    max_cell_bytes: usize,
    // The converter may commit closed cells before finishing a large block.
    // Only this prefix contains compressed bytes, with a running CRC over
    // their original payloads in cell order.
    sealed: usize,
    sealed_crc: u32,
}

struct CellAccum {
    channel_id: u16,
    payload: Vec<u8>,
    raw_len: usize,
    message_count: u64,
    start_time: u64,
    end_time: u64,
}

impl BlockBuilder {
    pub fn new(track_id: u32) -> Self {
        Self {
            track_id,
            cells: Vec::new(),
            secondary: Vec::new(),
            message_count: 0,
            max_cell_bytes: MAX_CELL_UNCOMPRESSED,
            sealed: 0,
            sealed_crc: 0,
        }
    }

    /// 追加一条消息（必须按 log_time 升序传入）。
    pub fn push(&mut self, msg: MessageRecord<impl AsRef<[u8]>>) -> Result<()> {
        let len = msg.data.as_ref().len();
        if len > u32::MAX as usize {
            return Err(FormatError::MessageTooLarge(len));
        }
        let need_new = match self.cells.last() {
            Some(c) => {
                self.cells.len() == self.sealed
                    || c.channel_id != msg.channel_id
                    || c.payload.len() + MESSAGE_PREFIX_LENGTH + len > self.max_cell_bytes
            }
            None => true,
        };
        if need_new {
            self.cells.push(CellAccum {
                channel_id: msg.channel_id,
                payload: Vec::with_capacity(MESSAGE_PREFIX_LENGTH + len),
                raw_len: 0,
                message_count: 0,
                start_time: msg.log_time_ns,
                end_time: msg.log_time_ns,
            });
        }
        let cell_idx = self.cells.len() - 1;
        let cell = self.cells.last_mut().unwrap();
        let offset_in_cell = cell.payload.len() as u64;
        encode_message(&mut cell.payload, &msg)?;
        self.secondary.push(SecondaryIndexEntry {
            channel_id: msg.channel_id,
            log_time_ns: msg.log_time_ns,
            cell_id: cell_idx as u64,
            offset_in_cell,
            message_length: len as u64,
            flags: 0,
        });
        cell.message_count += 1;
        cell.end_time = msg.log_time_ns;
        self.message_count += 1;
        cell.raw_len = cell.payload.len();
        Ok(())
    }

    /// Directly encode a complete, already framed message without allocating
    /// another raw cell. Partial cells must first be committed in order using
    /// the usual builder. No references to the input survive this call.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn push_framed_cell(
        &mut self,
        msg: MessageRecord<impl AsRef<[u8]>>,
        frame: &[u8],
        compress: impl FnMut(&[u8]) -> Option<Vec<u8>>,
    ) -> Result<()> {
        self.push_framed_cell_with_crc(msg, frame, None, compress)
    }

    /// As above, optionally reusing the producer's CRC of the exact frame,
    /// including its XVP prefix. Never pass a checksum of the message data alone.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn push_framed_cell_with_crc(
        &mut self,
        msg: MessageRecord<impl AsRef<[u8]>>,
        frame: &[u8],
        frame_crc: Option<u32>,
        compress: impl FnMut(&[u8]) -> Option<Vec<u8>>,
    ) -> Result<()> {
        if self.sealed != self.cells.len() || frame.len() < self.max_cell_bytes {
            self.push(msg)?;
            return self.compress_closed_cells(compress);
        }
        let mut reader = Reader::new(frame);
        if reader.u16()? != msg.channel_id
            || reader.u32()? != msg.sequence
            || reader.u64()? != msg.log_time_ns
            || reader.u64()? != msg.publish_time_ns
            || !std::ptr::eq(reader.len_prefixed_bytes()?, msg.data.as_ref())
            || reader.remaining() != 0
        {
            return Err(FormatError::InconsistentBlock(
                "invalid framed message".into(),
            ));
        }
        let payload = Self::compress_cell(frame, compress)?;
        self.sealed_crc = match frame_crc {
            Some(crc) => crate::crc::append_crc(self.sealed_crc, crc, frame.len()),
            None => crate::crc::extend_payload(self.sealed_crc, frame),
        };
        self.secondary.push(SecondaryIndexEntry {
            channel_id: msg.channel_id,
            log_time_ns: msg.log_time_ns,
            cell_id: self.sealed as u64,
            offset_in_cell: 0,
            message_length: msg.data.as_ref().len() as u64,
            flags: 0,
        });
        self.cells.push(CellAccum {
            channel_id: msg.channel_id,
            payload,
            raw_len: frame.len(),
            message_count: 1,
            start_time: msg.log_time_ns,
            end_time: msg.log_time_ns,
        });
        self.message_count += 1;
        self.sealed += 1;
        Ok(())
    }

    fn compress_cell(
        raw: &[u8],
        mut compress: impl FnMut(&[u8]) -> Option<Vec<u8>>,
    ) -> Result<Vec<u8>> {
        let mut bytes = compress(raw)
            .ok_or_else(|| FormatError::InconsistentBlock("cell compression failed".into()))?;
        // A bulk compressor can return a vector with a raw-frame-sized
        // capacity even if only a few KiB are needed.
        bytes.shrink_to_fit();
        Ok(bytes)
    }

    /// Commit complete cells to Zstd storage without changing the block's
    /// boundaries. This is opt-in for encoders which always emit Zstd or fail.
    /// The last partial cell remains writable. After the first commitment,
    /// finish() must reject compression failures instead of mixing encodings.
    pub fn compress_closed_cells(
        &mut self,
        mut compress: impl FnMut(&[u8]) -> Option<Vec<u8>>,
    ) -> Result<()> {
        let count = self.cells.len();
        for cell in &mut self.cells[self.sealed..] {
            if self.sealed + 1 == count && cell.raw_len < self.max_cell_bytes {
                break;
            }
            let payload = Self::compress_cell(&cell.payload, &mut compress)?;
            self.sealed_crc = crate::crc::extend_payload(self.sealed_crc, &cell.payload);
            cell.payload = payload;
            self.sealed += 1;
        }
        Ok(())
    }

    pub fn message_count(&self) -> u32 {
        self.message_count
    }

    pub fn is_empty(&self) -> bool {
        self.message_count == 0
    }

    /// 组装块字节。`intended` 为期望的压缩方式；`compress` 返回 None 表示不值得压缩
    /// （此时整块退化为不压缩存储，规则：块级压缩全有或全无）。
    pub fn finish(
        self,
        intended: Compression,
        mut compress: impl FnMut(&[u8]) -> Option<Vec<u8>>,
    ) -> Result<Vec<u8>> {
        if self.cells.is_empty() {
            return Err(FormatError::InconsistentBlock(
                "cannot finish empty block".into(),
            ));
        }
        let block_start = self.cells[0].start_time;

        // 先尝试全部 cell 压缩；任一失败则【全部】按原样存储（契约：块级压缩全有或全无，
        // 否则部分 cell 存压缩字节而块头标 None 会导致读取端解码失败）
        let mut compressed: Vec<Option<Vec<u8>>> =
            Vec::with_capacity(self.cells.len() - self.sealed);
        let mut all_ok = true;
        for c in &self.cells[self.sealed..] {
            let z = compress(&c.payload);
            if z.is_none() {
                all_ok = false;
            }
            compressed.push(z);
        }
        if self.sealed > 0 && (!all_ok || intended != Compression::Zstd) {
            return Err(FormatError::InconsistentBlock(
                "incomplete compressed block".into(),
            ));
        }
        let compression = if all_ok { intended } else { Compression::None };

        // Accumulate the checksum in cell order. Write payloads directly
        // into the output instead of staging two extra block-sized copies.
        let mut stored_size = 0u64;
        let mut uncompressed_size = 0u64;
        let mut payload_crc32 = self.sealed_crc;
        let mut cell_records: Vec<CellRecord> = Vec::with_capacity(self.cells.len());
        let payload = |i: usize| {
            if all_ok && i >= self.sealed {
                compressed[i - self.sealed]
                    .as_deref()
                    .expect("all cells compressed")
            } else {
                self.cells[i].payload.as_slice()
            }
        };
        for (i, c) in self.cells.iter().enumerate() {
            let stored_bytes = payload(i);
            let payload_offset = stored_size;
            stored_size += stored_bytes.len() as u64;
            uncompressed_size += c.raw_len as u64;
            if i >= self.sealed {
                payload_crc32 = crate::crc::extend_payload(payload_crc32, &c.payload);
            }
            cell_records.push(CellRecord {
                channel_id: c.channel_id,
                message_count: c.message_count,
                start_time_ns: c.start_time,
                duration_ns: c.end_time.saturating_sub(c.start_time),
                uncompressed_size: c.raw_len as u64,
                stored_size: stored_bytes.len() as u64,
                payload_offset,
            });
        }

        let cell_table = encode_cell_table(&cell_records, block_start);
        let secondary = encode_secondary(&self.secondary, block_start);
        let cell_table_offset = BLOCK_HEADER_LENGTH as u64;
        let cell_table_length = cell_table.len() as u64;
        let secondary_offset = cell_table_offset + cell_table_length + stored_size;

        let header = BlockHeader {
            track_id: self.track_id,
            flags: FLAG_HAS_CELL_TABLE as u8,
            compression,
            start_time_ns: block_start,
            end_time_ns: self.cells.last().unwrap().end_time,
            message_count: self.message_count,
            uncompressed_size,
            stored_size,
            cell_table_offset,
            cell_table_length,
            secondary_index_offset: secondary_offset,
            secondary_index_length: secondary.len() as u64,
            payload_crc32,
        };

        let mut out = Vec::with_capacity(secondary_offset as usize + secondary.len());
        out.extend_from_slice(&header.encode());
        out.extend_from_slice(&cell_table);
        for i in 0..self.cells.len() {
            out.extend_from_slice(payload(i));
        }
        out.extend_from_slice(&secondary);
        debug_assert_eq!(
            out.len() as u64,
            header.secondary_index_offset + secondary.len() as u64
        );
        Ok(out)
    }
}

// ---------------------------------------------------------------- 视频块构建器

/// 视频/图像轨块构建器：帧 = 一个访问单元 = 若干 NAL（各带 u32 长度前缀）。
/// 一个块通常含一个或多个完整 GOP（由转换器决定切分）。
pub struct VideoBlockBuilder {
    track_id: u32,
    payload: Vec<u8>,
    frames: Vec<FrameRecord>,
    start_pts: Option<u64>,
    end_pts: u64,
}

impl VideoBlockBuilder {
    pub fn new(track_id: u32) -> Self {
        Self {
            track_id,
            payload: Vec::new(),
            frames: Vec::new(),
            start_pts: None,
            end_pts: 0,
        }
    }

    /// 追加一帧。`nals` 为该帧的 NAL 单元（不含起始码/长度前缀）。
    pub fn push_frame(&mut self, pts_ns: u64, dts_ns: u64, keyframe: bool, nals: &[&[u8]]) {
        let byte_offset = self.payload.len() as u64;
        for nal in nals {
            put_u32(&mut self.payload, nal.len() as u32);
            self.payload.extend_from_slice(nal);
        }
        let mut flags = 0u8;
        if keyframe {
            flags |= FRAME_FLAG_KEYFRAME;
        }
        self.frames.push(FrameRecord {
            pts_ns,
            dts_ns,
            byte_offset,
            byte_length: self.payload.len() as u64 - byte_offset,
            flags,
        });
        if self.start_pts.is_none() {
            self.start_pts = Some(pts_ns);
        }
        self.end_pts = self.end_pts.max(pts_ns);
    }

    pub fn frame_count(&self) -> u64 {
        self.frames.len() as u64
    }

    pub fn payload_len(&self) -> u64 {
        self.payload.len() as u64
    }

    /// 组装块字节并返回帧记录（供 index.bin 帧表组装；byte_offset 相对本块负载起点，
    /// 调用方按 GOP 切分时即为 GOP 内偏移）。
    pub fn finish(mut self) -> (Vec<u8>, Vec<FrameRecord>) {
        let start = self.start_pts.unwrap_or(0);
        self.frames.sort_by_key(|f| f.byte_offset); // 构建序即偏移序，防御性排序
        let header = BlockHeader {
            track_id: self.track_id,
            flags: if self.frames.first().is_some_and(|f| f.is_keyframe()) {
                FLAG_KEYFRAME_START as u8
            } else {
                0
            },
            compression: Compression::None,
            start_time_ns: start,
            end_time_ns: self.end_pts,
            message_count: self.frames.len() as u32,
            uncompressed_size: self.payload.len() as u64,
            stored_size: self.payload.len() as u64,
            cell_table_offset: 0,
            cell_table_length: 0,
            secondary_index_offset: BLOCK_HEADER_LENGTH as u64,
            secondary_index_length: 0,
            payload_crc32: crc32(&self.payload),
        };
        let mut out = header.encode().to_vec();
        out.extend_from_slice(&self.payload);
        (out, self.frames)
    }
}

/// 解析一帧字节中的 NAL 单元（返回切片）。
pub fn parse_nals(frame_bytes: &[u8]) -> Result<Vec<&[u8]>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < frame_bytes.len() {
        let mut r = Reader::new(&frame_bytes[pos..]);
        let len = r.u32()? as usize;
        if len == 0 {
            return Err(FormatError::InconsistentBlock("zero-length NAL".into()));
        }
        let nal = r.bytes(len)?;
        out.push(nal);
        pos += 4 + len;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(channel_id: u16, t: u64, size: usize) -> MessageRecord {
        MessageRecord {
            channel_id,
            sequence: t as u32,
            log_time_ns: t,
            publish_time_ns: t,
            data: vec![0xa5; size],
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn direct_frames_are_borrowed_and_match_normal_cells_across_partial_tails() {
        let mut direct = BlockBuilder::new(6);
        let mut normal = BlockBuilder::new(6);
        let encode = |raw: &[u8]| Some(crc32(raw).to_le_bytes().to_vec());
        for (i, n) in [
            MAX_CELL_UNCOMPRESSED - MESSAGE_PREFIX_LENGTH,
            100_000,
            2,
            80_000,
            0,
        ]
        .into_iter()
        .enumerate()
        {
            let m = msg(5, i as u64, n);
            normal.push(m.clone()).unwrap();
            if n + MESSAGE_PREFIX_LENGTH < MAX_CELL_UNCOMPRESSED {
                direct.push(m).unwrap();
                continue;
            }
            let mut frame = Vec::new();
            encode_message(&mut frame, &m).unwrap();
            let borrowed = MessageRecord {
                channel_id: m.channel_id,
                sequence: m.sequence,
                log_time_ns: m.log_time_ns,
                publish_time_ns: m.publish_time_ns,
                data: &frame[MESSAGE_PREFIX_LENGTH..],
            };
            if i == 0 {
                assert!(direct.push_framed_cell(m, &frame, encode).is_err());
                assert!(direct
                    .push_framed_cell(borrowed.clone(), &frame, |_| None)
                    .is_err());
                assert!(direct.is_empty());
            }
            // Mix a freshly checked frame, a combined frame and a partial
            // cell that must fall back to the normal builder.
            let checksum = (i > 0).then(|| crc32(&frame));
            direct
                .push_framed_cell_with_crc(borrowed, &frame, checksum, |raw| {
                    if i < 2 {
                        assert!(std::ptr::eq(raw, frame.as_slice()));
                    }
                    encode(raw)
                })
                .unwrap();
        }
        assert_eq!(
            direct.finish(Compression::Zstd, encode).unwrap(),
            normal.finish(Compression::Zstd, encode).unwrap()
        );
    }

    #[test]
    fn block_header_round_trip_with_crc() {
        let h = BlockHeader {
            track_id: 3,
            flags: FLAG_HAS_CELL_TABLE as u8,
            compression: Compression::ZstdDict,
            start_time_ns: 1,
            end_time_ns: 2,
            message_count: 7,
            uncompressed_size: 100,
            stored_size: 60,
            cell_table_offset: BLOCK_HEADER_LENGTH as u64,
            cell_table_length: 12,
            secondary_index_offset: BLOCK_HEADER_LENGTH as u64 + 12 + 60,
            secondary_index_length: 40,
            payload_crc32: 0x1234_5678,
        };
        let bytes = h.encode();
        assert_eq!(bytes.len(), BLOCK_HEADER_LENGTH as usize);
        assert_eq!(BlockHeader::decode(&bytes).unwrap(), h);
        // 头 CRC 损坏必须被检出
        let mut bad = bytes;
        bad[20] ^= 0xff;
        assert!(matches!(
            BlockHeader::decode(&bad),
            Err(FormatError::HeaderCrcMismatch { .. })
        ));
    }

    #[test]
    fn state_block_round_trip_uncompressed() {
        let mut b = BlockBuilder::new(1);
        b.push(msg(8, 1_000, 10)).unwrap();
        b.push(msg(8, 1_010, 12)).unwrap();
        b.push(msg(9, 1_020, 8)).unwrap(); // 通道切换 -> 新 cell
        b.push(msg(9, 1_030, 9)).unwrap();
        let block = b.finish(Compression::ZstdDict, |_| None).unwrap(); // 全部不可压缩 -> None
        let header = BlockHeader::decode(&block).unwrap();
        assert_eq!(header.compression, Compression::None);
        assert_eq!(header.message_count, 4);
        assert_eq!(
            header.flags as u64 & FLAG_HAS_CELL_TABLE,
            FLAG_HAS_CELL_TABLE
        );

        let cell_table = decode_cell_table(
            &block[header.cell_table_offset as usize..][..header.cell_table_length as usize],
            header.start_time_ns,
        )
        .unwrap();
        assert_eq!(cell_table.len(), 2);
        assert_eq!(cell_table[0].channel_id, 8);
        assert_eq!(cell_table[0].message_count, 2);
        assert_eq!(cell_table[1].channel_id, 9);

        let payload_start = (header.cell_table_offset + header.cell_table_length) as usize;
        let payload = &block[payload_start..payload_start + header.stored_size as usize];
        let secondary = decode_secondary(
            &block[header.secondary_index_offset as usize..]
                [..header.secondary_index_length as usize],
            header.start_time_ns,
        )
        .unwrap();
        assert_eq!(secondary.len(), 4);

        // 通过二级索引 + cell 偏移取回消息
        let e = &secondary[2];
        assert_eq!(e.channel_id, 9);
        let cell = &cell_table[e.cell_id as usize];
        let cell_bytes = &payload[cell.payload_offset as usize..][..cell.stored_size as usize];
        let mut pos = e.offset_in_cell as usize;
        let m = decode_message(cell_bytes, &mut pos).unwrap();
        assert_eq!(m.channel_id, 9);
        assert_eq!(m.data.len() as u64, e.message_length);
        assert_eq!(m.log_time_ns, 1_020);

        // payload CRC 校验
        assert_eq!(crc32(payload), header.payload_crc32);
    }

    #[test]
    fn state_block_round_trip_compressed() {
        let mut b = BlockBuilder::new(1);
        for i in 0..10 {
            b.push(msg(8, 1_000 + i, 64)).unwrap();
        }
        // 假压缩器：整体缩小一半（模拟 zstd）
        let block = b
            .finish(Compression::Zstd, |data| {
                if data.len() > 16 {
                    Some(data[..data.len() / 2].to_vec())
                } else {
                    None
                }
            })
            .unwrap();
        let header = BlockHeader::decode(&block).unwrap();
        assert_eq!(header.compression, Compression::Zstd);
        assert!(header.stored_size < header.uncompressed_size);
    }

    #[test]
    fn video_block_round_trip() {
        let mut b = VideoBlockBuilder::new(0);
        let idr = vec![0x26u8, 0x01, 0xaf]; // 假 IDR NAL
        let p1 = vec![0x02u8, 0x01];
        b.push_frame(1_000, 1_000, true, &[&idr]);
        b.push_frame(1_100, 1_100, false, &[&p1]);
        b.push_frame(1_200, 1_200, false, &[&p1, &p1]); // 多 NAL 帧
        let (block, frames) = b.finish();
        let header = BlockHeader::decode(&block).unwrap();
        assert_eq!(header.compression, Compression::None);
        assert_eq!(header.message_count, 3);
        assert_eq!(
            header.flags as u64 & FLAG_KEYFRAME_START,
            FLAG_KEYFRAME_START
        );

        let payload = &block[BLOCK_HEADER_LENGTH as usize..];
        assert_eq!(payload.len() as u64, header.stored_size);
        for f in &frames {
            let frame_bytes = &payload[f.byte_offset as usize..][..f.byte_length as usize];
            let nals = parse_nals(frame_bytes).unwrap();
            assert!(!nals.is_empty());
            for nal in nals {
                assert!(nal.len() >= 2);
            }
        }
        assert!(frames[0].is_keyframe());
        assert!(!frames[1].is_keyframe());
        assert_eq!(frames[2].byte_length, 12); // 2 NAL x (4 长度前缀 + 2 字节)
    }

    #[test]
    fn empty_block_rejected() {
        let b = BlockBuilder::new(1);
        assert!(b.finish(Compression::None, |_| None).is_err());
    }

    #[test]
    fn early_compression_releases_full_cells_and_preserves_block_bytes() {
        // Include an exact boundary, a channel switch, repeated large cells,
        // and partial tail messages which must stay together.
        let mut incremental = BlockBuilder::new(4);
        let mut whole = BlockBuilder::new(4);
        let compress = |data: &[u8]| Some(crc32(data).to_le_bytes().to_vec());
        for (i, (channel, size)) in [
            (1, 100),
            (1, 200),
            (2, MAX_CELL_UNCOMPRESSED - MESSAGE_PREFIX_LENGTH),
            (2, MAX_CELL_UNCOMPRESSED + 1),
            (2, 2 * MAX_CELL_UNCOMPRESSED),
            (2, 1),
            (2, 2),
        ]
        .into_iter()
        .enumerate()
        {
            let m = msg(channel, i as u64, size);
            incremental
                .push(MessageRecord {
                    channel_id: m.channel_id,
                    sequence: m.sequence,
                    log_time_ns: m.log_time_ns,
                    publish_time_ns: m.publish_time_ns,
                    data: &m.data[..],
                })
                .unwrap();
            whole.push(m).unwrap();
            incremental.compress_closed_cells(compress).unwrap();
            if (2..=4).contains(&i) {
                assert_eq!(incremental.sealed, incremental.cells.len());
                assert!(incremental.cells.iter().all(|c| c.payload.capacity() <= 4));
            }
        }
        assert_eq!(incremental.cells.len(), 5);
        assert_eq!(incremental.sealed, 4);
        assert_eq!(
            incremental.finish(Compression::Zstd, compress).unwrap(),
            whole.finish(Compression::Zstd, compress).unwrap()
        );
    }

    #[test]
    fn committed_compression_never_falls_back_to_mixed_payloads() {
        let mut block = BlockBuilder::new(4);
        block.push(msg(1, 0, MAX_CELL_UNCOMPRESSED)).unwrap();
        block.compress_closed_cells(|_| Some(vec![1])).unwrap();
        block.push(msg(1, 1, 13)).unwrap();
        assert!(block.finish(Compression::Zstd, |_| None).is_err());
        let mut block = BlockBuilder::new(4);
        block.push(msg(1, 0, MAX_CELL_UNCOMPRESSED)).unwrap();
        assert!(block.compress_closed_cells(|_| None).is_err());
        block.compress_closed_cells(|_| Some(vec![1])).unwrap();
        assert!(block.finish(Compression::None, |_| None).is_err());
    }

    #[test]
    fn mixed_compression_falls_back_to_all_raw() {
        // 回归：部分 cell 不可压缩时，整块必须全部按原样存储
        // （否则压缩成功的 cell 存了压缩字节而块头标 None，读取端解码失败）
        let mut b = BlockBuilder::new(1);
        // cell 0：可压缩（重复数据）
        b.push(msg(8, 1_000, 4 * 1024)).unwrap();
        // cell 1：不可压缩（随机感强、zstd 无收益 -> 闭包返回 None）
        let mut rnd = 0x1234_5678u64;
        let noisy: Vec<u8> = (0..8 * 1024)
            .map(|_| {
                rnd ^= rnd << 13;
                rnd ^= rnd >> 7;
                rnd ^= rnd << 17;
                rnd as u8
            })
            .collect();
        b.push(MessageRecord {
            channel_id: 9,
            sequence: 1,
            log_time_ns: 1_010,
            publish_time_ns: 1_010,
            data: noisy,
        })
        .unwrap();
        // 闭包：重复数据压缩、噪声返回 None
        let block = b
            .finish(Compression::Zstd, |data| {
                if data.len() > 1000
                    && data.iter().filter(|&&x| x == data[0]).count() > data.len() / 2
                {
                    Some(data[..data.len() / 4].to_vec())
                } else {
                    None
                }
            })
            .unwrap();
        let header = BlockHeader::decode(&block).unwrap();
        // 契约：任一失败 -> 整块 None 且 stored == uncompressed
        assert_eq!(header.compression, Compression::None);
        assert_eq!(header.stored_size, header.uncompressed_size);
        // 全部消息可按原样解码
        let cells = decode_cell_table(
            &block[header.cell_table_offset as usize..][..header.cell_table_length as usize],
            header.start_time_ns,
        )
        .unwrap();
        let payload_start = (header.cell_table_offset + header.cell_table_length) as usize;
        let mut total = 0;
        for cell in &cells {
            let cb = &block[payload_start + cell.payload_offset as usize
                ..payload_start + cell.payload_offset as usize + cell.stored_size as usize];
            let msgs = decode_messages(cb).unwrap();
            total += msgs.len();
        }
        assert_eq!(total, 2);
    }

    #[test]
    fn cell_split_on_size() {
        let mut b = BlockBuilder::new(1);
        // 3 条同通道消息，每条 ~32KiB -> 前两条一条 cell，第三条新 cell
        b.push(msg(8, 1, 32 * 1024 - 30)).unwrap();
        b.push(msg(8, 2, 32 * 1024 - 30)).unwrap();
        b.push(msg(8, 3, 32 * 1024 - 30)).unwrap();
        let block = b.finish(Compression::None, |_| None).unwrap();
        let header = BlockHeader::decode(&block).unwrap();
        let cells = decode_cell_table(
            &block[header.cell_table_offset as usize..][..header.cell_table_length as usize],
            header.start_time_ns,
        )
        .unwrap();
        assert_eq!(cells.len(), 2);
        // 前两条消息同一 cell：2 x (26 + 32KiB - 30) = 65528 <= 64KiB；第三条独立 cell
        assert_eq!(cells[0].uncompressed_size, 65_528);
        assert_eq!(cells[0].message_count, 2);
        assert_eq!(cells[1].uncompressed_size, 32_764);
        assert_eq!(cells[1].message_count, 1);
    }
}
