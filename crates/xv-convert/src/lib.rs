//! xvconvert 主流程：两遍流水线（Pass 1 统计 + 规划 -> Pass 2 流式编码 -> 原子发布）。
//!
//! - 内存有界：每轨一个当前块，最多另有四个并发编码块；
//! - 无转码路径（M1）：全部轨道 cell + zstd（可带字典）；
//! - 发布顺序：staging 目录 -> packs（.partial + fsync + rename）
//!   -> index.bin -> manifest.json -> .build-complete（manifest 最后写）；
//! - 双外壳：目录包为正主；bundle（zip-store）在独立暂存区流式封装（共享
//!   staging 数据流，避免双倍 IO）。

pub mod rosimport;
pub use rosimport::{NormalizeStats, RosSourceKind};
/// ffmpeg 在哪（视频转码用）：桌面壳把用户在面板里填的路径经这里设进去。
pub use xv_codec_video::encoder::{ffmpeg_program, set_ffmpeg_program};

mod packwriter;
mod publish;
pub use publish::{bundle_path_for, write_bundle};
#[cfg(all(target_os = "linux", feature = "zstd-c"))]
mod cooperate;
#[cfg(all(target_os = "linux", feature = "zstd-c"))]
pub use cooperate::CpuShare;
mod trackbuilder;
mod video_pages;
mod videotrack;

pub use packwriter::{PackFileWriter, PackStore};
use sha2::{Digest, Sha256};
use std::io::{Read, Seek};
pub use trackbuilder::{BlockDraft, PathIds, TrackBuilder};
pub use videotrack::{
    estimate_framerate, is_video_capable, parse_video_frame, video_source, VideoFrame, VideoResult,
    VideoSource, VideoTrackBuilder,
};
use xv_codec_video::Codec;

use std::collections::BTreeMap;
use std::io::Write;
use std::path::Path;
use xv_format::types::*;
use xv_format::{BlockRecord, ChannelRecord, GopRecord, PackageIndex, SchemaRecord, TrackRecord};
use xv_mcap::{McapMessage, McapMessageRef, McapSummary, MessageStream};
use xv_plan::{plan as plan_tracks, ChannelStats, PlanOptions};

/// Keep a single scheduling window across all phases of a foreground task.
/// Compiles to a no-op for platforms without the Linux scheduler counters.
pub fn cpu_checkpoint() -> impl FnMut() {
    #[cfg(all(target_os = "linux", feature = "zstd-c"))]
    let mut share = CpuShare::new();
    move || {
        #[cfg(all(target_os = "linux", feature = "zstd-c"))]
        CpuShare::checkpoint(&mut share);
    }
}

/// 输出外壳。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shell {
    Dir,
    Bundle,
    Both,
}

#[derive(Clone, Debug)]
pub struct ConvertOptions {
    pub shell: Shell,
    pub zstd_level_state: i32,
    pub zstd_level_midrate: i32,
    /// 每轨训练字典的最小消息数（小于则不建字典）。
    pub dict_min_samples: usize,
    pub pack_target: u64,
    pub force: bool,
    /// M2：媒体轨 ffmpeg 转码（RawImage -> HEVC）。
    pub video_enabled: bool,
    /// 视频编码器："hevc"（默认）或 "avc"（浏览器兼容基线）。
    pub video_codec: String,
    /// 视频转码参数。
    pub video_crf: u32,
    pub video_preset: String,
    /// GOP 时长（秒）。
    pub video_gop_seconds: f64,
    /// 输出最大宽度（像素）：超出时等比缩小；None 不缩放（N6）。
    pub video_max_width: Option<u32>,
    /// sensor_msgs/CompressedImage 怎么处理（N6）。
    pub jpeg_policy: JpegPolicy,
}

/// 压缩图片消息（sensor_msgs/CompressedImage）的策略（N6）。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum JpegPolicy {
    /// 原样保留，走 zstd 轨（默认）：本来就是 JPEG，再压一遍只会掉画质
    #[default]
    Keep,
    /// 解码后重新编码进视频轨（HEVC / AVC）：换来能 seek、能按 GOP 取的连续画面，代价是二次有损
    Transcode,
}

impl JpegPolicy {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "keep" => Some(Self::Keep),
            "transcode" => Some(Self::Transcode),
            _ => None,
        }
    }
}

/// 码率档位（N6）：一组编码参数的预设。显式给了 `--codec` / `--crf` / `--preset` / `--max-width` 的以显式值为准。
///
/// 数值在内部样例上实测定（4 路 832×640 相机、6.25 fps、40 秒共 1000 帧；无损参照做 PSNR / SSIM，
/// 对照全表见 release-plan 第 13 节）：
///
/// | 档位 | 编码 | CRF | preset | 最大宽度 | 4 路合计码率 | 占 standard | PSNR / SSIM | 用途 |
/// | --- | --- | --- | --- | --- | --- | --- | --- | --- |
/// | `archival` | HEVC | 18 | slow | 不限 | 20.1 Mbps | 162% | 49.6 dB / 0.996 | 归档：画面基本看不出损失，以后还能再压 |
/// | `standard` | HEVC | 24 | medium | 不限 | 12.4 Mbps | 100% | 43.3 dB / 0.988 | 默认：原分辨率，日常回放 |
/// | `bandwidth` | HEVC | 26 | medium | 640 | 4.5 Mbps | 36% | 41.3 dB / 0.981 | 远程回看、上行带宽有限 |
/// | `tiny` | HEVC | 28 | fast | 480 | 1.6 Mbps | 13% | 40.6 dB / 0.975 | 弱网 / 移动网络，只求看得清发生了什么 |
///
/// 缩小分辨率的档位（bandwidth / tiny）PSNR / SSIM 是在输出分辨率上、对着缩到同样尺寸的参照量的：
/// 量的是压缩损失，不含分辨率本身的损失。实测下来缩分辨率比抬 CRF 划算——CRF 26 缩到 640 宽
/// （22.4 MB，SSIM 0.981）比原分辨率 CRF 28（37.8 MB，SSIM 0.977）体积少四成、指标反而更好。
/// 源本身比上限窄时不缩放，只靠 CRF 压。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum VideoProfile {
    Archival,
    #[default]
    Standard,
    Bandwidth,
    Tiny,
}

impl VideoProfile {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "archival" => Some(Self::Archival),
            "standard" => Some(Self::Standard),
            "bandwidth" => Some(Self::Bandwidth),
            "tiny" => Some(Self::Tiny),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Archival => "archival",
            Self::Standard => "standard",
            Self::Bandwidth => "bandwidth",
            Self::Tiny => "tiny",
        }
    }

    /// 这一档的默认编码参数：(编码, CRF, preset, 最大宽度)。
    pub fn defaults(self) -> (&'static str, u32, &'static str, Option<u32>) {
        match self {
            Self::Archival => ("hevc", 18, "slow", None),
            Self::Standard => ("hevc", 24, "medium", None),
            Self::Bandwidth => ("hevc", 26, "medium", Some(640)),
            Self::Tiny => ("hevc", 28, "fast", Some(480)),
        }
    }
}

const BALANCED_MIDRATE_LEVEL: i32 = 10;

impl Default for ConvertOptions {
    fn default() -> Self {
        let (video_codec, video_crf, video_preset, video_max_width) =
            VideoProfile::Standard.defaults();
        Self {
            shell: Shell::Dir,
            zstd_level_state: 9,
            zstd_level_midrate: BALANCED_MIDRATE_LEVEL,
            dict_min_samples: 64,
            pack_target: 128 * 1024 * 1024,
            force: false,
            video_enabled: false,
            video_codec: video_codec.into(),
            video_crf,
            video_preset: video_preset.into(),
            video_gop_seconds: 2.0,
            video_max_width,
            jpeg_policy: JpegPolicy::Keep,
        }
    }
}

/// 转换统计（写入 manifest 与测试断言）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ConvertStats {
    pub message_count: u64,
    pub block_count: u64,
    pub pack_count: u64,
    pub track_count: u64,
    pub source_bytes: u64,
    pub input_message_count: u64,
    pub package_bytes: u64,
    pub start_ns: u64,
    pub end_ns: u64,
    /// 视频轨原始像素字节（转码前）。
    pub video_raw_bytes: u64,
    /// 视频轨码流字节（转码后）。
    pub video_es_bytes: u64,
}

/// F3：内存壳——bytes 进 / 虚拟目录（文件名 → 字节）出，零临时文件（wasm 用）。
#[derive(Debug, Clone)]
pub struct MemShell {
    /// (相对路径, 字节)：index.bin / manifest.json / tracks/*.bin
    pub files: Vec<(String, Vec<u8>)>,
}

