//! XVP 增量录制器（规范 §7）。实时索引按实际写入顺序追加，完成时将同轨块
//! 排到连续区间，供离线读者直接使用 block_first / block_count。

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use xv_format::stream_index::{
    IndexDelta, STREAM_HEADER_LEN, STREAM_INDEX_MAGIC, STREAM_INDEX_VERSION,
};
use xv_format::{
    BlockBuilder, BlockHeader, BlockRecord, Compression, FormatError, MessageRecord, Result,
    TrackKind, MAX_CELL_UNCOMPRESSED, MESSAGE_PREFIX_LENGTH, PACK_MAGIC,
};

use crate::{RecordOptions, RecordingChannel, RecordingMessage};

const PACK_TARGET_BYTES: u64 = 128 * 1024 * 1024;
const BLOCK_TARGET_NS: u64 = 1_000_000_000;

struct Pack {
    file: File,
    path: String,
    path_id: u64,
    sequence: u64,
    len: u64,
}

#[derive(Default)]
struct Track {
    pending: Vec<MessageRecord>,
    pending_bytes: u64,
    end_ns: u64,
    pack: Option<Pack>,
    // Keep only encoded ADD_BLOCK records, never a second copy of the packs.
    block_deltas: Vec<u8>,
}

/// 写出一块的结果（供实时广播）。
#[derive(Clone, Debug)]
pub struct WrittenBlock {
    pub track_id: u32,
    pub pack_path: String,
    /// XVP/1 BLOCK 使用的全局文件编号，按 ADD_FILE 的出现顺序分配。
    pub pack_path_id: u64,
    pub pack_offset: u64,
    pub bytes: Vec<u8>,
    /// 本块对应的索引增量记录（已编码，可直接转发）
    pub index_delta: Vec<u8>,
}

pub struct XvpRecorder {
    dir: PathBuf,
    #[cfg(feature = "zstd-c")]
    compressor: Option<zstd::bulk::Compressor<'static>>,
    block_target: u64,
    chan_track: BTreeMap<u16, u32>,
    tracks: BTreeMap<u32, Track>,
    next_path_id: u64,
    live_index: File,
    metadata: Vec<u8>,
    time: Option<(u64, u64)>,
    failure: Option<io::Error>,
}

impl XvpRecorder {
    /// 创建新录制，不覆盖已有索引或 pack。
    pub fn start(dir: &Path, opts: RecordOptions) -> io::Result<Self> {
        #[cfg(feature = "zstd-c")]
        let compressor = (opts.zstd_level > 0)
            .then(|| zstd::bulk::Compressor::new(opts.zstd_level))
            .transpose()?;
        std::fs::create_dir_all(dir.join("tracks"))?;
        let mut live_index = File::create_new(dir.join("stream.index"))?;
        let mut metadata = STREAM_INDEX_MAGIC.to_vec();
        metadata.extend_from_slice(&STREAM_INDEX_VERSION.to_le_bytes());
        metadata.extend_from_slice(&STREAM_HEADER_LEN.to_le_bytes());
        live_index.write_all(&metadata)?;
        Ok(Self {
            dir: dir.to_path_buf(),
            #[cfg(feature = "zstd-c")]
            compressor,
            block_target: opts
                .chunk_target_bytes
                .clamp(1, MAX_CELL_UNCOMPRESSED as u64),
            chan_track: BTreeMap::new(),
            tracks: BTreeMap::new(),
            next_path_id: 0,
            live_index,
            metadata,
            time: None,
            failure: None,
        })
    }

    // Registration returns wire bytes, not a Result. On an I/O error stop
    // publishing deltas and report the failure on the next record or finish.
    fn register(&mut self, deltas: impl IntoIterator<Item = IndexDelta>) -> Vec<u8> {
        if self.failure.is_some() {
            return Vec::new();
        }
        let start = self.metadata.len();
        for delta in deltas {
            delta.encode(&mut self.metadata);
        }
        if let Err(e) = self.live_index.write_all(&self.metadata[start..]) {
            self.failure = Some(e);
            return Vec::new();
        }
        if start == STREAM_HEADER_LEN as usize {
            self.metadata.clone()
        } else {
            self.metadata[start..].to_vec()
        }
    }

    pub fn add_schema(&mut self, id: u16, name: &str, encoding: &str, data: &[u8]) -> Vec<u8> {
        self.register([IndexDelta::Schema {
            schema_id: id,
            name: name.to_string(),
            encoding: encoding.to_string(),
            data: data.to_vec(),
        }])
    }

