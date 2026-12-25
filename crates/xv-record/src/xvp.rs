//! XVP 增量录制器（规范 §7）：边录边写块 + 追加式索引。
//!
//! 与 `McapRecorder` 并列的另一种输出格式。特点：
//! - **录制中断可读**：索引追加写，进程被杀后已写部分仍可重放打开
//! - **实时可广播**：每写一块返回该块字节 + 对应索引 delta（WebSocket 直接转发）
//! - **按通道 cell 聚合**：同通道消息聚到 64KiB 或时间边界再压缩（zstd），
//!   离线读回时同块内解压一次即可服务多消息

use std::collections::BTreeMap;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};

use xv_format::block::{encode_cell_table, BlockHeader, CellRecord};
use xv_format::stream_index::{IndexDelta, StreamIndexWriter};
use xv_format::types::Compression;
use xv_format::{FormatError, Result};

use crate::{RecordOptions, RecordingChannel, RecordingMessage};

/// 每个 pack 文件的目标字节数（滚动切分）。
const PACK_TARGET_BYTES: u64 = 64 * 1024 * 1024;
/// cell 目标未压缩字节（同通道聚合上限）。
const CELL_TARGET_BYTES: usize = 64 * 1024;

struct CellBuf {
    messages: Vec<(u64, Vec<u8>)>,
    bytes: usize,
    start_ns: u64,
    end_ns: u64,
}

/// 写出一块的结果（供实时广播）。
#[derive(Clone, Debug)]
pub struct WrittenBlock {
    pub track_id: u32,
    pub pack_path: String,
    pub pack_offset: u64,
    pub bytes: Vec<u8>,
    /// 本块对应的索引增量记录（已编码，可直接转发）
    pub index_delta: Vec<u8>,
}

pub struct XvpRecorder {
    dir: PathBuf,
    opts: RecordOptions,
    schemas: BTreeMap<u16, (String, String, Vec<u8>)>,
    channels: BTreeMap<u16, RecordingChannel>,
    /// track_id → pack 文件（当前包）
    packs: BTreeMap<u32, (String, File, u64)>,
    /// channel_id → 当前 cell 缓冲
    cells: BTreeMap<u16, CellBuf>,
    /// channel_id → track_id
    chan_track: BTreeMap<u16, u32>,
    index: StreamIndexWriter,
    start_ns: u64,
    end_ns: u64,
    block_seq: BTreeMap<u32, u64>,
}

impl XvpRecorder {
    /// 创建录制目录（`<dir>/tracks/` + `stream.index`）。
    pub fn start(dir: &Path, opts: RecordOptions) -> std::io::Result<Self> {
        std::fs::create_dir_all(dir.join("tracks"))?;
        Ok(Self {
            dir: dir.to_path_buf(),
            opts,
            schemas: BTreeMap::new(),
            channels: BTreeMap::new(),
            packs: BTreeMap::new(),
            cells: BTreeMap::new(),
            chan_track: BTreeMap::new(),
            index: StreamIndexWriter::new(),
            start_ns: u64::MAX,
            end_ns: 0,
            block_seq: BTreeMap::new(),
        })
    }

    pub fn add_schema(&mut self, id: u16, name: &str, encoding: &str, data: &[u8]) -> Vec<u8> {
        self.schemas
            .insert(id, (name.to_string(), encoding.to_string(), data.to_vec()));
        self.index.append(&IndexDelta::Schema {
            schema_id: id,
            name: name.to_string(),
            encoding: encoding.to_string(),
            data: data.to_vec(),
        })
    }

    pub fn add_channel(&mut self, ch: RecordingChannel) -> Vec<u8> {
        self.chan_track.insert(ch.id, ch.track_id);
        let delta = self.index.append(&IndexDelta::Channel {
            channel_id: ch.id,
            topic: ch.topic.clone(),
            message_encoding: ch.message_encoding.clone(),
            schema_id: ch.schema_id,
            track_id: ch.track_id,
        });
        self.channels.insert(ch.id, ch);
        delta
    }

    /// 写一条消息；若触发 cell 滚动则返回写出的块（否则空）。
    pub fn record_message(&mut self, msg: RecordingMessage) -> Result<Option<WrittenBlock>> {
        if !self.channels.contains_key(&msg.channel_id) {
            return Err(FormatError::InconsistentIndex(format!(
                "通道 {} 未注册",
                msg.channel_id
            )));
        }
        self.start_ns = self.start_ns.min(msg.log_time_ns);
        self.end_ns = self.end_ns.max(msg.log_time_ns);

        let need_flush = {
            let cell = self.cells.entry(msg.channel_id).or_insert_with(|| CellBuf {
                messages: Vec::new(),
                bytes: 0,
                start_ns: msg.log_time_ns,
                end_ns: msg.log_time_ns,
            });
            cell.end_ns = msg.log_time_ns;
            cell.bytes += msg.data.len();
            cell.messages.push((msg.log_time_ns, msg.data));
            cell.bytes >= CELL_TARGET_BYTES
        };
        if need_flush {
            return self.flush_cell(msg.channel_id).map(Some);
        }
        Ok(None)
    }