/// F3：从内存 MCAP 字节转换，产出虚拟目录。不支持视频转码（wasm 无 ffmpeg）。
pub fn convert_mcap_bytes_to_shell(
    mcap: &[u8],
    opts: &ConvertOptions,
) -> xv_format::Result<(MemShell, ConvertStats)> {
    let store = PackStore::new();
    let stats = run_pipeline(
        ConvertSource::Bytes(mcap),
        std::path::Path::new("/mem"),
        opts,
        Some(&store),
        None,
    )?;
    let mut files = store.take_files();
    files.sort_by(|a, b| a.0.cmp(&b.0));
    Ok((MemShell { files }, stats))
}

pub fn convert_mcap_to_xvp(
    src: &Path,
    out_dir: &Path,
    opts: &ConvertOptions,
) -> xv_format::Result<ConvertStats> {
    publish::convert(src, out_dir, opts, |staging| {
        let normalized = if let Some(kind) = rosimport::detect(src) {
            let (tmp, stats) = rosimport::to_mcap(src, kind)
                .map_err(|e| xv_format::FormatError::Io(std::io::Error::other(e)))?;
            if !stats.schemas_without_definition.is_empty() {
                eprintln!(
                    "缺少消息定义：{}",
                    stats.schemas_without_definition.join("，")
                );
            }
            Some(tmp)
        } else {
            None
        };
        let input = normalized.as_deref().unwrap_or(src);
        let result = run_pipeline(ConvertSource::Path(input), staging, opts, None, Some(src));
        if let Some(tmp) = normalized {
            let _ = std::fs::remove_file(tmp);
        }
        result
    })
}

/// Read + Seek 合并（dyn 兼容）
trait ReadSeek: std::io::Read + Seek {}
impl<T: std::io::Read + Seek> ReadSeek for T {}

/// F3：转换输入（路径文件 / 内存字节）
pub enum ConvertSource<'a> {
    Path(&'a Path),
    Bytes(&'a [u8]),
}

impl ConvertSource<'_> {
    fn reader(&self) -> std::io::Result<Box<dyn ReadSeek + '_>> {
        Ok(match self {
            ConvertSource::Path(p) => Box::new(std::fs::File::open(p)?),
            ConvertSource::Bytes(b) => Box::new(std::io::Cursor::new(*b)),
        })
    }
    fn len(&self) -> u64 {
        match self {
            ConvertSource::Path(p) => std::fs::metadata(p).map(|m| m.len()).unwrap_or(0),
            ConvertSource::Bytes(b) => b.len() as u64,
        }
    }
}

/// Full content identity used by desktop and batch conversion caches.
pub fn source_sha256(path: &Path) -> std::io::Result<String> {
    digest_reader(std::fs::File::open(path)?)
}

/// Hash and validate a source without restarting the caller's CPU share window.
pub fn source_sha256_with_checkpoint(
    path: &Path,
    checkpoint: impl FnMut(),
) -> std::io::Result<String> {
    digest_reader_with_checkpoint(std::fs::File::open(path)?, checkpoint)
}

pub fn conversion_recipe(opts: &ConvertOptions) -> String {
    let mut config = opts.clone();
    config.force = false;
    format!(
        "{:x}",
        Sha256::digest(format!("{}:{config:?}", env!("CARGO_PKG_VERSION")))
    )
}

fn digest_reader(reader: impl Read) -> std::io::Result<String> {
    digest_reader_with_checkpoint(reader, || {})
}

fn digest_reader_with_checkpoint(
    mut reader: impl Read,
    mut checkpoint: impl FnMut(),
) -> std::io::Result<String> {
    let mut hash = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
        checkpoint();
    }
    Ok(format!("{:x}", hash.finalize()))
}

pub const MCAP_AUXILIARY: &str = "source-records.bin";

/// Optional companion holds only the original MCAP Attachment and Metadata records.
/// No attachment names are used as paths. Native conversion copies in bounded chunks.
fn copy_auxiliary(
    src: &ConvertSource<'_>,
    ranges: &[(u64, u64)],
    dir: &Path,
    mem: Option<&PackStore>,
) -> xv_format::Result<Option<String>> {
    if ranges.is_empty() {
        return Ok(None);
    }
    let mut reader = src.reader()?;
    let mut bytes = Vec::new();
    let mut file;
    let out: &mut dyn Write = if mem.is_some() {
        &mut bytes
    } else {
        file = std::fs::File::create(dir.join(MCAP_AUXILIARY))?;
        &mut file
    };
    let mut hash = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    for &(offset, len) in ranges {
        reader.seek(std::io::SeekFrom::Start(offset))?;
        let mut left = len;
        while left > 0 {
            let n = left.min(buf.len() as u64) as usize;
            reader.read_exact(&mut buf[..n])?;
            out.write_all(&buf[..n])?;
            hash.update(&buf[..n]);
            left -= n as u64;
        }
    }
    if let Some(store) = mem {
        store.push(MCAP_AUXILIARY.into(), bytes);
    }
    Ok(Some(format!("{:x}", hash.finalize())))
}