    pub fn add_channel(&mut self, ch: RecordingChannel) -> Vec<u8> {
        self.chan_track.insert(ch.id, ch.track_id);
        // Declare the track even if the channel never produces a message.
        let track = if let std::collections::btree_map::Entry::Vacant(slot) =
            self.tracks.entry(ch.track_id)
        {
            slot.insert(Track::default());
            Some(IndexDelta::Track {
                track_id: ch.track_id,
                kind: TrackKind::State,
            })
        } else {
            None
        };
        let channel = IndexDelta::Channel {
            channel_id: ch.id,
            topic: ch.topic,
            message_encoding: ch.message_encoding,
            schema_id: ch.schema_id,
            track_id: ch.track_id,
        };
        self.register(track.into_iter().chain([channel]))
    }

    fn check_write(&self) -> Result<()> {
        if let Some(reason) = &self.failure {
            return Err(io::Error::new(reason.kind(), reason.to_string()).into());
        }
        Ok(())
    }

    /// 同轨跨通道聚合。允许块内乱序，已发布的时间范围不能倒退。
    pub fn record_message(&mut self, msg: RecordingMessage) -> Result<Option<WrittenBlock>> {
        self.check_write()?;
        let track_id = *self.chan_track.get(&msg.channel_id).ok_or_else(|| {
            FormatError::InconsistentIndex(format!("通道 {} 未注册", msg.channel_id))
        })?;
        if msg.data.len() > u32::MAX as usize {
            return Err(FormatError::MessageTooLarge(msg.data.len()));
        }
        let track = self.tracks.get_mut(&track_id).expect("registered track");
        if msg.log_time_ns < track.end_ns {
            return Err(FormatError::InconsistentBlock(format!(
                "轨道 {track_id} 的消息早于已写入块的结束时间"
            )));
        }
        let elapsed = track
            .pending
            .first()
            .is_some_and(|m| m.log_time_ns.abs_diff(msg.log_time_ns) >= BLOCK_TARGET_NS);
        track.pending_bytes += MESSAGE_PREFIX_LENGTH as u64 + msg.data.len() as u64;
        track.pending.push(MessageRecord {
            channel_id: msg.channel_id,
            sequence: msg.sequence,
            log_time_ns: msg.log_time_ns,
            publish_time_ns: msg.publish_time_ns,
            data: msg.data,
        });
        if track.pending_bytes < self.block_target && !elapsed {
            return Ok(None);
        }
        self.flush_block(track_id).map(Some).inspect_err(|e| {
            // An incomplete pack write cannot be retried at the old offset.
            self.failure = Some(match e {
                FormatError::Io(err) => io::Error::new(err.kind(), err.to_string()),
                _ => io::Error::other(e.to_string()),
            });
        })
    }

    fn flush_block(&mut self, track_id: u32) -> Result<WrittenBlock> {
        let track = self.tracks.get_mut(&track_id).expect("registered track");
        track.pending.sort_by_key(|m| m.log_time_ns);
        let mut builder = BlockBuilder::new(track_id);
        for msg in track.pending.drain(..) {
            builder.push(msg)?;
        }
        track.pending_bytes = 0;
        #[cfg(feature = "zstd-c")]
        let block = if let Some(c) = self.compressor.as_mut() {
            let mut error = None;
            let bytes = builder.finish(Compression::Zstd, |data| match c.compress(data) {
                Ok(frame) => Some(frame),
                Err(e) => {
                    error = Some(e);
                    None
                }
            })?;
            if let Some(e) = error {
                return Err(e.into());
            }
            bytes
        } else {
            builder.finish(Compression::None, |_| None)?
        };
        #[cfg(not(feature = "zstd-c"))]
        let block = builder.finish(Compression::None, |_| None)?;
        let h = BlockHeader::decode(&block)?;

        let mut index_delta = Vec::new();
        let block_length = block.len() as u64;
        if track
            .pack
            .as_ref()
            .is_none_or(|p| p.len + block_length > PACK_TARGET_BYTES)
        {
            let sequence = if let Some(prev) = track.pack.take() {
                prev.file.sync_all()?;
                prev.sequence + 1
            } else {
                0
            };
            let path = format!("tracks/track-{track_id:03}-pack-{sequence:05}.bin");
            let mut file = File::create_new(self.dir.join(&path))?;
            file.write_all(&PACK_MAGIC)?;
            IndexDelta::File { path: path.clone() }.encode(&mut index_delta);
            self.metadata.extend_from_slice(&index_delta);
            track.pack = Some(Pack {
                file,
                path,
                sequence,
                path_id: self.next_path_id,
                len: PACK_MAGIC.len() as u64,
            });
            self.next_path_id += 1;
        }
        let pack = track.pack.as_mut().expect("open pack");
        let pack_offset = pack.len;
        pack.file.write_all(&block)?;
        pack.file.flush()?;
        pack.len += block_length;
        let first = index_delta.len();
        IndexDelta::Block(BlockRecord {
            track_id,
            pack_path_id: pack.path_id,
            pack_offset,
            block_length,
            start_time_ns: h.start_time_ns,
            end_time_ns: h.end_time_ns,
            message_count: h.message_count.into(),
            uncompressed_size: h.uncompressed_size,
            stored_size: h.stored_size,
            compression: h.compression,
            flags: h.flags.into(),
            crc32: h.payload_crc32,
        })
        .encode(&mut index_delta);
        track.block_deltas.extend_from_slice(&index_delta[first..]);
        track.end_ns = h.end_time_ns;
        let (start, end) = self.time.get_or_insert((h.start_time_ns, h.end_time_ns));
        *start = (*start).min(h.start_time_ns);
        *end = (*end).max(h.end_time_ns);
        IndexDelta::Time {
            start_ns: *start,
            end_ns: *end,
        }
        .encode(&mut index_delta);
        self.live_index.write_all(&index_delta)?;

        Ok(WrittenBlock {
            track_id,
            pack_path: pack.path.clone(),
            pack_path_id: pack.path_id,
            pack_offset,
            bytes: block,
            index_delta,
        })
    }

