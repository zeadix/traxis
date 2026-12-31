//! 轨道构建器：消息按预算切块，cell 压缩写入 pack，记录 BlockRecord 草稿。

use crate::packwriter::PackFileWriter;
use crate::CompressFn;
use std::collections::BTreeMap;
use xv_format::types::*;
use xv_format::{BlockBuilder, BlockHeader, MessageRecord};

/// Tune large point clouds and cells with many short repeated runs. A
/// bounded probe checks strides of 1–4 (e.g. packed grayscale, RGB, RGBA).
#[cfg(feature = "zstd-c")]
fn use_tuned_profile(kind: TrackKind, data: &[u8]) -> bool {
    if data.len() <= MAX_CELL_UNCOMPRESSED {
        return false;
    }
    if kind == TrackKind::PointCloud {
        return true;
    }
    const SAMPLES: usize = 64;
    let step = data.len() / (SAMPLES + 1);
    let mut hits = 0;
    for i in 1..=SAMPLES {
        let span = &data[i * step..][..16];
        if (1..=4).any(|stride| span[..12] == span[stride..stride + 12]) {
            hits += 1;
            if hits >= SAMPLES / 4 {
                return true;
            }
        }
    }
    false
}

#[cfg(feature = "zstd-c")]
mod codecs {
    use super::*;
    use std::sync::{Arc, Mutex};
    use zstd::bulk::Compressor;
    use zstd::zstd_safe::{CParameter, Strategy};

    // The encoder is dictionary-free. Each compress() starts a new frame.
    // Match tables can therefore be reused by different tracks of one kind.
    struct Encoder {
        ordinary: Compressor<'static>,
        tuned: Option<Compressor<'static>>,
    }

    impl Encoder {
        fn new(kind: TrackKind, level: i32) -> std::io::Result<Self> {
            let ordinary = Compressor::new(level)?;
            let tuned = if level == crate::BALANCED_MIDRATE_LEVEL
                && matches!(kind, TrackKind::PointCloud | TrackKind::Midrate)
            {
                let mut c = Compressor::new(level)?;
                // Limit table growth with frame size. Four-byte matches cover
                // aligned float fields and repeated pixels. Short chains avoid
                // chasing distant point candidates, trees handle long image runs.
                c.set_parameter(CParameter::HashLog(17))?;
                c.set_parameter(CParameter::ChainLog(16))?;
                c.set_parameter(CParameter::MinMatch(4))?;
                if kind == TrackKind::PointCloud {
                    c.set_parameter(CParameter::Strategy(Strategy::ZSTD_lazy2))?;
                    c.set_parameter(CParameter::SearchLog(2))?;
                } else {
                    c.set_parameter(CParameter::Strategy(Strategy::ZSTD_btlazy2))?;
                    c.set_parameter(CParameter::SearchLog(3))?;
                }
                Some(c)
            } else {
                None
            };
            Ok(Self { ordinary, tuned })
        }

        fn encode(&mut self, kind: TrackKind, data: &[u8]) -> std::io::Result<Vec<u8>> {
            let compressor = match &mut self.tuned {
                Some(c) if use_tuned_profile(kind, data) => c,
                _ => &mut self.ordinary,
            };
            compressor.compress(data)
        }
    }

    // Per conversion, not process-wide. The high-water mark for a kind is
    // bounded by the number of active workers plus the input thread.
    type Idle = Arc<Mutex<Vec<Encoder>>>;

    #[derive(Default)]
    pub(crate) struct Encoders {
        idle: BTreeMap<(u8, i32), Idle>,
    }

    impl Encoders {
        pub(crate) fn for_track(
            &mut self,
            kind: TrackKind,
            opts: &crate::ConvertOptions,
        ) -> std::io::Result<CompressFn> {
            let level = match kind {
                TrackKind::State => opts.zstd_level_state,
                _ => opts.zstd_level_midrate,
            };
            let pool = match self.idle.entry((kind.code(), level)) {
                std::collections::btree_map::Entry::Vacant(entry) => {
                    let first = Encoder::new(kind, level)?;
                    entry.insert(Arc::new(Mutex::new(vec![first])))
                }
                std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
            };
            let idle = Arc::clone(pool);
            Ok(Some(Box::new(move |data| {
                // Never hold the lock during compression or wait for a busy worker.
                let available = idle.lock().ok()?.pop();
                let mut encoder = match available {
                    Some(encoder) => encoder,
                    None => Encoder::new(kind, level).ok()?,
                };
                let frame = encoder.encode(kind, data).ok()?;
                idle.lock().ok()?.push(encoder);
                Some(frame)
            })))
        }

