//! XVP 播放器：包打开、按时间 seek、块读取、消息流迭代。
//!
//! 播放侧的统一入口：输入是 RandomAccessRead（目录包/bundle/HTTP 远程），
//! 输出是"某时刻的消息快照"与"时间推进迭代器"。
//! 这是后续 xv-wasm（Web）与 xv-desktop（桌面）共用的核心。

use crate::RandomAccessRead;
use std::collections::BTreeMap;
use xv_bundle::BundleReader;
use xv_format::types::*;
use xv_format::{BlockHeader, ChannelRecord, MessageRecord, PackageIndex};

/// 数据源抽象：目录包（多文件）或 bundle（zip 偏移）。
pub enum PackageSource {
    Dir {
        root: std::path::PathBuf,
        files: BTreeMap<String, std::sync::Arc<crate::MmapReader>>,
    },
    Bundle {
        reader: BundleReader<'static>,
    },
}

/// 打开的 XVP 包。
pub struct XvpPlayer {
    pub index: PackageIndex,
    source: PackageSource,
    /// 打开时已取回的消息（seek 快照用）。
    cache: BTreeMap<u64, Vec<MessageRecord>>, // block index -> messages
}

/// seek 结果：目标时刻之前最近的消息快照（每通道最新一条）+ GOP 帧。
pub struct SeekSnapshot {
    /// 每通道最新消息（backfill 语义）。
    pub latest: BTreeMap<u16, MessageRecord>,
    /// 命中的视频帧（track_id -> 帧索引）。
    pub video_frames: BTreeMap<u32, usize>,
}

impl XvpPlayer {
    /// 打开本地目录包。
    pub fn open_dir(root: &std::path::Path) -> xv_format::Result<Self> {
        let index_bytes = std::fs::read(root.join("index.bin"))?;
        let index = PackageIndex::decode(&index_bytes)?;
        Ok(Self {
            index,
            source: PackageSource::Dir {
                root: root.to_path_buf(),
                files: BTreeMap::new(),
            },
            cache: BTreeMap::new(),
        })
    }

    /// 打开单文件 bundle（全量载入内存；远程流式打开在 xv-io HTTP 路径）。
    pub fn open_bundle(bytes: &'static [u8]) -> xv_format::Result<Self> {
        let reader = BundleReader::parse(bytes)?;
        let index_bytes = reader.entry_data("index.bin")?.to_vec();
        let index = PackageIndex::decode(&index_bytes)?;
        Ok(Self {
            index,
            source: PackageSource::Bundle { reader },
            cache: BTreeMap::new(),
        })
    }

    /// 读取 pack 内区间。
    pub fn read_pack_range(
        &mut self,
        pack_path: &str,
        offset: u64,
        len: u64,
    ) -> xv_format::Result<Vec<u8>> {
        match &mut self.source {
            PackageSource::Dir { root, files } => {
                let reader = if let Some(r) = files.get(pack_path) {
                    r.clone()
                } else {
                    let r = std::sync::Arc::new(crate::MmapReader::open(&root.join(pack_path))?);
                    files.insert(pack_path.to_string(), r.clone());
                    r
                };
                // 独立借用避免与 files 冲突
                let reader = reader;
                let mut buf = vec![0u8; len as usize];
                let mut r = MmapReaderRef(reader);
                r.read_at(offset, &mut buf)?;
                Ok(buf)
            }
            PackageSource::Bundle { reader } => {
                Ok(reader.read_range(pack_path, offset, len)?.to_vec())
            }
        }
    }

    /// 读取并解码一个块（缓存）。
    pub fn block_messages(&mut self, block_index: usize) -> xv_format::Result<Vec<MessageRecord>> {
        if let Some(msgs) = self.cache.get(&(block_index as u64)) {
            return Ok(msgs.clone());
        }
        let block = self
            .index
            .blocks
            .get(block_index)
            .ok_or(xv_format::FormatError::UnexpectedEof)?
            .clone();
        let path = self
            .index
            .file_paths
            .get(block.pack_path_id as usize)
            .cloned()
            .ok_or(xv_format::FormatError::UnexpectedEof)?;
        let bytes = self.read_pack_range(&path, block.pack_offset, block.block_length)?;
        let header = BlockHeader::decode(&bytes)?;
        if header.cell_table_length == 0 && header.secondary_index_length == 0 {
            // 视频轨块（无 cell 表/二级索引）：消息不可经此路径读取
            return Err(xv_format::FormatError::InconsistentIndex(format!(
                "track {} 为视频块：帧数据请用 video_frame_bytes",
                header.track_id
            )));
        }
        let mut messages = Vec::with_capacity(header.message_count as usize);
        match header.compression {
            Compression::None => {
                // cell 结构：按 cell 表逐 cell 解码
                let cells = xv_format::decode_cell_table(
                    &bytes[header.cell_table_offset as usize..]
                        [..header.cell_table_length as usize],
                    header.start_time_ns,
                )?;
                let payload_start = (header.cell_table_offset + header.cell_table_length) as usize;
                for cell in &cells {
                    let cell_bytes = &bytes[payload_start + cell.payload_offset as usize
                        ..payload_start + cell.payload_offset as usize + cell.stored_size as usize];
                    messages.extend(xv_format::decode_messages(cell_bytes)?);
                }
            }
            Compression::Zstd | Compression::ZstdDict => {
                let cells = xv_format::decode_cell_table(
                    &bytes[header.cell_table_offset as usize..]
                        [..header.cell_table_length as usize],
                    header.start_time_ns,
                )?;
                let payload_start = (header.cell_table_offset + header.cell_table_length) as usize;
                for cell in &cells {
                    let cell_bytes = &bytes[payload_start + cell.payload_offset as usize
                        ..payload_start + cell.payload_offset as usize + cell.stored_size as usize];
                    let uncompressed = xv_playback1::zstd_decompress(cell_bytes)?;
                    messages.extend(xv_format::decode_messages(&uncompressed)?);
                }
            }
            _ => {
                return Err(xv_format::FormatError::InconsistentIndex(format!(
                    "块压缩方式 {:?} 暂不支持（meshopt/draco 在 M4）",
                    header.compression
                )))
            }
        }
        self.cache.insert(block_index as u64, messages.clone());
        Ok(messages)
    }

