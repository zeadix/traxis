//! 格式常量与枚举（规范 §2）。

use crate::error::{FormatError, Result};

pub const FORMAT_VERSION: u16 = 2;
pub const INDEX_MAGIC: [u8; 8] = *b"XVIDX002";
pub const PACK_MAGIC: [u8; 8] = *b"XVPAK002";
pub const BLOCK_MAGIC: [u8; 8] = *b"XVBLK002";

pub const INDEX_HEADER_LENGTH: u16 = 80;
/// 块头总长：magic(8)+version(2)+header_length(2)+track_id(4)+flags(1)+compression(1)
/// +reserved(2)+start(8)+end(8)+message_count(4)+uncompressed(8)+stored(8)
/// +cell_table_offset(8)+cell_table_length(8)+secondary_offset(8)+secondary_length(8)
/// +payload_crc32(4)+header_crc32(4) = 96。
pub const BLOCK_HEADER_LENGTH: u16 = 96;
pub const PACK_HEADER_LENGTH: usize = 8;

/// 未入轨通道的 track_id 哨兵值。
pub const UNASSIGNED_TRACK: u32 = u32::MAX;

/// 消息帧前缀长度：channel_id(2) + sequence(4) + log_time(8) + publish_time(8) + data_len(4)。
pub const MESSAGE_PREFIX_LENGTH: usize = 26;

/// 块标志位（BlockHeader.flags 与 BlockRecord.flags）。
pub const FLAG_KEYFRAME_START: u64 = 0x01;
pub const FLAG_SINGLE_MESSAGE: u64 = 0x02;
pub const FLAG_HAS_CELL_TABLE: u64 = 0x04;

/// 帧标志位（FrameRecord.flags）。
pub const FRAME_FLAG_KEYFRAME: u8 = 0x01;

/// cell 未压缩上限（规范 §5.3）。
pub const MAX_CELL_UNCOMPRESSED: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Compression {
    None,
    Zstd,
    ZstdDict,
    Meshopt,
    Draco,
    /// 逐消息独立编码（WebP/JXL/all-intra 等）。
    PerMessage,
}

impl Compression {
    pub fn code(self) -> u8 {
        match self {
            Self::None => 0,
            Self::Zstd => 1,
            Self::ZstdDict => 2,
            Self::Meshopt => 3,
            Self::Draco => 4,
            Self::PerMessage => 5,
        }
    }

    pub fn from_code(code: u8) -> Result<Self> {
        Ok(match code {
            0 => Self::None,
            1 => Self::Zstd,
            2 => Self::ZstdDict,
            3 => Self::Meshopt,
            4 => Self::Draco,
            5 => Self::PerMessage,
            other => return Err(FormatError::InvalidCompressionCode(other)),
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrackKind {
    Video,
    Image,
    PointCloud,
    Midrate,
    State,
}

impl TrackKind {
    pub fn code(self) -> u8 {
        match self {
            Self::Video => 0,
            Self::Image => 1,
            Self::PointCloud => 2,
            Self::Midrate => 3,
            Self::State => 4,
        }
    }

    pub fn from_code(code: u8) -> Result<Self> {
        Ok(match code {
            0 => Self::Video,
            1 => Self::Image,
            2 => Self::PointCloud,
            3 => Self::Midrate,
            4 => Self::State,
            other => return Err(FormatError::InvalidTrackKind(other)),
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Video => "video",
            Self::Image => "image",
            Self::PointCloud => "pointcloud",
            Self::Midrate => "midrate",
            Self::State => "state",
        }
    }
}
