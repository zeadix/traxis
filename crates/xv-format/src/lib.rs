//! xv-format：XVP v2 格式的编解码核心（index/pack/block/cell/GOP/帧表）。
//! 规范见 docs/format-spec.md；实现不含任何 IO 假设，压缩经闭包注入，
//! 外壳（目录包/bundle）经 PackResolver 适配（见 resolver.rs）。

pub mod block;
pub mod bytes;
pub mod crc;
pub mod error;
pub mod fixtures;
pub mod index;
pub mod pack;
pub mod resolver;
pub mod stream_index;
pub mod types;
pub mod varint;

pub use block::{
    decode_cell_table, decode_message, decode_messages, decode_secondary, encode_cell_table,
    encode_message, encode_secondary, parse_nals, BlockBuilder, BlockHeader, CellRecord,
    MessageRecord, SecondaryIndexEntry, VideoBlockBuilder,
};
pub use error::{FormatError, Result};
pub use index::{
    BlockRecord, ChannelRecord, DictRecord, FrameRecord, GopRecord, PackageIndex, SchemaRecord,
    TrackRecord,
};
pub use pack::{validate_pack, PackWriter};
pub use resolver::{MemoryResolver, PackResolver};
pub use types::{
    Compression, TrackKind, BLOCK_HEADER_LENGTH, BLOCK_MAGIC, FLAG_HAS_CELL_TABLE,
    FLAG_KEYFRAME_START, FLAG_SINGLE_MESSAGE, FORMAT_VERSION, FRAME_FLAG_KEYFRAME,
    INDEX_HEADER_LENGTH, INDEX_MAGIC, MAX_CELL_UNCOMPRESSED, MESSAGE_PREFIX_LENGTH, PACK_MAGIC,
    UNASSIGNED_TRACK,
};

pub const CRATE_VERSION: &str = env!("CARGO_PKG_VERSION");
