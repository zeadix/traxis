//! v1 index.bin（MPIDX001）读取器。
//! 格式逆向自 v1 写出端 v0.1.0（FORMAT_VERSION=1）：
//! 56 字节头 + schema/track/block 表 + pack 路径表；块表与 v2 一样使用轨内增量编码。

use xv_format::bytes::Reader;
use xv_format::error::{FormatError, Result};

pub const INDEX1_MAGIC: [u8; 8] = *b"MPIDX001";
pub const INDEX1_HEADER_LENGTH: u16 = 56;
/// 未入轨通道的哨兵值（v1 同 v2）。
pub const UNASSIGNED_TRACK1: u32 = u32::MAX;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Schema1Record {
    pub schema_id: u16,
    pub name: String,
    pub encoding: String,
    pub data: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Channel1Record {
    pub channel_id: u16,
    pub topic: String,
    pub schema_id: u16,
    pub message_encoding: String,
    pub track_id: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Track1Record {
    pub track_id: u32,
    /// v1 轨道类型字符串："media"|"pointcloud"|"midrate"|"state"。
    pub kind: String,
    pub channel_ids: Vec<u16>,
    pub block_first: u32,
    pub block_count: u32,
    pub block_target_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Block1Record {
    pub track_id: u32,
    pub pack_path_id: u64,
    /// pack 内绝对偏移（增量已还原）。
    pub pack_offset: u64,
    pub block_length: u64,
    pub start_time_ns: u64,
    pub end_time_ns: u64,
    pub message_count: u64,
    pub uncompressed_size: u64,
    pub compressed_size: u64,
    /// v1 压缩码：0=none 1=zstd。
    pub compression: u8,
    pub flags: u64,
    pub crc32: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Package1Index {
    pub format_version: u16,
    pub source_file_size: u64,
    pub start_time_ns: u64,
    pub end_time_ns: u64,
    pub schemas: Vec<Schema1Record>,
    pub channels: Vec<Channel1Record>,
    pub tracks: Vec<Track1Record>,
    pub blocks: Vec<Block1Record>,
    pub pack_paths: Vec<String>,
}

impl Package1Index {
    pub fn decode(bytes: &[u8]) -> Result<Self> {
        let mut r = Reader::new(bytes);
        if r.bytes(8)? != INDEX1_MAGIC {
            return Err(FormatError::InvalidMagic);
        }
        let format_version = r.u16()?;
        if format_version != 1 {
            return Err(FormatError::UnsupportedVersion(format_version));
        }
        let header_length = r.u16()?;
        if header_length != INDEX1_HEADER_LENGTH {
            return Err(FormatError::BadHeaderLength {
                expected: INDEX1_HEADER_LENGTH,
                found: header_length,
            });
        }
        let mut idx = Self {
            format_version,
            source_file_size: r.u64()?,
            start_time_ns: r.u64()?,
            end_time_ns: r.u64()?,
            tracks: Vec::with_capacity((r.u32()? as usize).min(4096)),
            blocks: Vec::with_capacity((r.u32()? as usize).min(4096)),
            channels: Vec::with_capacity((r.u32()? as usize).min(4096)),
            schemas: Vec::with_capacity((r.u32()? as usize).min(4096)),
            pack_paths: Vec::new(),
        };
        // 注意：v1 的 index_length 实际是 u32（与文档不符的逆向结论）
        let index_length = r.u32()? as u64;
        if index_length != bytes.len() as u64 {
            return Err(FormatError::LengthMismatch {
                expected: index_length,
                found: bytes.len() as u64,
            });
        }

        // ---- schema 表 ----
        let n = r.u32()? as usize;
        for _ in 0..n {
            idx.schemas.push(Schema1Record {
                schema_id: r.u16()?,
                name: r.str()?,
                encoding: r.str()?,
                data: r.len_prefixed_bytes()?.to_vec(),
            });
        }
        // ---- channel 表 ----
        let n = r.u32()? as usize;
        for _ in 0..n {
            idx.channels.push(Channel1Record {
                channel_id: r.u16()?,
                topic: r.str()?,
                schema_id: r.u16()?,
                message_encoding: r.str()?,
                track_id: r.u32()?,
            });
        }
        // ---- track 表 ----
        let n = r.u32()? as usize;
        for _ in 0..n {
            let track_id = r.u32()?;
            let kind = r.str()?;
            let channel_n = r.uvarint()? as usize;
            if channel_n > (1 << 20) {
                return Err(FormatError::InconsistentIndex(
                    "v1 channel count too large".into(),
                ));
            }
            let mut channel_ids = Vec::with_capacity(channel_n.min(4096));
            for _ in 0..channel_n {
                channel_ids.push(r.u16()?);
            }
            idx.tracks.push(Track1Record {
                track_id,
                kind,
                channel_ids,
                block_first: r.u32()?,
                block_count: r.u32()?,
                block_target_ms: r.u32()?,
            });
        }
        // ---- block 表（轨内增量；pack 滚动时偏移为绝对值）----
        let n = r.u32()? as usize;
        let mut prev: Option<Block1Record> = None;
        for _ in 0..n {
            let track_id = r.u32()?;
            let pack_path_id = r.uvarint()?;
            let offset_field = r.uvarint()?;
            let block_length = r.uvarint()?;
            let start_field = r.uvarint()?;
            let duration = r.uvarint()?;

            let (pack_offset, prev_end) = match &prev {
                Some(p) if p.track_id == track_id => {
                    let pack_offset = if p.pack_path_id == pack_path_id {
                        p.pack_offset.checked_add(offset_field).ok_or_else(|| {
                            FormatError::InconsistentIndex("v1 pack_offset overflow".into())
                        })?
                    } else {
                        offset_field
                    };
                    (pack_offset, p.end_time_ns)
                }
                _ => (offset_field, 0),
            };
            let start_time_ns = prev_end
                .checked_add(start_field)
                .ok_or_else(|| FormatError::InconsistentIndex("v1 start_time overflow".into()))?;
            let end_time_ns = start_time_ns
                .checked_add(duration)
                .ok_or_else(|| FormatError::InconsistentIndex("v1 end_time overflow".into()))?;

            let block = Block1Record {
                track_id,
                pack_path_id,
                pack_offset,
                block_length,
                start_time_ns,
                end_time_ns,
                message_count: r.uvarint()?,
                uncompressed_size: r.uvarint()?,
                compressed_size: r.uvarint()?,
                compression: r.u8()?,
                flags: r.uvarint()?,
                crc32: r.u32()?,
            };
            prev = Some(block.clone());
            idx.blocks.push(block);
        }
        // ---- pack 路径表 ----
        let n = r.uvarint()? as usize;
        if n > (1 << 20) {
            return Err(FormatError::InconsistentIndex(
                "v1 pack path count too large".into(),
            ));
        }
        for _ in 0..n {
            idx.pack_paths.push(r.str()?);
        }
        Ok(idx)
    }

    /// 轨道块切片。
    pub fn track_blocks(&self, track: &Track1Record) -> &[Block1Record] {
        let s = track.block_first as usize;
        let e = s + track.block_count as usize;
        &self.blocks[s.min(self.blocks.len())..e.min(self.blocks.len())]
    }
}