    /// 未完成时保留追加日志。所有 pack 同步成功后才发布按轨分组的最终索引。
    pub fn finish(mut self) -> Result<PathBuf> {
        if let Some(err) = self.failure.take() {
            return Err(err.into());
        }
        for id in self.tracks.keys().copied().collect::<Vec<_>>() {
            if !self.tracks[&id].pending.is_empty() {
                self.flush_block(id)?;
            }
            if let Some(pack) = &self.tracks[&id].pack {
                pack.file.sync_all()?;
            }
        }
        self.live_index.sync_all()?;
        drop(self.live_index);

        let path = self.dir.join("stream.index");
        let partial = self.dir.join("stream.index.partial");
        let mut out = File::create_new(&partial)?;
        out.write_all(&self.metadata)?;
        for track in self.tracks.into_values() {
            out.write_all(&track.block_deltas)?;
        }
        if let Some((start_ns, end_ns)) = self.time {
            let mut tail = Vec::new();
            IndexDelta::Time { start_ns, end_ns }.encode(&mut tail);
            out.write_all(&tail)?;
        }
        out.sync_all()?;
        drop(out);
        std::fs::rename(partial, &path)?;
        Ok(path)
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

    fn message(channel_id: u16, tick: u32) -> RecordingMessage {
        let log_time_ns = 1_700_000_000_000_000_000 + tick as u64;
        RecordingMessage {
            channel_id,
            sequence: u32::MAX - tick,
            log_time_ns,
            publish_time_ns: log_time_ns - 17,
            data: vec![channel_id as u8, tick as u8, 0, 255],
        }
    }

    fn test_dir(case: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("xv_rec_{case}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn interleaved_tracks_roundtrip_live_and_finalized() {
        let dir = test_dir("interleaved");
        let mut rec = XvpRecorder::start(
            &dir,
            RecordOptions {
                chunk_target_bytes: 1,
                ..Default::default()
            },
        )
        .unwrap();
        let mut live = rec.add_schema(1, "test/Msg", "json", b"{}");
        live.extend(rec.add_channel(chan(7, 42)));
        live.extend(rec.add_channel(chan(8, 3)));
        let mut expected = BTreeMap::new();
        for (tick, path_id) in [0, 1, 0, 1, 2, 1].into_iter().enumerate() {
            if tick == 4 {
                // Force roll without allocating a target-size test file.
                rec.tracks.get_mut(&42).unwrap().pack.as_mut().unwrap().len = PACK_TARGET_BYTES;
            }
            let m = message(if tick % 2 == 0 { 7 } else { 8 }, tick as u32);
            let written = rec.record_message(m.clone()).unwrap().unwrap();
            assert_eq!(written.pack_path_id, path_id);
            assert_eq!(
                written.index_delta[0] == xv_format::stream_index::OP_ADD_FILE,
                matches!(tick, 0 | 1 | 4)
            );
            live.extend(written.index_delta);
            let bytes = std::fs::read(dir.join(&written.pack_path)).unwrap();
            xv_format::validate_pack(&bytes).unwrap();
            assert_eq!(&bytes[written.pack_offset as usize..], written.bytes);
            expected.insert(m.log_time_ns, m);
        }
        assert_eq!(std::fs::read(dir.join("stream.index")).unwrap(), live);
        let live_index = replay(&live).unwrap();
        assert_eq!(live_index.skipped, 0);
        assert_eq!(live_index.index.blocks.len(), 6);
        assert_eq!(live_index.index.file_paths.len(), 3);

        let path = rec.finish().unwrap();
        let replayed = replay(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(replayed.skipped, 0);
        let index = replayed.index;
        assert_eq!(index.file_paths, live_index.index.file_paths);
        assert_eq!(index.tracks.len(), 2);
        for t in &index.tracks {
            let blocks = index.track_blocks(t);
            assert_eq!(blocks.len(), 3);
            assert!(blocks.iter().all(|b| b.track_id == t.track_id));
            assert!(blocks
                .windows(2)
                .all(|w| w[0].end_time_ns <= w[1].start_time_ns));
        }
        std::fs::write(dir.join("index.bin"), index.encode().unwrap()).unwrap();
        let mut player = xv_io::XvpPlayer::open_dir(&dir).unwrap();
        for (i, b) in index.blocks.iter().enumerate() {
            let bytes = player
                .read_pack_range(
                    &index.file_paths[b.pack_path_id as usize],
                    b.pack_offset,
                    b.block_length,
                )
                .unwrap();
            let h = BlockHeader::decode(&bytes).unwrap();
            assert_eq!(h.track_id, b.track_id);
            assert_eq!(h.payload_crc32, b.crc32);
            assert_eq!(u64::from(h.flags), b.flags);
            assert!(h.secondary_index_length > 0);
            assert_eq!(h.compression == Compression::Zstd, cfg!(feature = "zstd-c"));
            let decoded = player.block_messages(i).unwrap();
            assert_eq!(decoded.len(), 1);
            let m = &decoded[0];
            let src = expected.remove(&m.log_time_ns).unwrap();
            assert_eq!(m.channel_id, src.channel_id);
            assert_eq!(m.sequence, src.sequence);
            assert_eq!(m.publish_time_ns, src.publish_time_ns);
            assert_eq!(m.data, src.data);
        }
        assert!(expected.is_empty());
        drop(player);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn zero_level_retains_empty_messages_and_sorted_secondary_offsets() {
        let dir = test_dir("raw");
        let mut rec = XvpRecorder::start(
            &dir,
            RecordOptions {
                zstd_level: 0,
                chunk_target_bytes: (3 * MESSAGE_PREFIX_LENGTH) as u64,
            },
        )
        .unwrap();
        rec.add_channel(chan(7, 0));
        rec.add_channel(chan(8, 0));
        for t in [3, 1] {
            let mut m = message(7, t);
            m.data.clear();
            assert!(rec.record_message(m).unwrap().is_none());
        }
        let mut m = message(8, 2);
        m.data.clear();
        let b = rec.record_message(m).unwrap().unwrap();
        let h = BlockHeader::decode(&b.bytes).unwrap();
        assert_eq!(h.compression, Compression::None);
        let start = (h.cell_table_offset + h.cell_table_length) as usize;
        let cells = xv_format::decode_cell_table(
            &b.bytes[h.cell_table_offset as usize..start],
            h.start_time_ns,
        )
        .unwrap();
        let entries = xv_format::decode_secondary(
            &b.bytes[h.secondary_index_offset as usize..],
            h.start_time_ns,
        )
        .unwrap();
        assert_eq!(entries.len(), 3);
        for (i, e) in entries.iter().enumerate() {
            let mut pos =
                start + (cells[e.cell_id as usize].payload_offset + e.offset_in_cell) as usize;
            let m = xv_format::decode_message(&b.bytes, &mut pos).unwrap();
            assert_eq!(m.log_time_ns, e.log_time_ns);
            assert_eq!(m.channel_id, e.channel_id);
            assert_eq!(m.sequence, u32::MAX - (i as u32 + 1));
            assert!(m.data.is_empty());
        }
        assert!(rec.record_message(message(7, 1)).is_err());
        rec.finish().unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn interrupted_recording_replays_only_complete_blocks() {
        let dir = test_dir("interrupted");
        let mut rec = XvpRecorder::start(&dir, RecordOptions::default()).unwrap();
        rec.add_channel(chan(7, 0));
        let mut first = message(7, 1);
        first.data.resize(MAX_CELL_UNCOMPRESSED + 1, 23);
        assert!(rec.record_message(first).unwrap().is_some());
        assert!(rec.record_message(message(7, 2)).unwrap().is_none());
        drop(rec);
        let bytes = std::fs::read(dir.join("stream.index")).unwrap();
        let r = replay(&bytes).unwrap();
        assert_eq!(r.skipped, 0);
        assert_eq!(r.index.blocks.len(), 1);
        assert_eq!(r.index.end_time_ns, message(7, 1).log_time_ns);
        assert!(XvpRecorder::start(&dir, RecordOptions::default()).is_err());
        assert_eq!(std::fs::read(dir.join("stream.index")).unwrap(), bytes);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn finish_propagates_pending_pack_failure_without_truncating() {
        let dir = test_dir("occupied");
        let mut rec = XvpRecorder::start(&dir, RecordOptions::default()).unwrap();
        rec.add_channel(chan(7, 0));
        assert!(rec.record_message(message(7, 1)).unwrap().is_none());
        let path = dir.join("tracks/track-000-pack-00000.bin");
        std::fs::write(&path, b"existing").unwrap();
        assert!(rec.finish().is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"existing");
        let r = replay(&std::fs::read(dir.join("stream.index")).unwrap()).unwrap();
        assert!(r.index.blocks.is_empty());
        assert!(r.index.file_paths.is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failed_index_append_prevents_a_false_success_at_finish() {
        let dir = test_dir("write_failure");
        let mut rec = XvpRecorder::start(&dir, RecordOptions::default()).unwrap();
        rec.live_index = File::open(dir.join("stream.index")).unwrap();
        assert!(rec.add_channel(chan(7, 0)).is_empty());
        assert!(rec.record_message(message(7, 1)).is_err());
        assert!(rec.finish().is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failed_second_block_keeps_the_first_one_replayable() {
        let dir = test_dir("pack_failure");
        let mut rec = XvpRecorder::start(&dir, RecordOptions::default()).unwrap();
        rec.add_channel(chan(1, 3));
        assert!(rec.record_message(message(1, 0)).unwrap().is_none());
        let first = rec
            .record_message(message(1, 1_000_000_000))
            .unwrap()
            .unwrap();
        let pack = rec.tracks.get_mut(&3).unwrap().pack.as_mut().unwrap();
        pack.file = File::open(dir.join(&first.pack_path)).unwrap();
        let mut next = message(1, 1_000_000_001);
        next.data.resize(MAX_CELL_UNCOMPRESSED, 0);
        assert!(rec.record_message(next).is_err());
        assert!(rec.finish().is_err());
        let r = replay(&std::fs::read(dir.join("stream.index")).unwrap()).unwrap();
        assert_eq!(r.index.blocks.len(), 1);
        assert_eq!(r.index.blocks[0].message_count, 2);
        let bytes = std::fs::read(dir.join(first.pack_path)).unwrap();
        assert_eq!(&bytes[first.pack_offset as usize..], first.bytes);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn empty_recording_and_silent_channels_have_valid_indexes() {
        for silent in [false, true] {
            let dir = test_dir("silent");
            let mut rec = XvpRecorder::start(&dir, RecordOptions::default()).unwrap();
            if silent {
                rec.add_channel(chan(1, 17));
                rec.add_channel(chan(2, 17));
            }
            let path = rec.finish().unwrap();
            let r = replay(&std::fs::read(path).unwrap()).unwrap();
            r.index.validate().unwrap();
            assert_eq!(r.index.tracks.len(), usize::from(silent));
            assert!(r.index.blocks.is_empty());
            assert!(r.index.file_paths.is_empty());
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn failed_final_publish_preserves_the_live_log_and_existing_partial() {
        let dir = test_dir("interrupted_finish");
        let mut rec = XvpRecorder::start(&dir, RecordOptions::default()).unwrap();
        rec.add_channel(chan(1, 17));
        rec.record_message(message(1, 0)).unwrap();
        let partial = dir.join("stream.index.partial");
        std::fs::write(&partial, b"existing").unwrap();
        assert!(rec.finish().is_err());
        assert_eq!(std::fs::read(partial).unwrap(), b"existing");
        let r = replay(&std::fs::read(dir.join("stream.index")).unwrap()).unwrap();
        assert_eq!(r.index.blocks.len(), 1);
        r.index.validate().unwrap();
        std::fs::remove_dir_all(dir).unwrap();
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
        drop(rec);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