    /// 冲刷某个通道的 cell 为一个块。
    fn flush_cell(&mut self, channel_id: u16) -> Result<WrittenBlock> {
        let cell = self
            .cells
            .remove(&channel_id)
            .ok_or_else(|| FormatError::InconsistentIndex("cell 不存在".into()))?;
        if cell.messages.is_empty() {
            return Err(FormatError::InconsistentIndex("空 cell".into()));
        }
        let track_id = *self
            .chan_track
            .get(&channel_id)
            .ok_or_else(|| FormatError::InconsistentIndex("通道无轨道".into()))?;

        // 组装 cell 负载：消息序列（长度前缀 + 数据）
        let mut payload = Vec::with_capacity(cell.bytes + cell.messages.len() * 4);
        for (_t, data) in &cell.messages {
            payload.extend_from_slice(&(data.len() as u32).to_le_bytes());
            payload.extend_from_slice(data);
        }
        let compression_kind = compression_kind_of();
        let uncompressed = payload.len() as u64;
        // F3：zstd-c 关闭（wasm32）时块写原样（解码侧 ruzstd 不受影响）
        #[cfg(feature = "zstd-c")]
        let stored = zstd::bulk::compress(&payload, self.opts.zstd_level.max(1))
            .map_err(|e| FormatError::Io(std::io::Error::other(e.to_string())))?;
        #[cfg(not(feature = "zstd-c"))]
        let stored = payload.clone();
        let stored_size = stored.len() as u64;
        let crc = xv_format::crc::crc32(&payload);
        let msg_count = cell.messages.len() as u64;

        // 写 pack（按需滚动）
        let pack_seq = self.write_pack(track_id, &stored)?;

        // 块头 + cell 表 + 负载
        let cell_rec = CellRecord {
            channel_id,
            message_count: msg_count,
            start_time_ns: cell.start_ns,
            duration_ns: cell.end_ns.saturating_sub(cell.start_ns),
            uncompressed_size: uncompressed,
            stored_size,
            payload_offset: 0,
        };
        let cell_table = encode_cell_table(&[cell_rec], cell.start_ns);
        let header = BlockHeader {
            track_id,
            flags: 0,
            compression: compression_kind,
            start_time_ns: cell.start_ns,
            end_time_ns: cell.end_ns,
            message_count: msg_count as u32,
            uncompressed_size: uncompressed,
            stored_size,
            cell_table_offset: xv_format::BLOCK_HEADER_LENGTH as u64,
            cell_table_length: cell_table.len() as u64,
            secondary_index_offset: 0,
            secondary_index_length: 0,
            payload_crc32: crc,
        };
        let mut block = Vec::with_capacity(64 + cell_table.len() + stored.len());
        block.extend_from_slice(&header.encode());
        block.extend_from_slice(&cell_table);
        block.extend_from_slice(&stored);

        // 写块到 pack
        let path_id = self
            .packs
            .get(&track_id)
            .map(|(n, _, _)| n.clone())
            .unwrap_or_default();
        let block_offset = {
            let entry = self
                .packs
                .get_mut(&track_id)
                .ok_or_else(|| FormatError::InconsistentIndex("pack 不存在".into()))?;
            let off = entry.2;
            entry.1.write_all(&block).map_err(FormatError::Io)?;
            entry.1.flush().ok();
            entry.2 += block.len() as u64;
            off
        };

        // 追加索引
        let seq = self.block_seq.entry(track_id).or_insert(0);
        *seq += 1;
        let index_delta = self.index.append(&IndexDelta::File {
            path: path_id.clone(),
        });
        let mut combined = index_delta;
        combined.extend_from_slice(&self.index.append(&IndexDelta::Block(
            xv_format::index::BlockRecord {
                track_id,
                pack_path_id: pack_seq,
                pack_offset: block_offset,
                block_length: block.len() as u64,
                start_time_ns: cell.start_ns,
                end_time_ns: cell.end_ns,
                message_count: msg_count,
                uncompressed_size: uncompressed,
                stored_size,
                compression: compression_kind,
                flags: 0,
                crc32: crc,
            },
        )));

        Ok(WrittenBlock {
            track_id,
            pack_path: path_id,
            pack_offset: block_offset,
            bytes: block,
            index_delta: combined,
        })
    }