/// Probe all candidate frames during the statistics pass. If the source changes
/// shape or encoding, the whole channel remains a normal lossless message track.
#[derive(Default)]
struct Preflight {
    auxiliary: Vec<(u64, u64)>,
    video: BTreeMap<u16, Option<(u32, u32, &'static str)>>,
}
fn frame_signature(
    kind: VideoSource,
    encoding: &str,
    data: &[u8],
) -> Option<(u32, u32, &'static str)> {
    match parse_video_frame(kind, encoding, data).ok()? {
        VideoFrame::Raw(im) => {
            let fmt = im.ffmpeg_pix_fmt()?;
            xv_codec_video::encoder::packed_frame(fmt, im.width, im.height, im.step, &im.data)?;
            Some((im.width, im.height, fmt))
        }
        VideoFrame::Image(data) => Some((0, 0, xv_codec_video::sensor_image::image_codec(&data)?)),
    }
}

fn run_pipeline(
    src: ConvertSource,
    staging: &Path,
    opts: &ConvertOptions,
    mem_store: Option<&PackStore>,
    original: Option<&Path>,
) -> xv_format::Result<ConvertStats> {
    let identity = original.map(Path::metadata).transpose()?;
    // ================= Pass 1：统计 =================
    let mut checkpoint = cpu_checkpoint();
    let summary = xv_mcap::read_summary_from(src.reader()?, src.len())?;
    // Indexed browser windows are already bounded. Move the decoded messages
    // into pass 2 so a window is decompressed only once. Large memory imports
    // fall back to the same streaming pass used for files.
    let mut replay = mem_store.map(|_| Vec::new());
    let mut preflight = Preflight::default();
    let stats = collect_stats(
        src.reader()?,
        &summary,
        &mut replay,
        opts,
        &mut preflight,
        &mut checkpoint,
    )?;
    let input_count: u64 = stats.values().map(|s| s.message_count).sum();
    if let Some(st) = &summary.statistics {
        if input_count != st.message_count {
            return Err(xv_format::FormatError::InconsistentIndex(format!(
                "MCAP statistics declare {} messages, scanned {input_count}",
                st.message_count
            )));
        }
    }
    let auxiliary_digest = copy_auxiliary(&src, &preflight.auxiliary, staging, mem_store)?;

    // ================= 规划 =================
    let plan_opts = PlanOptions {
        video_enabled: opts.video_enabled,
        transcode_compressed_images: opts.video_enabled
            && opts.jpeg_policy == JpegPolicy::Transcode,
        ..Default::default()
    };
    let (mut tracks, channel_map) = plan_tracks(&stats, &plan_opts);
    for track in &mut tracks {
        if track.kind == TrackKind::Video
            && track
                .channel_ids
                .iter()
                .any(|id| !matches!(preflight.video.get(id), Some(Some(_))))
        {
            eprintln!("轨道 {} 图像不能统一转码，整轨保留原始消息", track.track_id);
            track.kind = TrackKind::Midrate;
        }
    }
    // 进了视频轨的通道不再逐条存消息，只能用视频面板看：推荐面板跟着改成 video。
    // 留着按首条消息算出来的「image」，查看器会照着推荐再给同一路相机建一个空白的图像面板。
    let mut stats = stats;
    for t in tracks.iter().filter(|t| t.kind == TrackKind::Video) {
        for channel_id in &t.channel_ids {
            if let Some(c) = stats.get_mut(channel_id) {
                c.recommended_panel = "video".into();
            }
        }
    }

    // ================= Pass 2：流式编码 =================
    let mut idx = PackageIndex {
        source_file_size: identity
            .as_ref()
            .map(|v| v.len())
            .unwrap_or_else(|| src.len()),
        ..Default::default()
    };
    for s in &summary.schemas {
        idx.schemas.push(SchemaRecord {
            schema_id: s.id,
            name: s.name.clone(),
            encoding: s.encoding.clone(),
            data: s.data.clone(),
        });
    }
    for c in &summary.channels {
        idx.channels.push(ChannelRecord {
            channel_id: c.id,
            topic: c.topic.clone(),
            schema_id: c.schema_id,
            message_encoding: c.message_encoding.clone(),
            track_id: channel_map.get(&c.id).copied().unwrap_or(UNASSIGNED_TRACK),
        });
    }

    // Workers borrow encoders only while processing a cell.
    #[cfg(not(target_arch = "wasm32"))]
    let workers = trackbuilder::parallel::Pool::new(if cfg!(feature = "zstd-c") {
        tracks
            .iter()
            .filter(|t| {
                t.kind != TrackKind::Video
                    && t.channel_ids.iter().any(|id| {
                        stats.get(id).is_some_and(|c| {
                            c.max_message_bytes
                                >= (MAX_CELL_UNCOMPRESSED - MESSAGE_PREFIX_LENGTH) as u64
                        })
                    })
            })
            .count()
    } else {
        0
    })?;
    #[cfg(feature = "zstd-c")]
    let mut encoders = trackbuilder::Encoders::default();
    let mut builders: BTreeMap<u32, TrackBuilder> = BTreeMap::new();
    for t in &tracks {
        #[cfg(feature = "zstd-c")]
        let compress = encoders.for_track(t.kind, opts)?;
        #[cfg(not(feature = "zstd-c"))]
        let compress = None;
        let bitrate = t
            .channel_ids
            .iter()
            .map(|cid| stats.get(cid).map(|s| s.bitrate()).unwrap_or(0))
            .sum::<u64>();
        let pack_writer = match mem_store {
            Some(store) => PackFileWriter::new_mem(store.clone(), t.track_id, opts.pack_target),
            None => PackFileWriter::new(staging, t.track_id, opts.pack_target),
        };
        let builder = TrackBuilder::new(
            pack_writer,
            t.track_id,
            t.kind,
            t.block_target_ms,
            bitrate,
            compress,
            opts.pack_target,
        );
        #[cfg(not(target_arch = "wasm32"))]
        let builder = builder.incremental(&workers);
        builders.insert(t.track_id, builder);
    }
    #[cfg(feature = "zstd-c")]
    drop(encoders);

    // 视频轨构建器（延迟到首帧消息创建：需要宽高/像素格式）
    // video_tracks: track_id -> VideoTrackBuilder
    let mut video_tracks: BTreeMap<u32, VideoTrackBuilder> = BTreeMap::new();

    // 在路由时顺带采样，避免发布前再次解压整份录制。
    let mut summaries = BTreeMap::new();
    let mut sample = summary_sampler(&summary, &stats);
    // 路由消息，汇总每轨的消息数和时间范围。
    let mut track_stats: BTreeMap<u32, (u64, u64, u64)> = BTreeMap::new();

    // For native MCAP, fold the full source hash into the encoding scan.
    // A normalized ROS import must still hash the original bag/database.
    let mut source_scan = None;
    let mut route = |msg: McapMessageRef<'_>,
                     frame: Option<&[u8]>,
                     frame_crc: Option<u32>|
     -> xv_format::Result<()> {
        checkpoint();
        sample(&msg, &mut summaries);
        let McapMessageRef {
            channel_id,
            sequence,
            log_time_ns,
            publish_time_ns,
            data,
        } = msg;
        if let Some(&track_id) = channel_map.get(&channel_id) {
            let kind = tracks
                .iter()
                .find(|t| t.track_id == track_id)
                .map(|t| t.kind);
            let is_video_track = kind == Some(TrackKind::Video) && opts.video_enabled;
            if is_video_track {
                // 视频路径：解出原始图像 / 图片 -> 编码器。
                // N6：除了 foxglove.RawImage，sensor_msgs/Image 也进视频轨；sensor_msgs/CompressedImage
                // 只在 --jpeg-policy transcode 时转码（默认原样走 zstd）
                let channel = summary.channels.iter().find(|c| c.id == channel_id);
                let schema = summary
                    .schemas
                    .iter()
                    .find(|s| channel.is_some_and(|c| c.schema_id == s.id));
                let source = match (channel, schema) {
                    (Some(c), Some(s)) => video_source(&s.name, &c.message_encoding)
                        .filter(|k| {
                            *k != VideoSource::CompressedImage
                                || opts.jpeg_policy == JpegPolicy::Transcode
                        })
                        .map(|k| (k, c.message_encoding.clone())),
                    _ => None,
                };
                let (kind, encoding) = source.ok_or_else(|| {
                    xv_format::FormatError::InconsistentIndex("invalid video source".into())
                })?;
                let frame = parse_video_frame(kind, &encoding, data)
                    .map_err(|err| xv_format::FormatError::InconsistentBlock(err.to_string()))?;
                if let std::collections::btree_map::Entry::Vacant(e) = video_tracks.entry(track_id)
                {
                    // 首帧：按统计估计帧率并创建编码器
                    let st = stats.get(&channel_id);
                    let fps = st
                        .map(|s| {
                            estimate_framerate(s.message_count, s.first_time_ns, s.last_time_ns)
                        })
                        .unwrap_or(10);
                    let gop_frames = (fps as f64 * opts.video_gop_seconds).round().max(1.0) as u32;
                    let codec = match opts.video_codec.as_str() {
                        "avc" | "h264" => Codec::Avc,
                        _ => Codec::Hevc,
                    };
                    let params = xv_codec_video::encoder::EncodeParams {
                        codec,
                        crf: opts.video_crf,
                        preset: opts.video_preset.clone(),
                        gop_frames,
                        pix_fmt: "yuv420p".into(),
                        max_width: opts.video_max_width,
                    };
                    match VideoTrackBuilder::new(track_id, &frame, fps, params) {
                        Ok(vb) => {
                            e.insert(vb);
                        }
                        Err(xv_codec_video::encoder::EncoderError::Spawn(msg)) => {
                            // ffmpeg 起不来是环境问题，换一条轨还是起不来：直接报错。以前是打一行
                            // 警告就回退 zstd，照样算转换成功——桌面版的批量面板看不到 stderr，
                            // 勾了「视频转码」的用户拿到的是一包没有视频的包和一个勾
                            return Err(xv_format::FormatError::Io(std::io::Error::new(
                                std::io::ErrorKind::NotFound,
                                msg,
                            )));
                        }
                        Err(e) => {
                            return Err(xv_format::FormatError::InconsistentBlock(e.to_string()))
                        }
                    }
                }
                let vb = video_tracks.get_mut(&track_id).unwrap();
                if !vb
                    .push(&frame, log_time_ns)
                    .map_err(|e| xv_format::FormatError::InconsistentBlock(e.to_string()))?
                {
                    return Err(xv_format::FormatError::InconsistentBlock(
                        "video changed during conversion".into(),
                    ));
                }
            } else {
                let b = builders.get_mut(&track_id).unwrap();
                b.push_with_frame(
                    xv_format::MessageRecord {
                        channel_id,
                        sequence,
                        log_time_ns,
                        publish_time_ns,
                        data,
                    },
                    frame,
                    frame_crc,
                )?;
                // Do not chain inline encoding with the next large input decode.
                if data.len() >= MAX_CELL_UNCOMPRESSED {
                    checkpoint();
                }
            }
            let e = track_stats.entry(track_id).or_insert((0, u64::MAX, 0));
            e.0 += 1;
            e.1 = e.1.min(log_time_ns);
            e.2 = e.2.max(log_time_ns);
        }
        Ok(())
    };
    if let Some(messages) = replay {
        for m in messages {
            route(
                McapMessageRef {
                    channel_id: m.channel_id,
                    sequence: m.sequence,
                    log_time_ns: m.log_time_ns,
                    publish_time_ns: m.publish_time_ns,
                    data: &m.data,
                },
                None,
                None,
            )?;
        }
    } else {
        // Borrow from the validated chunk through sampling and cell encoding,
        // without allocating another owned copy of each camera or point cloud.
        let input: Box<dyn ReadSeek + '_> = if matches!(&src, ConvertSource::Path(p) if Some(*p) == original)
        {
            Box::new(source_scan.insert(publish::HashedSource::new(src.reader()?)))
        } else {
            src.reader()?
        };
        let mut stream = MessageStream::open_from(input)?;
        loop {
            // A serial encoder finishes each large cell before the next
            // read. Workers need their own storage beyond this iteration.
            #[cfg(all(feature = "zstd-c", not(target_arch = "wasm32")))]
            if workers.worker_count() == 0 {
                let Some(record) =
                    stream.next_framed(MAX_CELL_UNCOMPRESSED - MESSAGE_PREFIX_LENGTH)?
                else {
                    break;
                };
                route(record.message, record.frame, record.frame_crc)?;
                continue;
            }
            let Some(m) = stream.next_ref()? else { break };
            route(m, None, None)?;
        }
    }

    // ================= 组装索引 =================
    let mut path_ids = PathIds::default();
    let mut all_packs: Vec<String> = Vec::new();
    let mut stats_out = ConvertStats {
        source_bytes: idx.source_file_size,
        input_message_count: input_count,
        ..Default::default()
    };
    let mut pages = (video_tracks.len() > 1).then(video_pages::VideoPages::default);
    for t in &tracks {
        // 视频轨：编码结果 -> 块/GOP/帧表
        if let Some(vb) = video_tracks.remove(&t.track_id) {
            // pack 以轨号命名：写死成 0 的话多路视频会互相覆盖，还会顶掉 track 000 自己的 pack
            let pack_writer = match mem_store {
                Some(store) => PackFileWriter::new_mem(store.clone(), t.track_id, opts.pack_target),
                None => PackFileWriter::new(staging, t.track_id, opts.pack_target),
            };
            let vr = vb.finish_indexed(pack_writer, pages.as_mut())?;
            if vr.blocks.is_empty() {
                continue;
            }
            let mut pack_names: Vec<String> =
                vr.blocks.iter().map(|b| b.pack_path.clone()).collect();
            pack_names.sort();
            pack_names.dedup();
            for p in &pack_names {
                all_packs.push(p.clone());
            }
            stats_out.pack_count += pack_names.len() as u64;
            let block_first = idx.blocks.len() as u32;
            let gop_first = idx.gops.len() as u32;
            let frame_first = idx.frames.len() as u64;
            for d in &vr.blocks {
                let pack_path_id = path_ids.get_or_insert(&d.pack_path);
                idx.blocks.push(BlockRecord {
                    track_id: t.track_id,
                    pack_path_id,
                    pack_offset: d.pack_offset,
                    block_length: d.block_length,
                    start_time_ns: d.start_time_ns,
                    end_time_ns: d.end_time_ns,
                    message_count: d.message_count,
                    uncompressed_size: d.uncompressed_size,
                    stored_size: d.stored_size,
                    compression: d.compression,
                    flags: d.flags,
                    crc32: d.crc32,
                });
            }
            // GOP 与块一一对应（一个 GOP 一个块），按顺序映射 pack 路径
            for (g, d) in vr.gops.iter().zip(vr.blocks.iter()) {
                let pack_path_id = path_ids.get_or_insert(&d.pack_path);
                idx.gops.push(GopRecord {
                    start_pts_ns: g.start_pts_ns,
                    frame_count: g.frame_count,
                    pack_path_id,
                    pack_offset: g.pack_offset,
                    byte_length: g.byte_length,
                });
            }
            for f in &vr.frames {
                idx.frames.push(f.clone());
            }
            let bitrate = if vr.es_bytes > 0 && vr.last_time_ns > vr.first_time_ns {
                vr.es_bytes * 1_000_000_000 / (vr.last_time_ns - vr.first_time_ns)
            } else {
                0
            };
            let mut track_rec = TrackRecord::new(t.track_id, TrackKind::Video);
            track_rec.channel_ids = t.channel_ids.clone();
            track_rec.block_first = block_first;
            track_rec.block_count = vr.blocks.len() as u32;
            track_rec.gop_first = gop_first;
            track_rec.gop_count = vr.gops.len() as u32;
            track_rec.frame_first = frame_first;
            track_rec.frame_count = vr.frame_count;
            track_rec.block_target_ms = t.block_target_ms;
            track_rec.declared_bitrate = bitrate;
            track_rec.codec = vr.codec.into();
            track_rec.codec_config = vr.codec_config.clone();
            track_rec.extradata = vr.extradata.clone();
            track_rec.gop_ns = vr.gop_ns;
            stats_out.message_count += vr.frame_count;
            stats_out.block_count += vr.blocks.len() as u64;
            stats_out.video_raw_bytes += vr.raw_bytes;
            stats_out.video_es_bytes += vr.es_bytes;
            stats_out.start_ns = if stats_out.start_ns == 0 {
                vr.first_time_ns
            } else {
                stats_out.start_ns.min(vr.first_time_ns)
            };
            stats_out.end_ns = stats_out.end_ns.max(vr.last_time_ns);
            idx.tracks.push(track_rec);
            continue;
        }
        // zstd 轨（含视频回退轨）
        let builder = builders.remove(&t.track_id);
        let Some(builder) = builder else { continue };
        let (block_drafts, packs, count, _first, _last) = builder.finish()?;
        if block_drafts.is_empty() {
            continue;
        }
        all_packs.extend(packs.iter().map(|(p, _)| p.clone()));
        stats_out.pack_count += packs.len() as u64;
        let block_first = idx.blocks.len() as u32;
        for d in &block_drafts {
            let pack_path_id = path_ids.get_or_insert(&d.pack_path);
            idx.blocks.push(BlockRecord {
                track_id: t.track_id,
                pack_path_id,
                pack_offset: d.pack_offset,
                block_length: d.block_length,
                start_time_ns: d.start_time_ns,
                end_time_ns: d.end_time_ns,
                message_count: d.message_count,
                uncompressed_size: d.uncompressed_size,
                stored_size: d.stored_size,
                compression: d.compression,
                flags: d.flags,
                crc32: d.crc32,
            });
        }
        let bitrate = t
            .channel_ids
            .iter()
            .map(|cid| stats.get(cid).map(|s| s.bitrate()).unwrap_or(0))
            .sum::<u64>();
        let mut track_rec = TrackRecord::new(t.track_id, t.kind);
        track_rec.channel_ids = t.channel_ids.clone();
        track_rec.block_first = block_first;
        track_rec.block_count = block_drafts.len() as u32;
        track_rec.block_target_ms = t.block_target_ms;
        track_rec.declared_bitrate = bitrate;
        track_rec.codec = "zstd".into();
        stats_out.message_count += count;
        stats_out.block_count += block_drafts.len() as u64;
        let (_, tfirst, tlast) = track_stats.get(&t.track_id).copied().unwrap_or((0, 0, 0));
        stats_out.start_ns = if stats_out.start_ns == 0 {
            tfirst
        } else {
            stats_out.start_ns.min(tfirst)
        };
        stats_out.end_ns = stats_out.end_ns.max(tlast);
        idx.tracks.push(track_rec);
    }
    if stats_out.message_count != input_count {
        return Err(xv_format::FormatError::InconsistentIndex(format!(
            "input {input_count} messages, stored {}",
            stats_out.message_count
        )));
    }
    stats_out.start_ns = stats.values().map(|s| s.first_time_ns).min().unwrap_or(0);
    idx.start_time_ns = stats_out.start_ns;
    idx.end_time_ns = stats_out.end_ns;
    idx.file_paths = path_ids.paths();

    // ================= 发布 =================
    let index_bytes = idx.encode()?;
    // Logical size excludes the self-referential manifest and shell metadata.
    stats_out.track_count = idx.tracks.len() as u64;
    stats_out.package_bytes = index_bytes.len() as u64;
    if let Some(store) = &mem_store {
        stats_out.package_bytes += store.total_bytes();
    } else {
        for path in &all_packs {
            stats_out.package_bytes += std::fs::metadata(staging.join(path))
                .map_err(xv_format::FormatError::Io)?
                .len();
        }
    }
    if mem_store.is_none() {
        stats_out.package_bytes += preflight.auxiliary.iter().map(|r| r.1).sum::<u64>();
    }
    let mut manifest = build_manifest(index_bytes.len(), &stats_out, opts, &stats, &summaries);
    if let Some(pages) = pages {
        manifest.video_pages = pages.finish();
    }
    let digest = if let Some(path) = original {
        let digest = match source_scan {
            Some(scan) => scan.finish(idx.source_file_size)?,
            None => source_sha256_with_checkpoint(path, &mut checkpoint)?,
        };
        let info = path.metadata()?;
        if !identity
            .as_ref()
            .is_some_and(|before| publish::same_source(before, &info))
        {
            return Err(xv_format::FormatError::InconsistentIndex(
                "recording changed during conversion".into(),
            ));
        }
        digest
    } else {
        digest_reader(src.reader()?)?
    };
    manifest.source.fast_hash = digest[..16].to_string();
    manifest.source.full_sha256 = Some(digest);
    manifest.source.auxiliary_sha256 = auxiliary_digest;
    manifest.source.channel_metadata = summary
        .channels
        .iter()
        .filter(|ch| !ch.metadata.is_empty())
        .map(|ch| (ch.id, ch.metadata.clone()))
        .collect();
    let manifest_bytes = serde_json_to_string(&manifest);
    if let Some(store) = mem_store {
        // F3 内存壳：虚拟目录收集，零临时文件
        store.push("index.bin".into(), index_bytes);
        store.push("manifest.json".into(), manifest_bytes.into_bytes());

        return Ok(stats_out);
    }
    std::fs::write(staging.join("index.bin"), &index_bytes).map_err(xv_format::FormatError::Io)?;
    std::fs::write(staging.join("manifest.json"), manifest_bytes.as_bytes())
        .map_err(xv_format::FormatError::Io)?;

    Ok(stats_out)
}

/// 手写极简 JSON 序列化（manifest 字段固定，u64 全部十进制字符串）。
fn build_manifest(
    index_size: usize,
    stats: &ConvertStats,
    opts: &ConvertOptions,
    channels: &BTreeMap<u16, ChannelStats>,
    summaries: &BTreeMap<u16, Vec<PathSummary>>,
) -> Manifest {
    Manifest {
        video_pages: Default::default(),
        format_version: 2,
        generator_version: format!("xvconvert {}", env!("CARGO_PKG_VERSION")),
        source: SourceInfo {
            file_size: stats.source_bytes.to_string(),
            fast_hash: String::new(),
            full_sha256: None,
            input_message_count: stats.input_message_count,
            recipe: conversion_recipe(opts),
            channel_metadata: BTreeMap::new(),
            auxiliary_sha256: None,
        },
        index: IndexInfo {
            size: index_size.to_string(),
        },
        time: TimeInfo {
            start_ns: stats.start_ns.to_string(),
            end_ns: stats.end_ns.to_string(),
        },
        message_count: stats.message_count.to_string(),
        block_count: stats.block_count.to_string(),
        track_count: stats.track_count.to_string(),
        pack_count: stats.pack_count.to_string(),
        package_bytes: stats.package_bytes.to_string(),
        shell: match opts.shell {
            Shell::Dir => "dir".to_string(),
            Shell::Bundle => "bundle".to_string(),
            Shell::Both => "both".to_string(),
        },
        zstd_level_state: opts.zstd_level_state,
        zstd_level_midrate: opts.zstd_level_midrate,
        channels: channels
            .values()
            .map(|c| ChannelInfo {
                id: c.channel_id.to_string(),
                topic: c.topic.clone(),
                message_encoding: c.message_encoding.clone(),
                schema_name: c.schema_name.clone(),
                paths: c.numeric_paths.clone(),
                summaries: summaries.get(&c.channel_id).cloned().unwrap_or_default(),
                recommended_panel: c.recommended_panel.clone(),
                scene_bounds: c.scene_bounds,
            })
            .collect(),
    }
}

fn serde_json_to_string(m: &Manifest) -> String {
    // 无 serde 依赖的确定性手写（字段序固定 = 字节级确定）
    let mut s = String::new();
    s.push('{');
    s.push_str("\"format_version\":");
    s.push_str(&m.format_version.to_string());
    s.push_str(",\"generator_version\":");
    s.push_str(&json_str(&m.generator_version));
    s.push_str(",\"source\":{\"file_size\":\"");
    s.push_str(&m.source.file_size);
    s.push_str("\",\"fast_hash\":\"");
    s.push_str(&m.source.fast_hash);
    s.push_str("\",\"full_sha256\":");
    s.push_str(&match &m.source.full_sha256 {
        Some(h) => format!("\"{h}\""),
        None => "null".to_string(),
    });
    s.push_str(&format!(
        r#","message_count":"{}""#,
        m.source.input_message_count
    ));
    s.push_str(&format!(r#","recipe":"{}""#, m.source.recipe));
    if !m.source.channel_metadata.is_empty() {
        s.push_str(r#","channel_metadata":"#);
        s.push_str(&serde_json::to_string(&m.source.channel_metadata).unwrap());
    }
    if let Some(digest) = &m.source.auxiliary_sha256 {
        s.push_str(&format!(r#","auxiliary_sha256":"{digest}""#));
    }
    s.push('}');
    s.push_str(",\"index\":{\"size\":\"");
    s.push_str(&m.index.size);
    s.push_str("\"}");
    s.push_str(",\"time\":{\"start_ns\":\"");
    s.push_str(&m.time.start_ns);
    s.push_str("\",\"end_ns\":\"");
    s.push_str(&m.time.end_ns);
    s.push_str("\"}");
    s.push_str(",\"message_count\":\"");
    s.push_str(&m.message_count);
    s.push_str("\",\"block_count\":\"");
    s.push_str(&m.block_count);
    s.push_str("\",\"track_count\":\"");
    s.push_str(&m.track_count);
    s.push_str("\",\"pack_count\":\"");
    s.push_str(&m.pack_count);
    s.push_str("\",\"package_bytes\":\"");
    s.push_str(&m.package_bytes);
    s.push_str("\",\"shell\":");
    s.push_str(&json_str(&m.shell));
    s.push_str(",\"zstd_level_state\":");
    s.push_str(&m.zstd_level_state.to_string());
    s.push_str(",\"zstd_level_midrate\":");
    s.push_str(&m.zstd_level_midrate.to_string());
    if !m.video_pages.is_empty() {
        s.push_str(r#","videoPages":"#);
        s.push_str(&serde_json::to_string(&m.video_pages).unwrap());
    }
    s.push_str(",\"channels\":[");
    for (i, c) in m.channels.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        s.push_str("{\"id\":\"");
        s.push_str(&c.id);
        s.push_str("\",\"topic\":");
        s.push_str(&json_str(&c.topic));
        s.push_str(",\"message_encoding\":");
        s.push_str(&json_str(&c.message_encoding));
        s.push_str(",\"schema_name\":");
        s.push_str(&json_str(&c.schema_name));
        s.push_str(",\"paths\":[");
        for (j, p) in c.paths.iter().enumerate() {
            if j > 0 {
                s.push(',');
            }
            s.push_str(&json_str(p));
        }
        s.push_str("],\"recommendedPanel\":");
        s.push_str(&json_str(&c.recommended_panel));
        s.push_str(",\"sceneBounds\":");
        s.push_str(&match c.scene_bounds {
            Some(b) => format!("[{},{},{},{},{},{}]", b[0], b[1], b[2], b[3], b[4], b[5]),
            None => "null".to_string(),
        });
        s.push_str(",\"summaries\":[");
        for (j, sm) in c.summaries.iter().enumerate() {
            if j > 0 {
                s.push(',');
            }
            s.push_str(&format!(
                "{{\"path\":{},\"min\":{},\"max\":{},\"samples\":{}}}",
                json_str(&sm.path),
                sm.min,
                sm.max,
                sm.samples
            ));
        }
        s.push(']');
        s.push('}');
    }
    s.push(']');
    s.push('}');
    s
}

fn json_str(s: &str) -> String {
    // 转义反斜杠与引号（generator_version 等固定内容）
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

#[derive(Clone, Debug)]
struct Manifest {
    video_pages: video_pages::PageTable,
    format_version: u32,
    generator_version: String,
    source: SourceInfo,
    index: IndexInfo,
    time: TimeInfo,
    message_count: String,
    block_count: String,
    track_count: String,
    pack_count: String,
    package_bytes: String,
    shell: String,
    zstd_level_state: i32,
    zstd_level_midrate: i32,
    channels: Vec<ChannelInfo>,
}

#[derive(Clone, Debug)]
struct ChannelInfo {
    id: String,
    topic: String,
    message_encoding: String,
    schema_name: String,
    paths: Vec<String>,
    summaries: Vec<PathSummary>,
    recommended_panel: String,
    scene_bounds: Option<[f64; 6]>,
}

#[derive(Clone, Debug)]
struct SourceInfo {
    file_size: String,
    fast_hash: String,
    full_sha256: Option<String>,
    input_message_count: u64,
    recipe: String,
    channel_metadata: BTreeMap<u16, BTreeMap<String, String>>,
    auxiliary_sha256: Option<String>,
}

#[derive(Clone, Debug)]
struct IndexInfo {
    size: String,
}

#[derive(Clone, Debug)]
struct TimeInfo {
    start_ns: String,
    end_ns: String,
}

fn count_message(stats: &mut ChannelStats, time: u64, len: u64) {
    stats.message_count += 1;
    stats.total_bytes += len;
    stats.first_time_ns = stats.first_time_ns.min(time);
    stats.last_time_ns = stats.last_time_ns.max(time);
    stats.max_message_bytes = stats.max_message_bytes.max(len);
}

fn collect_stats<R: std::io::Read + std::io::Seek>(
    reader: R,
    summary: &McapSummary,
    replay: &mut Option<Vec<McapMessage>>,
    opts: &ConvertOptions,
    preflight: &mut Preflight,
    mut checkpoint: impl FnMut(),
) -> xv_format::Result<BTreeMap<u16, ChannelStats>> {
    let mut stats = BTreeMap::new();
    let mut remaining = 16 * 1024 * 1024usize;
    // 消息解成值用（ROS 消息的类型注册表按定义缓存）
    let mut values = MessageValues::default();
    let mut stream = MessageStream::open_from(reader)?;
    loop {
        checkpoint();
        // Native lossless conversion always performs a full validated second
        // scan. Keep complete messages for first samples, video and replay.
        #[cfg(feature = "zstd-c")]
        let next = if !opts.video_enabled && replay.is_none() {
            match stream.next_for_plan(&|channel| stats.contains_key(&channel))? {
                Some(xv_mcap::PlanningItem::Hint(h)) => {
                    count_message(
                        stats.get_mut(&h.channel_id).unwrap(),
                        h.log_time_ns,
                        h.data_len,
                    );
                    continue;
                }
                Some(xv_mcap::PlanningItem::Message(m)) => Some(m),
                None => None,
            }
        } else {
            stream.next_ref()?
        };
        #[cfg(not(feature = "zstd-c"))]
        let next = stream.next_ref()?;
        let Some(m) = next else { break };
        let ch = summary.channels.iter().find(|c| c.id == m.channel_id);
        let sch = ch.and_then(|c| summary.schemas.iter().find(|s| s.id == c.schema_id));
        let chan = ch.ok_or_else(|| {
            xv_format::FormatError::InconsistentIndex(format!(
                "unregistered MCAP channel {}",
                m.channel_id
            ))
        })?;
        if opts.video_enabled {
            if let Some(kind) = sch
                .and_then(|s| video_source(&s.name, &chan.message_encoding))
                .filter(|k| {
                    *k != VideoSource::CompressedImage || opts.jpeg_policy == JpegPolicy::Transcode
                })
            {
                let signature = frame_signature(kind, &chan.message_encoding, m.data);
                let first = preflight.video.entry(m.channel_id).or_insert(signature);
                if *first != signature {
                    *first = None;
                }
            }
        }
        let e = stats.entry(m.channel_id).or_insert_with(|| ChannelStats {
            channel_id: m.channel_id,
            topic: ch.map(|c| c.topic.clone()).unwrap_or_default(),
            schema_id: ch.map(|c| c.schema_id).unwrap_or(xv_mcap::NO_SCHEMA),
            schema_name: sch.map(|s| s.name.clone()).unwrap_or_default(),
            message_encoding: ch.map(|c| c.message_encoding.clone()).unwrap_or_default(),
            message_count: 0,
            total_bytes: 0,
            first_time_ns: u64::MAX,
            last_time_ns: 0,
            max_message_bytes: 0,
            numeric_paths: Vec::new(),
            recommended_panel: String::new(),
            scene_bounds: None,
        });
        // 转换期预计算：首条消息采样数值叶子路径（Plot 预填；JSON 直接解析，
        // ROS1/ROS2 消息按定义解码）+ 推荐面板类型 + 场景包围盒（打开包即自动布局）
        if e.message_count == 0 {
            e.numeric_paths = sample_numeric_paths(&mut values, &e.message_encoding, sch, m.data);
            e.recommended_panel =
                recommend_panel(&e.schema_name, &e.message_encoding, &e.topic, m.data);
            // ROS 消息没命中更具体的规则时：解得出数值字段就推荐 Plot。
            // 3D、图像等面板对 ROS 消息的支持另行接入，这里不提前推荐。
            if e.recommended_panel == "raw"
                && !e.numeric_paths.is_empty()
                && xv_rosmsg::wire_of(&e.message_encoding).is_some()
            {
                e.recommended_panel = "plot".into();
            }
            if e.recommended_panel == "scene3d" {
                e.scene_bounds = sample_scene_bounds(m.data);
            }
        }
        count_message(e, m.log_time_ns, m.data.len() as u64);
        if let Some(messages) = replay {
            // Bound both payload and per-message allocations (including empty messages).
            if messages.len() < 65_536 && m.data.len() <= remaining {
                remaining -= m.data.len();
                messages.push(m.into_owned());
            } else {
                *replay = None;
            }
        }
    }
    preflight.auxiliary = stream.auxiliary;
    Ok(stats)
}

/// 数值叶子路径的条数上限（Plot 的路径建议列表）。
const MAX_NUMERIC_PATHS: usize = 32;
/// 枚举路径时每个数组最多深入几个元素。
const MAX_ARRAY_ELEMENTS: usize = 2;

/// 枚举 JSON 数值叶子路径（"a.b.0.c"），上限 32 条、深度 8。
///
/// 不含数组下标的路径排在前面，含下标的排在后面，并且每个数组只深入前 2 个元素：
/// 否则一个大数组（如 OccupancyGrid 的 256 格 data）就把名额占满，真正想画的标量
/// 字段反而进不来。数组里其余元素的路径仍然可以手输。
/// serde_json 默认 BTreeMap（键序确定）+ 数组按序号 → 输出确定性（P-12）。
fn collect_numeric_paths(v: &serde_json::Value, out: &mut Vec<String>) {
    let mut scalars = Vec::new();
    let mut indexed = Vec::new();
    walk_numeric_paths(v, "", 0, false, &mut scalars, &mut indexed);
    out.extend(scalars);
    if out.len() < MAX_NUMERIC_PATHS {
        out.extend(indexed);
    }
    out.truncate(MAX_NUMERIC_PATHS);
}

/// `indexed`：当前路径里是否已经含有数组下标。两个收集桶都超过上限后不再深入。
fn walk_numeric_paths(
    v: &serde_json::Value,
    prefix: &str,
    depth: usize,
    indexed: bool,
    scalars: &mut Vec<String>,
    indexed_out: &mut Vec<String>,
) {
    if depth > 8 || (scalars.len() >= MAX_NUMERIC_PATHS && indexed_out.len() >= MAX_NUMERIC_PATHS) {
        return;
    }
    match v {
        // 数值叶子：JSON 数，或解码时写成字符串的 inf / nan（第一帧恰好是 inf 的路径不能因此从建议里消失）
        _ if xv_rosmsg::value_number(v).is_some() => {
            if !prefix.is_empty() {
                (if indexed { indexed_out } else { scalars }).push(prefix.to_string());
            }
        }
        serde_json::Value::Object(map) => {
            for (k, child) in map {
                let p = if prefix.is_empty() {
                    k.clone()
                } else {
                    format!("{prefix}.{k}")
                };
                walk_numeric_paths(child, &p, depth + 1, indexed, scalars, indexed_out);
            }
        }
        serde_json::Value::Array(arr) => {
            for (i, child) in arr.iter().enumerate() {
                if i >= MAX_ARRAY_ELEMENTS {
                    break;
                }
                walk_numeric_paths(
                    child,
                    &format!("{prefix}.{i}"),
                    depth + 1,
                    true,
                    scalars,
                    indexed_out,
                );
            }
        }
        _ => {}
    }
}

fn recommend_panel(schema: &str, encoding: &str, topic: &str, data: &[u8]) -> String {
    let s = schema.to_ascii_lowercase();
    let t = topic.to_ascii_lowercase();
    if s.contains("sceneupdate") || s.contains("scene_entity") {
        return "scene3d".into();
    }
    if s.contains("pointcloud") || t.contains("pointcloud") || t.contains("lidar") {
        return "scene3d".into();
    }
    // ROS 的原始图像推荐图像面板。它带着宽、高、step 这些数值字段，不在这里拦下会被推荐成 Plot。
    if encoding != "json"
        && schema
            .rsplit('/')
            .next()
            .is_some_and(|short| short.eq_ignore_ascii_case("image"))
    {
        return "image".into();
    }
    // 能直接出 3D 图元的 ROS 标准消息（与前端 ros/scene.ts 的 ROS_SCENE_SHORT_NAMES 一致）。
    // 按类型短名精确匹配，避免 "path" 之类的词误伤别的类型；JSON 通道不走这条（前端同样只认 ROS 线格式）。
    if encoding != "json"
        && schema.rsplit('/').next().is_some_and(|short| {
            matches!(
                short.to_ascii_lowercase().as_str(),
                "laserscan" | "path" | "posearray" | "markerarray" | "marker" | "occupancygrid"
            )
        })
    {
        return "scene3d".into();
    }
    if s.contains("compressedimage") || s.contains("rawimage") || s.contains("cameraimage") {
        return "image".into();
    }
    if s.contains("cameracalibration") || t.contains("cameraparam") {
        return "raw".into(); // 标定消息本身用 Raw 查看
    }
    if s.contains("diagnostic") || t.contains("diagnostic") {
        return "diagnostics".into();
    }
    if s.contains("log") || t.contains("log") {
        return "log".into();
    }
    // 无 schema 名：按内容启发式（json 含 entities 视为场景）
    if encoding == "json" {
        if let Ok(v) = serde_json::from_slice::<serde_json::Value>(data) {
            if v.get("entities").is_some() {
                return "scene3d".into();
            }
        }
        return "plot".into();
    }
    "raw".into()
}

/// 场景包围盒（从 SceneUpdate 采样：所有 lines/cubes 的点坐标极值）。
fn sample_scene_bounds(data: &[u8]) -> Option<[f64; 6]> {
    let v: serde_json::Value = serde_json::from_slice(data).ok()?;
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut seen = false;
    let mut visit = |p: &serde_json::Value| {
        let get = |k: &str| p.get(k).and_then(serde_json::Value::as_f64);
        if let (Some(x), Some(y), Some(z)) = (get("x"), get("y"), get("z")) {
            if x.is_finite() && y.is_finite() && z.is_finite() {
                min[0] = min[0].min(x);
                min[1] = min[1].min(y);
                min[2] = min[2].min(z);
                max[0] = max[0].max(x);
                max[1] = max[1].max(y);
                max[2] = max[2].max(z);
                seen = true;
            }
        }
    };
    if let Some(entities) = v.get("entities").and_then(serde_json::Value::as_array) {
        for e in entities {
            for key in ["lines", "triangles"] {
                if let Some(arr) = e.get(key).and_then(serde_json::Value::as_array) {
                    for prim in arr {
                        if let Some(pts) = prim.get("points").and_then(serde_json::Value::as_array)
                        {
                            for p in pts {
                                visit(p);
                            }
                        }
                    }
                }
            }
            if let Some(arr) = e.get("cubes").and_then(serde_json::Value::as_array) {
                for c in arr {
                    if let Some(pos) = c.get("pose").and_then(|p| p.get("position")) {
                        visit(pos);
                    }
                }
            }
        }
    }
    seen.then(|| [min[0], min[1], min[2], max[0], max[1], max[2]])
}

/// 数值摘要（转换期预计算）：每条数值路径的 min/max/样本数，供 Plot 零扫描预览。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PathSummary {
    pub path: String,
    pub min: f64,
    pub max: f64,
    pub samples: u64,
    /// samples 里有限小数的条数（inf / nan 不进 min/max）；不写进清单
    finite_samples: u64,
}

/// 按通道的原始消息顺序等步长采样，预计算 Plot 的数值范围。
fn summary_sampler<'a>(
    summary: &'a McapSummary,
    stats: &'a BTreeMap<u16, ChannelStats>,
) -> impl FnMut(&McapMessageRef<'_>, &mut BTreeMap<u16, Vec<PathSummary>>) + 'a {
    // (channel_id, msg_index_in_channel)
    let mut seen: BTreeMap<u16, u64> = BTreeMap::new();
    // 有数值路径的通道都采样（JSON 的与 ROS1/ROS2 消息的）
    let numeric_channels: std::collections::BTreeSet<u16> = stats
        .values()
        .filter(|c| !c.numeric_paths.is_empty())
        .map(|c| c.channel_id)
        .collect();
    // 通道采样步长：总消息数 / 100（至少 1）
    let stride: BTreeMap<u16, u64> = stats
        .values()
        .filter(|c| numeric_channels.contains(&c.channel_id))
        .map(|c| (c.channel_id, (c.message_count / 100).max(1)))
        .collect();
    let schema_of: BTreeMap<u16, Option<&xv_mcap::McapSchema>> = summary
        .channels
        .iter()
        .filter(|ch| numeric_channels.contains(&ch.id))
        .map(|ch| (ch.id, summary.schemas.iter().find(|s| s.id == ch.schema_id)))
        .collect();
    let mut values = MessageValues::default();

    move |m, out| {
        if !numeric_channels.contains(&m.channel_id) {
            return;
        }
        let idx = seen.entry(m.channel_id).or_insert(0);
        let step = *stride.get(&m.channel_id).unwrap_or(&1);
        let take = (*idx).is_multiple_of(step);
        *idx += 1;
        if !take {
            return;
        }
        let Some(v) = stats.get(&m.channel_id).and_then(|c| {
            values.value(
                &c.message_encoding,
                schema_of.get(&c.channel_id).copied().flatten(),
                m.data,
            )
        }) else {
            return;
        };
        let mut paths = Vec::new();
        collect_numeric_paths(&v, &mut paths);
        let entry = out.entry(m.channel_id).or_default();
        for path in paths {
            let Some(val) = json_path_number(&v, &path) else {
                continue;
            };
            accumulate_summary(entry, path, val);
        }
    }
}

/// 把一条消息里一条路径的值累计进摘要。inf / nan 不进最小值、最大值
///（它们不是 JSON 数，写出来会让清单解不开），条数照数。
fn accumulate_summary(entry: &mut Vec<PathSummary>, path: String, val: f64) {
    let finite = val.is_finite();
    match entry.iter_mut().find(|s| s.path == path) {
        Some(s) => {
            if finite {
                if s.finite_samples == 0 {
                    s.min = val;
                    s.max = val;
                } else {
                    if val < s.min {
                        s.min = val;
                    }
                    if val > s.max {
                        s.max = val;
                    }
                }
                s.finite_samples += 1;
            }
            s.samples += 1;
        }
        None => entry.push(PathSummary {
            path,
            min: if finite { val } else { 0.0 },
            max: if finite { val } else { 0.0 },
            samples: 1,
            finite_samples: u64::from(finite),
        }),
    }
}

/// 按 "a.b.0.c" 取数值（数组用数字下标）。
fn json_path_number(v: &serde_json::Value, path: &str) -> Option<f64> {
    let mut cur = v;
    for seg in path.split('.') {
        cur = match cur {
            serde_json::Value::Object(m) => m.get(seg)?,
            serde_json::Value::Array(a) => a.get(seg.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    xv_rosmsg::value_number(cur)
}

/// 消息字节 → JSON 值的解码器（数值路径与摘要采样用）。
///
/// JSON 通道直接解析；ROS1/ROS2 消息按定义解码。类型注册表按定义缓存，每份定义只
/// 解析一次；解不了的定义（如 ros2idl）记为 None，之后直接跳过。
#[derive(Default)]
struct MessageValues {
    registries: std::collections::HashMap<u16, Option<std::rc::Rc<xv_rosmsg::TypeRegistry>>>,
}

impl MessageValues {
    fn value(
        &mut self,
        encoding: &str,
        schema: Option<&xv_mcap::McapSchema>,
        data: &[u8],
    ) -> Option<serde_json::Value> {
        if encoding.eq_ignore_ascii_case("json") {
            return serde_json::from_slice(data).ok();
        }
        let schema = schema?;
        let reg = self.registries.entry(schema.id).or_insert_with(|| {
            xv_rosmsg::Definition {
                type_name: &schema.name,
                encoding: &schema.encoding,
                text: &schema.data,
            }
            .registry()
            .map(std::rc::Rc::new)
        });
        // Both path discovery and per-channel summaries read the same bounded
        // array prefixes. Preserve all image and point bytes in the recording.
        #[cfg(not(target_arch = "wasm32"))]
        {
            xv_rosmsg::Decoder::new(reg.as_ref()?)
                .with_uint8_array_prefix(MAX_ARRAY_ELEMENTS)
                .decode(&schema.name, data, xv_rosmsg::wire_of(encoding)?)
                .ok()
        }
        #[cfg(target_arch = "wasm32")]
        xv_rosmsg::decode_message(encoding, reg.as_ref()?, &schema.name, data)
    }
}

/// 枚举一条消息的数值叶子路径（"a.b.0.c"），上限 32 条、深度 8；解不出值返回空。
fn sample_numeric_paths(
    values: &mut MessageValues,
    encoding: &str,
    schema: Option<&xv_mcap::McapSchema>,
    data: &[u8],
) -> Vec<String> {
    let Some(v) = values.value(encoding, schema, data) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    collect_numeric_paths(&v, &mut out);
    out
}

/// 块压缩闭包（F3）：zstd-c 关闭时（wasm32）是 None，块写成不压缩。
type EncodeCell = Box<dyn Fn(&[u8]) -> Option<Vec<u8>> + Send>;
pub type CompressFn = Option<EncodeCell>;

pub const CRATE_VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod r10_non_finite_tests {
    use super::*;

    #[test]
    fn numeric_paths_include_values_that_are_inf_in_the_first_message() {
        // 激光扫描第一条消息的 ranges.0 是 inf：以前它是 null，这条路径就不出现在建议里
        let v: serde_json::Value =
            serde_json::from_str(r#"{"intensities":[0.5],"ranges":["inf","nan",1.5]}"#).unwrap();
        let mut paths = Vec::new();
        collect_numeric_paths(&v, &mut paths);
        assert!(paths.contains(&"ranges.0".to_string()), "{paths:?}");
        assert!(paths.contains(&"ranges.1".to_string()), "{paths:?}");
        // 数组只看前两个元素（MAX_ARRAY_ELEMENTS），所以 ranges.2 本来就不在建议里
        assert!(!paths.contains(&"ranges.2".to_string()), "{paths:?}");
        assert_eq!(json_path_number(&v, "ranges.0"), Some(f64::INFINITY));
    }

    #[test]
    fn summaries_keep_inf_out_of_min_and_max() {
        // 一条通道三条消息：[inf, 2.0, nan] → min = max = 2，条数 3；清单仍是合法 JSON
        let mut entry: Vec<PathSummary> = Vec::new();
        for v in [f64::INFINITY, 2.0, f64::NAN] {
            accumulate_summary(&mut entry, "ranges.0".into(), v);
        }
        assert_eq!(
            (entry[0].min, entry[0].max, entry[0].samples),
            (2.0, 2.0, 3)
        );
        let json = format!(
            "{{\"path\":{},\"min\":{},\"max\":{}}}",
            json_str(&entry[0].path),
            entry[0].min,
            entry[0].max
        );
        serde_json::from_str::<serde_json::Value>(&json).unwrap();
        // 先遇到有限值、再遇到 inf：min / max 不被 inf 弄坏
        let mut entry: Vec<PathSummary> = Vec::new();
        for v in [5.0, f64::INFINITY, f64::NAN, 1.0] {
            accumulate_summary(&mut entry, "v".into(), v);
        }
        assert_eq!(
            (entry[0].min, entry[0].max, entry[0].samples),
            (1.0, 5.0, 4)
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ros_scene_messages_are_recommended_to_3d() {
        // 能直接出 3D 图元的标准消息：ROS1、ROS2 两种线格式都推荐 3D
        for (schema, encoding) in [
            ("sensor_msgs/msg/LaserScan", "cdr"),
            ("nav_msgs/msg/Path", "cdr"),
            ("nav_msgs/Path", "ros1"),
            ("geometry_msgs/msg/PoseArray", "cdr"),
            ("visualization_msgs/msg/MarkerArray", "cdr"),
            ("visualization_msgs/Marker", "ros1"),
            ("nav_msgs/msg/OccupancyGrid", "cdr"),
        ] {
            assert_eq!(
                recommend_panel(schema, encoding, "/x", &[]),
                "scene3d",
                "{schema}"
            );
        }
        // ROS 的图像消息推荐图像面板；同名的 JSON 通道不受影响
        for (schema, encoding) in [
            ("sensor_msgs/msg/Image", "cdr"),
            ("sensor_msgs/Image", "ros1"),
        ] {
            assert_eq!(
                recommend_panel(schema, encoding, "/cam", &[]),
                "image",
                "{schema}"
            );
        }
        assert_ne!(recommend_panel("xv/Image", "json", "/cam", &[]), "image");
        // 类型短名要完全相同；JSON 通道不走这条（与前端 isRosSceneChannel 一致）
        for (schema, encoding, topic) in [
            ("my_pkg/PathProfile", "cdr", "/x"),
            ("std_msgs/msg/Int32", "cdr", "/path"),
            ("xv/Marker", "json", "/x"),
            ("tf2_msgs/msg/TFMessage", "cdr", "/tf"),
        ] {
            assert_ne!(
                recommend_panel(schema, encoding, topic, &[]),
                "scene3d",
                "{schema} {encoding}"
            );
        }
    }

    #[test]
    fn numeric_paths_sampling() {
        let msg = br#"{"pose":{"position":{"x":1.5,"y":2,"z":0}},"size":10,"name":"ego","items":[{"v":1},{"v":2}],"flag":true}"#;
        let mut values = MessageValues::default();
        let paths = sample_numeric_paths(&mut values, "json", None, msg);
        // 标量在前，数组元素在后
        assert_eq!(
            paths,
            vec![
                "pose.position.x",
                "pose.position.y",
                "pose.position.z",
                "size",
                "items.0.v",
                "items.1.v"
            ]
        );
        // 没有定义的 ROS 消息 / 坏 json → 空
        assert!(sample_numeric_paths(&mut values, "cdr", None, msg).is_empty());
        assert!(sample_numeric_paths(&mut values, "json", None, b"{broken").is_empty());
        // 32 条上限
        let big = format!(
            "{{{}\"z\":1}}",
            (0..40)
                .map(|i| format!("\"k{i}\":{i},"))
                .collect::<String>()
        );
        assert_eq!(
            sample_numeric_paths(&mut values, "json", None, big.as_bytes()).len(),
            32
        );
    }

    #[test]
    fn numeric_paths_do_not_let_big_arrays_crowd_out_scalars() {
        let mut values = MessageValues::default();
        // 256 个元素的数组排在标量前面（键序 data < info），若不限制就会占满名额
        let data: Vec<String> = (0..256).map(|i| i.to_string()).collect();
        let msg = format!(
            r#"{{"data":[{}],"info":{{"height":16,"resolution":0.5,"width":16}}}}"#,
            data.join(",")
        );
        let paths = sample_numeric_paths(&mut values, "json", None, msg.as_bytes());
        assert_eq!(
            paths,
            vec![
                "info.height",
                "info.resolution",
                "info.width",
                // 每个数组只取前 2 个元素
                "data.0",
                "data.1",
            ]
        );
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn ros_image_summaries_keep_only_the_consumed_json_prefix() {
        let schema = xv_mcap::McapSchema {
            id: 17,
            name: "test_msgs/Image".into(),
            encoding: "ros1msg".into(),
            data: b"uint8[] data\nuint16 width\n".to_vec(),
        };
        let mut bytes = 131_072u32.to_le_bytes().to_vec();
        bytes.extend((0..131_072).map(|i| 255 - i as u8));
        bytes.extend(1920u16.to_le_bytes());
        let mut values = MessageValues::default();
        let value = values.value("ros1", Some(&schema), &bytes).unwrap();
        assert_eq!(
            value,
            serde_json::json!({"data": [255, 254], "width": 1920})
        );
        assert_eq!(
            sample_numeric_paths(&mut values, "ros1", Some(&schema), &bytes),
            ["width", "data.0", "data.1"]
        );
        assert!(values.value("ros1", Some(&schema), &bytes[..6]).is_none());
    }

    #[test]
    fn checkpointed_hash_covers_every_partial_buffer() {
        let input = vec![31; 256 * 1024 + 7];
        let mut calls = 0;
        let hash = digest_reader_with_checkpoint(input.as_slice(), || calls += 1).unwrap();
        assert_eq!(calls, 3);
        assert_eq!(hash, format!("{:x}", Sha256::digest(&input)));
        let empty = digest_reader_with_checkpoint(&[][..], || panic!("empty input")).unwrap();
        assert_eq!(empty, format!("{:x}", Sha256::digest([])));
    }

    #[test]
    fn manifest_channels_json_contains_paths() {
        let channels: BTreeMap<u16, ChannelStats> = [(
            1u16,
            ChannelStats {
                channel_id: 1,
                topic: "/t".into(),
                message_encoding: "json".into(),
                schema_name: "foxglove.SceneUpdate".into(),
                numeric_paths: vec!["a.b".into(), "size".into()],
                ..Default::default()
            },
        )]
        .into();
        let m = build_manifest(
            123,
            &ConvertStats::default(),
            &ConvertOptions::default(),
            &channels,
            &BTreeMap::new(),
        );
        assert_eq!(m.index.size, "123");
        let s = serde_json_to_string(&m);
        assert!(s.contains(r#""paths":["a.b","size"]"#), "{s}");
        assert!(s.contains(r#""schema_name":"foxglove.SceneUpdate""#));
    }
}