        #[cfg(test)]
        pub(super) fn count(&self, kind: TrackKind, level: i32) -> usize {
            self.idle[&(kind.code(), level)].lock().unwrap().len()
        }
    }
}

#[cfg(feature = "zstd-c")]
pub(super) use codecs::Encoders;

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
    #[cfg(not(target_arch = "wasm32"))]
    stream: Option<parallel::Stream>,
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
            #[cfg(not(target_arch = "wasm32"))]
            stream: None,
            compression,
            blocks: Vec::new(),
            message_count: 0,
            first_time: u64::MAX,
            last_time: 0,
        }
    }

    /// Only the native lossless encoder guarantees every cell is compressed.
    /// Public callers with an optional compressor retain block-wide fallback.
    #[cfg(not(target_arch = "wasm32"))]
    pub(super) fn incremental(mut self, pool: &parallel::Pool) -> Self {
        if self.compress.is_some() {
            self.stream = Some(pool.stream());
        }
        self
    }

    /// 追加一条消息（全局 log_time 序）。
    pub fn push(&mut self, msg: MessageRecord<impl AsRef<[u8]>>) -> xv_format::Result<()> {
        self.push_with_frame(msg, None, None)
    }

    pub(super) fn push_with_frame(
        &mut self,
        msg: MessageRecord<impl AsRef<[u8]>>,
        _frame: Option<&[u8]>,
        _frame_crc: Option<u32>,
    ) -> xv_format::Result<()> {
        let record_size = (MESSAGE_PREFIX_LENGTH + msg.data.as_ref().len()) as u64;
        #[cfg(not(target_arch = "wasm32"))]
        self.drain()?;
        if let Some(b) = &self.current {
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
        self.current_uncompressed += record_size;
        let log_time_ns = msg.log_time_ns;
        let block = self.current.as_mut().unwrap();
        #[cfg(all(feature = "zstd-c", not(target_arch = "wasm32")))]
        if let (Some(frame), Some(compress)) = (_frame, &self.compress) {
            block.push_framed_cell_with_crc(msg, frame, _frame_crc, compress)?;
        } else {
            block.push(msg)?;
        }
        #[cfg(not(all(feature = "zstd-c", not(target_arch = "wasm32"))))]
        block.push(msg)?;
        self.message_count += 1;
        self.first_time = self.first_time.min(log_time_ns);
        self.last_time = self.last_time.max(log_time_ns);
        // Large raw frames occupy a complete cell on their own. Compress
        // promptly rather than pinning up to 16 MiB of raw data per track.
        #[cfg(not(target_arch = "wasm32"))]
        if _frame.is_none() && record_size >= MAX_CELL_UNCOMPRESSED as u64 {
            if let Some(stream) = &mut self.stream {
                stream.submit(&mut self.current, &mut self.compress)?;
            }
        }
        Ok(())
    }

    fn flush_block(&mut self) -> xv_format::Result<()> {
        let builder = match self.current.take() {
            Some(b) => b,
            None => return Ok(()),
        };
        let block = builder.finish(self.compression, |data| {
            self.compress.as_ref().and_then(|f| f(data))
        })?;
        self.append(block)
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn drain(&mut self) -> xv_format::Result<()> {
        if let Some(stream) = &mut self.stream {
            stream.receive(&mut self.current, &mut self.compress)?;
        }
        Ok(())
    }

    fn append(&mut self, block: Vec<u8>) -> xv_format::Result<()> {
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
        #[cfg(not(target_arch = "wasm32"))]
        self.drain()?;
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

/// Workers can accept cells from any channel. No input queue: if all are busy,
/// encode inline instead of accumulating camera frames. Only the owner writes
/// pack bytes and there is at most one job in flight per track.
#[cfg(not(target_arch = "wasm32"))]
pub(super) mod parallel {
    use super::*;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc, Arc,
    };
    use std::thread;
    static IN_USE: AtomicUsize = AtomicUsize::new(0);
    struct Permit;
    impl Drop for Permit {
        fn drop(&mut self) {
            IN_USE.fetch_sub(1, Ordering::Release);
        }
    }
    type Work = (BlockBuilder, crate::EncodeCell);
    type Reply = xv_format::Result<Work>;
    struct Job {
        work: Work,
        reply: mpsc::Sender<Reply>,
    }
    impl Job {
        fn run(self) -> Reply {
            let (mut block, encode) = self.work;
            block.compress_closed_cells(&encode)?;
            Ok((block, encode))
        }
    }
    struct Worker {
        requests: Option<mpsc::SyncSender<Job>>,
        join: Option<thread::JoinHandle<()>>,
        _permit: Permit,
    }

    pub(crate) struct Pool(Arc<Vec<Worker>>);
    // Count the input thread too and leave one logical CPU for foreground
    // playback where possible. Respect CPU affinity and container quotas.
    fn worker_budget(cpus: usize) -> usize {
        cpus.saturating_sub(2).min(4)
    }

    #[test]
    fn compression_reserves_foreground_capacity() {
        assert_eq!([1, 2, 3, 4, 6, 32].map(worker_budget), [0, 0, 1, 2, 4, 4]);
    }

    impl Pool {
        pub(crate) fn new(tracks: usize) -> xv_format::Result<Self> {
            let budget = thread::available_parallelism().map_or(0, |v| worker_budget(v.get()));
            let mut workers = Vec::new();
            for _ in 0..tracks.min(budget) {
                if IN_USE
                    .try_update(Ordering::Acquire, Ordering::Relaxed, |n| {
                        (n < budget).then_some(n + 1)
                    })
                    .is_err()
                {
                    break;
                }
                let permit = Permit;
                let (requests, input) = mpsc::sync_channel::<Job>(0);
                let join = thread::Builder::new()
                    .name("xvp-compress".into())
                    .spawn(move || {
                        for job in input {
                            let reply = job.reply.clone();
                            let _ = reply.send(job.run());
                        }
                    })?;
                workers.push(Worker {
                    requests: Some(requests),
                    join: Some(join),
                    _permit: permit,
                });
            }
            Ok(Self(Arc::new(workers)))
        }
        #[cfg(feature = "zstd-c")]
        pub(crate) fn worker_count(&self) -> usize {
            self.0.len()
        }
        pub(super) fn stream(&self) -> Stream {
            Stream {
                workers: self.0.clone(),
                pending: None,
            }
        }
    }

    pub(super) struct Stream {
        workers: Arc<Vec<Worker>>,
        pending: Option<mpsc::Receiver<Reply>>,
    }
    impl Stream {
        pub(super) fn submit(
            &mut self,
            current: &mut Option<BlockBuilder>,
            compress: &mut CompressFn,
        ) -> xv_format::Result<()> {
            if self.workers.is_empty() {
                return current
                    .as_mut()
                    .unwrap()
                    .compress_closed_cells(compress.as_ref().unwrap());
            }
            let (reply, response) = mpsc::channel();
            let mut job = Job {
                work: (current.take().unwrap(), compress.take().unwrap()),
                reply,
            };
            for worker in self.workers.iter() {
                match worker.requests.as_ref().unwrap().try_send(job) {
                    Ok(()) => {
                        self.pending = Some(response);
                        return Ok(());
                    }
                    Err(mpsc::TrySendError::Full(returned)) => job = returned,
                    Err(mpsc::TrySendError::Disconnected(_)) => {
                        return Err(xv_format::FormatError::InconsistentBlock(
                            "compressor stopped".into(),
                        ))
                    }
                }
            }
            let (block, encode) = job.run()?;
            *current = Some(block);
            *compress = Some(encode);
            Ok(())
        }
        pub(super) fn receive(
            &mut self,
            current: &mut Option<BlockBuilder>,
            compress: &mut CompressFn,
        ) -> xv_format::Result<()> {
            if let Some(response) = self.pending.take() {
                let (block, encode) = response.recv().map_err(|_| {
                    xv_format::FormatError::InconsistentBlock("compressor failed".into())
                })??;
                *current = Some(block);
                *compress = Some(encode);
            }
            Ok(())
        }
    }
    impl Drop for Worker {
        fn drop(&mut self) {
            drop(self.requests.take());
            if let Some(handle) = self.join.take() {
                let _ = handle.join();
            }
        }
    }
}

#[cfg(all(test, feature = "zstd-c"))]
mod compression_tests {
    use super::*;
    use crate::ConvertOptions;

    #[test]
    fn repeated_regions_use_independent_lossless_frames() {
        let raw = [111, 7, 241].repeat(131_072);
        let varied: Vec<_> = (0..raw.len()).map(|i| (i * 71) as u8).collect();
        assert!(use_tuned_profile(TrackKind::Midrate, &raw));
        assert!(!use_tuned_profile(TrackKind::Midrate, &varied));
        assert!(!use_tuned_profile(TrackKind::Midrate, &[]));
        assert!(!use_tuned_profile(
            TrackKind::Midrate,
            &raw[..MAX_CELL_UNCOMPRESSED]
        ));
        assert!(use_tuned_profile(
            TrackKind::Midrate,
            &raw[..MAX_CELL_UNCOMPRESSED + 1]
        ));

        assert!(use_tuned_profile(TrackKind::PointCloud, &varied));
        assert!(!use_tuned_profile(TrackKind::PointCloud, &raw[..128]));

        let opts = ConvertOptions::default();
        for kind in [TrackKind::Midrate, TrackKind::PointCloud] {
            let encode = Encoders::default().for_track(kind, &opts).unwrap().unwrap();
            for input in [&raw[..], &varied, &raw, &raw[..128]] {
                let frame = encode(input).unwrap();
                assert_eq!(xv_playback1::zstd_decompress(&frame).unwrap(), input);
                if !use_tuned_profile(kind, input) {
                    assert_eq!(
                        frame,
                        zstd::bulk::compress(input, opts.zstd_level_midrate).unwrap()
                    );
                }
            }
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn interleaved_frames_with_tails_match_serial_encoding() {
        use crate::PackStore;
        fn write(pool: Option<parallel::Pool>) -> crate::packwriter::PackFiles {
            let store = PackStore::new();
            let mut encoders = Encoders::default();
            let mut tracks: Vec<_> = (0..9)
                .map(|id| {
                    let kind = TrackKind::Midrate;
                    let track = TrackBuilder::new(
                        PackFileWriter::new_mem(store.clone(), id, 1 << 20),
                        id,
                        kind,
                        500,
                        4 << 20,
                        match &pool {
                            Some(_) => encoders
                                .for_track(kind, &ConvertOptions::default())
                                .unwrap(),
                            None => Encoders::default()
                                .for_track(kind, &ConvertOptions::default())
                                .unwrap(),
                        },
                        1 << 20,
                    );
                    match &pool {
                        Some(pool) => track.incremental(pool),
                        None => track,
                    }
                })
                .collect();
            for (i, size) in [7, 100_000, 300_000, 1, 2, 300_000, 0, 200_000]
                .into_iter()
                .enumerate()
            {
                for (id, track) in tracks.iter_mut().enumerate() {
                    track
                        .push(MessageRecord {
                            channel_id: id as u16,
                            sequence: i as u32 + 1,
                            log_time_ns: i as u64 * 100_000_000,
                            publish_time_ns: i as u64 + 1,
                            data: vec![(i + id) as u8; size],
                        })
                        .unwrap();
                }
            }
            for track in tracks {
                let (blocks, _, count, _, _) = track.finish().unwrap();
                assert_eq!((blocks.len(), count), (2, 8));
            }
            if let Some(pool) = pool {
                let count = encoders.count(TrackKind::Midrate, crate::BALANCED_MIDRATE_LEVEL);
                assert!((1..=1 + pool.worker_count()).contains(&count));
            }
            store.take_files()
        }
        let serial = write(None);
        for workers in [0, 2] {
            assert_eq!(write(Some(parallel::Pool::new(workers).unwrap())), serial);
        }
    }

    #[test]
    fn explicit_presets_remain_unchanged() {
        let mut encoders = Encoders::default();
        let raw = [58, 182, 111, 255].repeat(65_536);
        for level in [1, 14] {
            let opts = ConvertOptions {
                zstd_level_midrate: level,
                ..Default::default()
            };
            let expected = zstd::bulk::compress(&raw, level).unwrap();
            for kind in [TrackKind::Midrate, TrackKind::PointCloud] {
                let encode = encoders.for_track(kind, &opts).unwrap().unwrap();
                assert_eq!(encode(&raw).unwrap(), expected);
                assert_eq!(encoders.count(kind, level), 1);
            }
        }
    }
}
