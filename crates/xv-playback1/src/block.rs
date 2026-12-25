//! v1 块（MBLK001）读取器：79 字节头 + 压缩负载 + 未压缩二级索引。
//! 消息帧前缀 26B 与 v2 相同，直接复用 xv-format 的解码。

use std::io::Read;
use xv_format::bytes::Reader;
use xv_format::crc::crc32;
use xv_format::error::{FormatError, Result};
use xv_format::MessageRecord;

pub const BLOCK1_MAGIC: [u8; 7] = *b"MBLK001";
pub const BLOCK1_HEADER_LENGTH: u16 = 79;
/// v1 压缩码：0=none 1=zstd。
pub const COMPRESSION1_NONE: u8 = 0;
pub const COMPRESSION1_ZSTD: u8 = 1;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Block1Header {
    pub format_version: u16,
    pub track_id: u32,
    pub flags: u8,
    pub compression: u8,
    pub start_time_ns: u64,
    pub end_time_ns: u64,
    pub message_count: u32,
    pub uncompressed_size: u64,
    pub compressed_size: u64,
    /// 相对块起点（= 79 + compressed_size）。
    pub secondary_index_offset: u64,
    pub secondary_index_length: u64,
    /// 未压缩负载的 CRC32。
    pub payload_crc32: u32,
}

impl Block1Header {
    pub fn decode(bytes: &[u8]) -> Result<Self> {
        if bytes.len() < BLOCK1_HEADER_LENGTH as usize {
            return Err(FormatError::UnexpectedEof);
        }
        let mut r = Reader::new(bytes);
        if r.bytes(7)? != BLOCK1_MAGIC {
            return Err(FormatError::InvalidMagic);
        }
        let format_version = r.u16()?;
        if format_version != 1 {
            return Err(FormatError::UnsupportedVersion(format_version));
        }
        let header_length = r.u16()?;
        if header_length != BLOCK1_HEADER_LENGTH {
            return Err(FormatError::BadHeaderLength {
                expected: BLOCK1_HEADER_LENGTH,
                found: header_length,
            });
        }
        let track_id = r.u32()?;
        let flags = r.u8()?;
        let compression = r.u8()?;
        if compression > COMPRESSION1_ZSTD {
            return Err(FormatError::InvalidCompressionCode(compression));
        }
        let _reserved = r.u16()?;
        let start_time_ns = r.u64()?;
        let end_time_ns = r.u64()?;
        let message_count = r.u32()?;
        let uncompressed_size = r.u64()?;
        let compressed_size = r.u64()?;
        let secondary_index_offset = r.u64()?;
        let secondary_index_length = r.u64()?;
        let payload_crc32 = r.u32()?;
        let header_crc32 = r.u32()?;
        // v1：头 CRC 覆盖前 75 字节（除 header_crc32 自身外的全部）
        if header_crc32 != crc32(&bytes[..75]) {
            return Err(FormatError::HeaderCrcMismatch {
                expected: header_crc32,
                found: crc32(&bytes[..75]),
            });
        }
        Ok(Self {
            format_version,
            track_id,
            flags,
            compression,
            start_time_ns,
            end_time_ns,
            message_count,
            uncompressed_size,
            compressed_size,
            secondary_index_offset,
            secondary_index_length,
            payload_crc32,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Secondary1Entry {
    pub channel_id: u16,
    pub log_time_ns: u64,
    /// **未压缩**负载内偏移（指向消息前缀起点）。
    pub payload_offset: u64,
    /// data 字节数（不含 26B 前缀）。
    pub message_length: u64,
    pub flags: u64,
}

/// 解码 v1 二级索引（uvarint 增量序列；log_time 相对块 start）。
pub fn decode_secondary1(bytes: &[u8], block_start_time: u64) -> Result<Vec<Secondary1Entry>> {
    let mut r = Reader::new(bytes);
    let mut out = Vec::new();
    let mut prev_payload_offset: Option<u64> = None;
    while r.remaining() > 0 {
        let channel_id = r.uvarint()? as u16;
        let time_delta = r.uvarint()?;
        let offset_field = r.uvarint()?;
        let message_length = r.uvarint()?;
        let flags = r.uvarint()?;
        let payload_offset = match prev_payload_offset {
            Some(p) => p.checked_add(offset_field).ok_or_else(|| {
                FormatError::InconsistentBlock("v1 payload_offset overflow".into())
            })?,
            None => offset_field,
        };
        out.push(Secondary1Entry {
            channel_id,
            log_time_ns: block_start_time
                .checked_add(time_delta)
                .ok_or_else(|| FormatError::InconsistentBlock("v1 log_time overflow".into()))?,
            payload_offset,
            message_length,
            flags,
        });
        prev_payload_offset = Some(payload_offset);
    }
    Ok(out)
}

/// zstd 解压（ruzstd 纯 Rust 实现，wasm 可用）。
pub fn zstd_decompress(data: &[u8]) -> Result<Vec<u8>> {
    use ruzstd::decoding::StreamingDecoder;
    let mut out = Vec::new();
    let mut decoder = StreamingDecoder::new(data)
        .map_err(|_| FormatError::InconsistentBlock("zstd frame error".into()))?;
    decoder
        .read_to_end(&mut out)
        .map_err(|_| FormatError::InconsistentBlock("zstd decode error".into()))?;
    Ok(out)
}

/// 解码整块：解压 + 负载 CRC 校验 + 消息序列。
pub fn decode_block_messages(block_bytes: &[u8]) -> Result<Vec<MessageRecord>> {
    let header = Block1Header::decode(block_bytes)?;
    let payload = block_bytes
        .get(BLOCK1_HEADER_LENGTH as usize..)
        .and_then(|s| s.get(..header.compressed_size as usize))
        .ok_or(FormatError::UnexpectedEof)?;
    let uncompressed: Vec<u8> = match header.compression {
        COMPRESSION1_NONE => payload.to_vec(),
        COMPRESSION1_ZSTD => zstd_decompress(payload)?,
        other => return Err(FormatError::InvalidCompressionCode(other)),
    };
    if uncompressed.len() as u64 != header.uncompressed_size {
        return Err(FormatError::LengthMismatch {
            expected: header.uncompressed_size,
            found: uncompressed.len() as u64,
        });
    }
    if crc32(&uncompressed) != header.payload_crc32 {
        return Err(FormatError::PayloadCrcMismatch {
            expected: header.payload_crc32,
            found: crc32(&uncompressed),
        });
    }
    xv_format::decode_messages(&uncompressed)
}
