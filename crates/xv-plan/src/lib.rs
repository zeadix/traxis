//! xv-plan：转换期轨道规划器（确定性）。
//!
//! 规划逻辑沿用上一代回放服务（写 v1 包的那一版）的规划器，对接 XVP v2 轨道类型：
//! - 分类按通道码率/消息尺寸/编码特征，阈值可配；
//! - 高码率通道（媒体/点云/任意 >= MEDIA 阈值）独占轨道；
//! - 低速小消息并入 state 组（聚合码率上限内贪心分组）；
//! - 其余并入 midrate 组；
//! - 轨道 ID 分配顺序固定：独占轨（码率降序）-> midrate 组 -> state 组。
//!
//! M1（无转码）阶段：video/image 分类暂时退化为**独占 midrate 轨**
//! （逐消息 cell + zstd），M2 引入 ffmpeg 后由 `video_enabled` 启用真视频轨。

use std::collections::BTreeMap;
use xv_format::types::TrackKind;

/// 每通道统计（Pass 1 产出）。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ChannelStats {
    pub channel_id: u16,
    pub topic: String,
    pub schema_id: u16,
    pub schema_name: String,
    pub message_encoding: String,
    pub message_count: u64,
    pub total_bytes: u64,
    pub first_time_ns: u64,
    pub last_time_ns: u64,
    pub max_message_bytes: u64,
    /// json 通道的数值叶子字段路径（首条消息采样，供 Plot 预填；转换期预计算）。
    pub numeric_paths: Vec<String>,
    /// 推荐面板类型（转换期推断：scene3d / image / plot / raw / log）。
    pub recommended_panel: String,
    /// 场景包围盒（仅 scene3d 采样得到）：[minx,miny,minz,maxx,maxy,maxz]
    pub scene_bounds: Option<[f64; 6]>,
}

impl ChannelStats {
    /// 未压缩码率（bytes/s）；时长为 0 时返回 0。
    pub fn bitrate(&self) -> u64 {
        if self.message_count == 0 {
            return 0;
        }
        let dur_ns = self.last_time_ns.saturating_sub(self.first_time_ns);
        if dur_ns == 0 {
            return 0;
        }
        self.total_bytes.saturating_mul(1_000_000_000) / dur_ns.max(1)
    }
}

/// 规划阈值（默认值对齐 v1 planner / v2 规范）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlanOptions {
    /// 独占轨道的码率门槛（默认 4 MiB/s）。
    pub media_bitrate_threshold: u64,
    /// 点云独占轨道码率门槛（默认 1 MiB/s）。
    pub pointcloud_bitrate_threshold: u64,
    /// state 消息尺寸上限（默认 64 KiB）。
    pub state_max_message_bytes: u64,
    /// state 通道码率上限（默认 128 KiB/s）。
    pub state_channel_bitrate: u64,
    /// state 组聚合码率上限（默认 512 KiB/s）。
    pub state_group_bitrate: u64,
    /// midrate 组聚合码率上限（默认 8 MiB/s）。
    pub midrate_group_bitrate: u64,
    /// M2 起启用：真视频/image 轨（M1 无转码时置 false）。
    pub video_enabled: bool,
    /// N6：sensor_msgs/CompressedImage 解码后重新编码进视频轨（`--jpeg-policy transcode`）。
    /// JPEG 本来就小，码率够不着独占轨的门槛，按码率判永远轮不到它——开着时这类通道不看码率直接成视频轨。
    pub transcode_compressed_images: bool,
}

impl Default for PlanOptions {
    fn default() -> Self {
        Self {
            media_bitrate_threshold: 4 * 1024 * 1024,
            pointcloud_bitrate_threshold: 1024 * 1024,
            state_max_message_bytes: 64 * 1024,
            state_channel_bitrate: 128 * 1024,
            state_group_bitrate: 512 * 1024,
            midrate_group_bitrate: 8 * 1024 * 1024,
            video_enabled: false,
            transcode_compressed_images: false,
        }
    }
}

/// 规划结果轨道。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlannedTrack {
    pub track_id: u32,
    pub kind: TrackKind,
    pub channel_ids: Vec<u16>,
    pub block_target_ms: u32,
}

/// 通道判定：是否独占轨道 + v2 轨道类型。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ChannelClass {
    dedicated: bool,
    kind: TrackKind,
}

fn classify(s: &ChannelStats, opts: &PlanOptions) -> ChannelClass {
    let enc = s.message_encoding.to_ascii_lowercase();
    let schema = s.schema_name.to_ascii_lowercase();
    let topic = s.topic.to_ascii_lowercase();
    let bitrate = s.bitrate();

    let is_compressed_media = COMPRESSED_MEDIA_ENCODINGS.iter().any(|e| enc.contains(e))
        // ROS 1 的 message_encoding 约定写法是 `ros1`（见 xv-rosmsg 的 wire_of）
        || (matches!(enc.as_str(), "cdr" | "ros1" | "ros1msg" | "protobuf")
            && MEDIA_SCHEMA_HINTS.iter().any(|h| schema.contains(h)))
        || topic.contains("rawimage");
    let is_pointcloud = POINTCLOUD_SCHEMA_HINTS.iter().any(|h| schema.contains(h));

    // 压缩图片要重新编码时直接成视频轨（不看码率，见 PlanOptions::transcode_compressed_images）
    if schema.contains("compressedimage") && opts.video_enabled && opts.transcode_compressed_images
    {
        return ChannelClass {
            dedicated: true,
            kind: TrackKind::Video,
        };
    }
    // 点云：>= 1 MiB/s 即独占（v1 语义）
    if is_pointcloud && bitrate >= opts.pointcloud_bitrate_threshold {
        return ChannelClass {
            dedicated: true,
            kind: TrackKind::PointCloud,
        };
    }
    // 任意通道 >= media 阈值：独占（v1 语义）
    if bitrate >= opts.media_bitrate_threshold {
        let kind = if is_compressed_media && opts.video_enabled {
            TrackKind::Video // M2：ffmpeg 转码轨（RawImage -> HEVC）
        } else {
            TrackKind::Midrate // 无转码路径：媒体退化为独占 midrate（逐消息 cell + zstd）
        };
        return ChannelClass {
            dedicated: true,
            kind,
        };
    }
    // 低速小消息 -> state 组
    if s.max_message_bytes <= opts.state_max_message_bytes && bitrate <= opts.state_channel_bitrate
    {
        return ChannelClass {
            dedicated: false,
            kind: TrackKind::State,
        };
    }
    ChannelClass {
        dedicated: false,
        kind: TrackKind::Midrate,
    }
}

