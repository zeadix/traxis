//! xv-playback1：读取 v1 playback 包（上一代回放服务写出的格式）。
//! 格式（逆向自 v1 写出端 v0.1.0，FORMAT_VERSION=1）：
//! - 包目录：manifest.json + index.bin(MPIDX001) + tracks/track-NNN-pack-NNNNN.bin(MPAK001)
//! - 块（MBLK001）：79B 头 + zstd/none 负载 + 未压缩二级索引
//! - 消息帧前缀 26B：channel_id u16, sequence u32, log u64, publish u64, data_len u32
//!
//! 本读取器把 v1 结构适配为 xv-format 的公共读取模型（Block1/Header/消息解码复用
//! xv-format 的 Reader/varint 工具），供 v1->v2 升级转换与 v1 兼容回放使用。

pub mod block;
pub mod index;

pub use block::{
    decode_block_messages, decode_secondary1, zstd_decompress, Block1Header, Secondary1Entry,
    BLOCK1_HEADER_LENGTH, BLOCK1_MAGIC, COMPRESSION1_NONE, COMPRESSION1_ZSTD,
};
pub use index::{
    Block1Record, Channel1Record, Package1Index, Schema1Record, Track1Record, UNASSIGNED_TRACK1,
};

pub const CRATE_VERSION: &str = env!("CARGO_PKG_VERSION");
