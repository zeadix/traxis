//! 轨道构建器：消息按预算切块，cell 压缩写入 pack，记录 BlockRecord 草稿。

use crate::packwriter::PackFileWriter;
use crate::CompressFn;
use std::collections::BTreeMap;
use xv_format::types::*;
use xv_format::{BlockBuilder, BlockHeader, MessageRecord};

/// 尚未映射到全局 file_paths 的块记录（pack 路径暂存字符串）。
#[derive(Clone, Debug)]
pub struct BlockDraft {
    pub pack_path: String,
    pub pack_offset: u64,
    pub block_length: u64,
    pub start_time_ns: u64,
    pub end_time_ns: u64,
    pub message_count: u64,
    pub uncompressed_size: u64,
    pub stored_size: u64,
    pub compression: Compression,
    pub flags: u64,
    pub crc32: u32,
}

pub struct TrackBuilder {
    track_id: u32,
    kind: TrackKind,
    target_ns: u64,
    target_bytes: u64,
    max_bytes: u64,
    current: Option<BlockBuilder>,
    current_start: u64,
    current_uncompressed: u64,
    pack: PackFileWriter,
    /// F3：块压缩闭包（zstd-c 关闭/wasm 时 None = 块 Compression::None）
    compress: CompressFn,
    compression: Compression,
    blocks: Vec<BlockDraft>,
    message_count: u64,
    first_time: u64,
    last_time: u64,
}

impl TrackBuilder {
    /// `declared_bitrate`：字节/秒，用于按 v1 语义缩放块尺寸目标。
    pub fn new(
        pack: PackFileWriter,
        track_id: u32,
        kind: TrackKind,
        block_target_ms: u32,
        declared_bitrate: u64,
        compress: CompressFn,
        _pack_target: u64,
    ) -> Self {
        let target_ns = block_target_ms as u64 * 1_000_000;
        // v1：target_bytes = clamp(bitrate * target_ms / 1000, 64KiB, 16MiB)
        let scaled = declared_bitrate.saturating_mul(block_target_ms as u64) / 1000;
        let target_bytes = scaled.clamp(64 * 1024, 16 * 1024 * 1024);
        let (compress, compression) = match compress {
            Some(f) => (Some(f), Compression::Zstd),
            None => (None, Compression::None),
        };
        Self {
            track_id,
            kind,
            target_ns,
            target_bytes,
            max_bytes: 16 * 1024 * 1024,
            current: None,
            current_start: 0,
            current_uncompressed: 0,
            pack,
            compress,
            compression,
            blocks: Vec::new(),
            message_count: 0,
            first_time: u64::MAX,
            last_time: 0,
        }
    }

    /// 追加一条消息（全局 log_time 序）。
    pub fn push(&mut self, msg: MessageRecord) -> xv_format::Result<()> {
        if let Some(b) = &self.current {
            let record_size = (MESSAGE_PREFIX_LENGTH + msg.data.len()) as u64;
            let time_hit = msg.log_time_ns.saturating_sub(self.current_start) >= self.target_ns;
            let size_hit = self.current_uncompressed >= self.target_bytes;
            let max_hit = self.current_uncompressed + record_size > self.max_bytes;
            if (time_hit || size_hit || max_hit) && b.message_count() > 0 {
                self.flush_block()?;
            }
        }
        if self.current.is_none() {
            self.current = Some(BlockBuilder::new(self.track_id));
            self.current_start = msg.log_time_ns;
            self.current_uncompressed = 0;
        }
        let record_size = (MESSAGE_PREFIX_LENGTH + msg.data.len()) as u64;
        self.current_uncompressed += record_size;
        self.current
            .as_mut()
            .unwrap()
            .push(xv_format::MessageRecord {
                channel_id: msg.channel_id,
                sequence: msg.sequence,
                log_time_ns: msg.log_time_ns,
                publish_time_ns: msg.publish_time_ns,
                data: msg.data,
            })?;
        self.message_count += 1;
        self.first_time = self.first_time.min(msg.log_time_ns);
        self.last_time = self.last_time.max(msg.log_time_ns);
        Ok(())
    }

    fn flush_block(&mut self) -> xv_format::Result<()> {
        let builder = match self.current.take() {
            Some(b) => b,
            None => return Ok(()),
        };
        let block = {
            let compression = self.compression;
            let compress = self.compress.as_ref();
            // 无条件压缩：cell 独立压缩是格式契约（规范 §5.3），
            // 不可压数据的 zstd 帧开销 ~0.1%，远优于触发整块原样回退
            builder.finish(compression, |data| compress.and_then(|f| f(data)))?
        };
        let header = BlockHeader::decode(&block)?;
        let (pack_path, pack_offset) = self
            .pack
            .append_block(&block)
            .map_err(xv_format::FormatError::Io)?;
        self.blocks.push(BlockDraft {
            pack_path,
            pack_offset,
            block_length: block.len() as u64,
            start_time_ns: header.start_time_ns,
            end_time_ns: header.end_time_ns,
            message_count: header.message_count as u64,
            uncompressed_size: header.uncompressed_size,
            stored_size: header.stored_size,
            compression: header.compression,
            flags: header.flags as u64,
            crc32: header.payload_crc32,
        });
        self.current_uncompressed = 0;
        Ok(())
    }

    /// 收尾：刷最后一块、关闭 pack。返回 (块草稿, pack 列表, 统计)。
    #[allow(clippy::type_complexity)]
    pub fn finish(
        mut self,
    ) -> xv_format::Result<(Vec<BlockDraft>, Vec<(String, u64)>, u64, u64, u64)> {
        self.flush_block()?;
        let packs = self.pack.finish().map_err(xv_format::FormatError::Io)?;
        Ok((
            self.blocks,
            packs,
            self.message_count,
            if self.first_time == u64::MAX {
                0
            } else {
                self.first_time
            },
            self.last_time,
        ))
    }

    pub fn kind(&self) -> TrackKind {
        self.kind
    }

    pub fn track_id(&self) -> u32 {
        self.track_id
    }
}

/// 文件路径去重表：pack/dict 路径 -> 稳定 id。
#[derive(Default)]
pub struct PathIds {
    ids: BTreeMap<String, u64>,
    next: u64,
}

impl PathIds {
    pub fn get_or_insert(&mut self, path: &str) -> u64 {
        if let Some(&id) = self.ids.get(path) {
            return id;
        }
        let id = self.next;
        self.next += 1;
        self.ids.insert(path.to_string(), id);
        id
    }

    pub fn paths(&self) -> Vec<String> {
        self.ids.keys().cloned().collect()
    }
}