    /// seek：视频轨定位 GOP 关键帧，结构化轨取最近块做 backfill。
    pub fn seek(&mut self, time_ns: u64) -> xv_format::Result<SeekSnapshot> {
        let mut latest = BTreeMap::new();
        let mut video_frames = BTreeMap::new();

        for track in self.index.tracks.clone() {
            match track.kind {
                TrackKind::Video | TrackKind::Image => {
                    // GOP 表二分 -> 帧表内二分（帧 pts）
                    if track.gop_count == 0 {
                        continue;
                    }
                    let gop_idx = self.index.find_gop_index(&track, time_ns)?;
                    let gop_global = track.gop_first as usize + gop_idx;
                    let range = self.index.gop_frame_range(gop_global);
                    // 帧表内找 pts <= t 的最后一帧；t 早于视频首帧时钳制到首帧
                    //（播放语义：从头播放显示第一帧）
                    let mut hit: Option<usize> = None;
                    for (i, f) in self.index.frames[range.clone()].iter().enumerate() {
                        if f.pts_ns <= time_ns {
                            hit = Some(range.start + i);
                        } else {
                            break;
                        }
                    }
                    let h = hit.unwrap_or(range.start);
                    video_frames.insert(track.track_id, h);
                }
                _ => {
                    // 结构化轨：取包含 t 的块，块内每通道最新消息
                    let blocks = self.index.track_blocks(&track);
                    if blocks.is_empty() {
                        continue;
                    }
                    let idx = self.index.find_block_index(&track, time_ns)?;
                    let msgs = self
                        .block_messages(track.block_first as usize + idx)
                        .map_err(|e| {
                            xv_format::FormatError::InconsistentIndex(format!(
                                "seek@{}: track {} [{}] block {} 解码失败：{e}",
                                time_ns,
                                track.track_id,
                                track.kind.as_str(),
                                idx
                            ))
                        })?;
                    for m in msgs {
                        if m.log_time_ns > time_ns {
                            continue;
                        }
                        // 同通道取最新
                        latest
                            .entry(m.channel_id)
                            .and_modify(|cur: &mut MessageRecord| {
                                if m.log_time_ns >= cur.log_time_ns {
                                    *cur = m.clone();
                                }
                            })
                            .or_insert_with(|| m.clone());
                    }
                }
            }
        }
        Ok(SeekSnapshot {
            latest,
            video_frames,
        })
    }

    /// 读取视频轨一帧的 GOP 负载切片（feed 解码器）。
    pub fn video_frame_bytes(
        &mut self,
        track_id: u32,
        frame_index: usize,
    ) -> xv_format::Result<Vec<u8>> {
        let _track = self
            .index
            .tracks
            .iter()
            .find(|t| t.track_id == track_id)
            .ok_or(xv_format::FormatError::InconsistentIndex(format!(
                "track {track_id} 不存在"
            )))?;
        let frame = self
            .index
            .frames
            .get(frame_index)
            .ok_or(xv_format::FormatError::UnexpectedEof)?
            .clone();
        // 帧所属 GOP：按轨道 gop_first 遍历找帧区间包含 frame_index 的 GOP
        let gop_global = {
            let mut found = None;
            'outer: for t in &self.index.tracks {
                for gi in 0..t.gop_count as usize {
                    let g = t.gop_first as usize + gi;
                    let start = self.index.gop_frame_first(g) as usize;
                    let count = self
                        .index
                        .gops
                        .get(g)
                        .map(|g| g.frame_count as usize)
                        .unwrap_or(0);
                    if frame_index >= start && frame_index < start + count {
                        found = Some(g);
                        break 'outer;
                    }
                }
            }
            found.ok_or(xv_format::FormatError::InconsistentIndex(format!(
                "帧 {frame_index} 不属于任何 GOP"
            )))?
        };
        let gop = self
            .index
            .gops
            .get(gop_global)
            .ok_or(xv_format::FormatError::UnexpectedEof)?
            .clone();
        let path = self
            .index
            .file_paths
            .get(gop.pack_path_id as usize)
            .cloned()
            .ok_or(xv_format::FormatError::UnexpectedEof)?;
        let gop_payload = self.read_pack_range(&path, gop.pack_offset, gop.byte_length)?;
        let frame_bytes = gop_payload
            .get(frame.byte_offset as usize..(frame.byte_offset + frame.byte_length) as usize)
            .ok_or(xv_format::FormatError::UnexpectedEof)?;
        Ok(frame_bytes.to_vec())
    }

    /// 通道表。
    pub fn channels(&self) -> &[ChannelRecord] {
        &self.index.channels
    }
}

/// Arc<MmapReader> 的 RandomAccessRead 转发。
struct MmapReaderRef(std::sync::Arc<crate::MmapReader>);

impl RandomAccessRead for MmapReaderRef {
    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> xv_format::Result<()> {
        let bytes = self
            .0
            .as_bytes()
            .get(offset as usize..offset as usize + buf.len())
            .ok_or(xv_format::FormatError::UnexpectedEof)?;
        buf.copy_from_slice(bytes);
        Ok(())
    }
    fn len(&self) -> Option<u64> {
        Some(self.0.len())
    }
}