    /// 确保该轨道有可写 pack（超目标大小则滚动到新文件），返回文件序号。
    fn write_pack(&mut self, track_id: u32, data: &[u8]) -> Result<u64> {
        let need_new = match self.packs.get(&track_id) {
            Some((_, _, len)) => *len + data.len() as u64 > PACK_TARGET_BYTES,
            None => true,
        };
        if need_new {
            // 该轨道的下一个序号（按 track 独立计数）
            let seq = self
                .packs
                .get(&track_id)
                .map(|(n, _, _)| {
                    n.rsplit_once("pack-")
                        .and_then(|(_, s)| s.trim_end_matches(".bin").parse::<u64>().ok())
                        .unwrap_or(0)
                        + 1
                })
                .unwrap_or(0);
            let path = format!("tracks/track-{track_id:03}-pack-{seq:05}.bin");
            let f = File::create(self.dir.join(&path)).map_err(FormatError::Io)?;
            self.packs.insert(track_id, (path, f, 0));
        }
        Ok(self
            .packs
            .get(&track_id)
            .map(|(n, _, _)| {
                n.rsplit_once("pack-")
                    .and_then(|(_, s)| s.trim_end_matches(".bin").parse::<u64>().ok())
                    .unwrap_or(0)
            })
            .unwrap_or(0))
    }

    /// 结束录制：冲刷剩余 cell，写 stream.index。
    pub fn finish(mut self) -> Result<PathBuf> {
        let channel_ids: Vec<u16> = self.cells.keys().copied().collect();
        for cid in channel_ids {
            let _ = self.flush_cell(cid);
        }
        // 时间范围
        if self.start_ns != u64::MAX {
            self.index.append(&IndexDelta::Time {
                start_ns: self.start_ns,
                end_ns: self.end_ns,
            });
        }
        let path = self.dir.join("stream.index");
        let mut f = File::create(&path).map_err(FormatError::Io)?;
        f.write_all(self.index.as_bytes())
            .map_err(FormatError::Io)?;
        f.sync_all().map_err(FormatError::Io)?;
        Ok(path)
    }
}

/// F3：zstd-c 关闭（wasm32）时块写原样
fn compression_kind_of() -> Compression {
    match cfg!(feature = "zstd-c") {
        true => Compression::Zstd,
        false => Compression::None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use xv_format::stream_index::replay;

    fn chan(id: u16, track: u32) -> RecordingChannel {
        RecordingChannel {
            id,
            schema_id: 1,
            topic: format!("/t{id}"),
            message_encoding: "json".into(),
            track_id: track,
        }
    }

    #[test]
    fn record_and_replay_index() {
        let dir = std::env::temp_dir().join(format!("xv_xvp_rec_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut rec = XvpRecorder::start(&dir, RecordOptions::default()).unwrap();
        rec.add_schema(1, "test/Msg", "json", b"{}");
        rec.add_channel(chan(7, 0));

        // 写足够多的消息触发 cell 滚动
        let payload = vec![b'x'; 1024];
        let mut blocks = 0;
        for i in 0..100u64 {
            let r = rec
                .record_message(RecordingMessage {
                    channel_id: 7,
                    sequence: i as u32,
                    log_time_ns: 1_000_000_000 + i * 10_000_000,
                    publish_time_ns: 1_000_000_000 + i * 10_000_000,
                    data: payload.clone(),
                })
                .unwrap();
            if r.is_some() {
                blocks += 1;
            }
        }
        let index_path = rec.finish().unwrap();
        assert!(blocks > 0, "应至少写出一个块");

        // 重放索引
        let bytes = std::fs::read(&index_path).unwrap();
        let r = replay(&bytes).unwrap();
        assert_eq!(r.skipped, 0);
        assert_eq!(r.index.channels.len(), 1);
        assert_eq!(r.index.channels[0].topic, "/t7");
        assert_eq!(r.index.tracks.len(), 1);
        assert!(!r.index.blocks.is_empty());
        assert_eq!(r.index.tracks[0].block_count as usize, r.index.blocks.len());
        assert!(r.index.end_time_ns > r.index.start_time_ns);

        // 块字节可被 BlockHeader 解码
        for b in &r.index.blocks {
            let path = dir.join(&r.index.file_paths[b.pack_path_id as usize]);
            let all = std::fs::read(&path).unwrap();
            let blk = &all[b.pack_offset as usize..(b.pack_offset + b.block_length) as usize];
            let h = BlockHeader::decode(blk).unwrap();
            assert_eq!(h.track_id, 0);
            assert!(h.message_count > 0);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unregistered_channel_errors() {
        let dir = std::env::temp_dir().join(format!("xv_xvp_err_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut rec = XvpRecorder::start(&dir, RecordOptions::default()).unwrap();
        let e = rec.record_message(RecordingMessage {
            channel_id: 99,
            sequence: 0,
            log_time_ns: 0,
            publish_time_ns: 0,
            data: vec![1],
        });
        assert!(e.is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