const COMPRESSED_MEDIA_ENCODINGS: [&str; 9] = [
    "jpeg", "png", "h264", "h265", "hevc", "vp8", "vp9", "av1", "webp",
];
const POINTCLOUD_SCHEMA_HINTS: [&str; 5] = [
    "pointcloud",
    "point_cloud",
    "pointcloud2",
    "velodyne",
    "lidar",
];
const MEDIA_SCHEMA_HINTS: [&str; 4] = ["compressed", "image", "jpeg", "video"];

fn block_target_ms(kind: TrackKind) -> u32 {
    match kind {
        TrackKind::Video | TrackKind::Image | TrackKind::PointCloud => 500,
        TrackKind::Midrate => 1000,
        TrackKind::State => 2000,
    }
}

/// 执行规划。输入必须按 channel_id 有序（BTreeMap 保证确定遍历）。
/// 返回 (tracks, channel -> track_id 映射)；未分配通道不在映射中。
pub fn plan(
    stats: &BTreeMap<u16, ChannelStats>,
    opts: &PlanOptions,
) -> (Vec<PlannedTrack>, BTreeMap<u16, u32>) {
    // 分类 -> 独占轨集合（码率降序）与分组集合
    let mut dedicated: Vec<&ChannelStats> = Vec::new();
    let mut midrate_channels: Vec<&ChannelStats> = Vec::new();
    let mut state_channels: Vec<&ChannelStats> = Vec::new();
    for s in stats.values() {
        let c = classify(s, opts);
        if c.dedicated {
            dedicated.push(s);
        } else if c.kind == TrackKind::State {
            state_channels.push(s);
        } else {
            midrate_channels.push(s);
        }
    }
    // 确定性排序：码率降序，平手按 channel_id 升序
    let by_bitrate = |a: &&ChannelStats, b: &&ChannelStats| {
        b.bitrate()
            .cmp(&a.bitrate())
            .then(a.channel_id.cmp(&b.channel_id))
    };
    dedicated.sort_by(by_bitrate);
    midrate_channels.sort_by(by_bitrate);
    state_channels.sort_by(by_bitrate);

    let mut tracks: Vec<PlannedTrack> = Vec::new();

    // 1) 独占轨（一通道一轨，码率降序）
    for s in &dedicated {
        let kind = classify(s, opts).kind;
        tracks.push(PlannedTrack {
            track_id: 0, // 占位，稍后统一编号
            kind,
            channel_ids: vec![s.channel_id],
            block_target_ms: block_target_ms(kind),
        });
    }

    // 2) midrate 组（贪心聚合：找第一个放得下的组，放不下开新组）
    let mut mid_acc: Vec<Vec<u16>> = vec![Vec::new()];
    let mut mid_br: Vec<u64> = vec![0];
    for s in &midrate_channels {
        let br = s.bitrate();
        let mut placed = false;
        for (ids, acc) in mid_acc.iter_mut().zip(mid_br.iter_mut()) {
            if *acc + br <= opts.midrate_group_bitrate {
                ids.push(s.channel_id);
                *acc += br;
                placed = true;
                break;
            }
        }
        if !placed {
            mid_acc.push(vec![s.channel_id]);
            mid_br.push(br);
        }
    }
    for ids in mid_acc {
        if !ids.is_empty() {
            tracks.push(PlannedTrack {
                track_id: 0,
                kind: TrackKind::Midrate,
                channel_ids: ids,
                block_target_ms: block_target_ms(TrackKind::Midrate),
            });
        }
    }

    // 3) state 组（同样的贪心聚合）
    let mut st_acc: Vec<Vec<u16>> = vec![Vec::new()];
    let mut st_br: Vec<u64> = vec![0];
    for s in &state_channels {
        let br = s.bitrate();
        let mut placed = false;
        for (ids, acc) in st_acc.iter_mut().zip(st_br.iter_mut()) {
            if *acc + br <= opts.state_group_bitrate {
                ids.push(s.channel_id);
                *acc += br;
                placed = true;
                break;
            }
        }
        if !placed {
            st_acc.push(vec![s.channel_id]);
            st_br.push(br);
        }
    }
    for ids in st_acc {
        if !ids.is_empty() {
            tracks.push(PlannedTrack {
                track_id: 0,
                kind: TrackKind::State,
                channel_ids: ids,
                block_target_ms: block_target_ms(TrackKind::State),
            });
        }
    }

    // 统一编号 + 通道映射
    let mut channel_map = BTreeMap::new();
    for (i, t) in tracks.iter_mut().enumerate() {
        t.track_id = i as u32;
        for &cid in &t.channel_ids {
            channel_map.insert(cid, t.track_id);
        }
    }
    (tracks, channel_map)
}

pub const CRATE_VERSION: &str = env!("CARGO_PKG_VERSION");
