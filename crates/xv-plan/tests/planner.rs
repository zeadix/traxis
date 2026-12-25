//! xv-plan 测试：分类阈值、独占/分组、确定性编号。

use std::collections::BTreeMap;
use xv_format::types::TrackKind;
use xv_plan::{plan, ChannelStats, PlanOptions};

fn stat(
    id: u16,
    topic: &str,
    schema: &str,
    encoding: &str,
    bytes_per_msg: u64,
    rate_hz: u64,
    max_msg: u64,
) -> ChannelStats {
    let dur_ns = 1_000_000_000;
    ChannelStats {
        channel_id: id,
        topic: topic.into(),
        schema_id: 1,
        schema_name: schema.into(),
        message_encoding: encoding.into(),
        message_count: rate_hz,
        total_bytes: bytes_per_msg * rate_hz,
        first_time_ns: 0,
        last_time_ns: dur_ns,
        max_message_bytes: max_msg,
        numeric_paths: Vec::new(),
        recommended_panel: String::new(),
        scene_bounds: None,
    }
}

#[test]
fn dedicated_media_and_pointcloud() {
    let mut stats = BTreeMap::new();
    // 相机原始流 ~5.3MiB/s（>4MiB 阈值）-> 独占 midrate（M1 无转码）
    stats.insert(
        1,
        stat(
            1,
            "/cam/front/RawImage",
            "foxglove.RawImage",
            "protobuf",
            1_100_000,
            5,
            1_100_000,
        ),
    );
    // 点云 ~2MiB/s（>1MiB 阈值）-> 独占 pointcloud
    stats.insert(
        2,
        stat(
            2,
            "/lidar/points",
            "sensor_msgs/PointCloud2",
            "cdr",
            500_000,
            4,
            500_000,
        ),
    );
    // 小状态消息 2KiB@50Hz=100KiB/s（<=128KiB）-> state 组
    stats.insert(
        3,
        stat(3, "/diag", "DiagnosticArray", "cdr", 2_000, 50, 2_000),
    );
    // 中速率 700KiB/s、消息 70KB（>64KiB 上限）-> midrate 组
    stats.insert(4, stat(4, "/odom", "Odometry", "cdr", 70_000, 10, 70_000));

    let (tracks, map) = plan(&stats, &PlanOptions::default());
    // 独占轨排前（码率降序：相机 > 点云），然后 midrate 组，最后 state 组
    assert_eq!(tracks.len(), 4);
    assert_eq!(tracks[0].kind, TrackKind::Midrate); // 独占 midrate（媒体退化）
    assert_eq!(tracks[0].channel_ids, vec![1]);
    assert_eq!(tracks[0].block_target_ms, 1000);
    assert_eq!(tracks[1].kind, TrackKind::PointCloud);
    assert_eq!(tracks[1].channel_ids, vec![2]);
    assert_eq!(tracks[1].block_target_ms, 500);
    assert_eq!(tracks[2].kind, TrackKind::Midrate);
    assert_eq!(tracks[2].channel_ids, vec![4]);
    assert_eq!(tracks[3].kind, TrackKind::State);
    assert_eq!(tracks[3].channel_ids, vec![3]);
    assert_eq!(tracks[3].block_target_ms, 2000);

    assert_eq!(map[&1], 0);
    assert_eq!(map[&2], 1);
    assert_eq!(map[&3], 3);
    assert_eq!(map[&4], 2);
}

#[test]
fn video_enabled_upgrades_media() {
    let mut stats = BTreeMap::new();
    stats.insert(
        1,
        stat(
            1,
            "/cam/RawImage",
            "foxglove.RawImage",
            "protobuf",
            1_100_000,
            5,
            1_100_000,
        ),
    );
    let opts = PlanOptions {
        video_enabled: true,
        ..Default::default()
    };
    let (tracks, _) = plan(&stats, &opts);
    assert_eq!(tracks[0].kind, TrackKind::Video);
    assert_eq!(tracks[0].block_target_ms, 500);
}

/// N6：sensor_msgs/Image 两种线上格式（ROS 2 `cdr`、ROS 1 `ros1`）过码率门槛都是视频轨。
#[test]
fn sensor_images_in_both_wire_formats_become_video() {
    let mut stats = BTreeMap::new();
    stats.insert(
        1,
        stat(
            1,
            "/cam/front",
            "sensor_msgs/msg/Image",
            "cdr",
            1_100_000,
            5,
            1_100_000,
        ),
    );
    stats.insert(
        2,
        stat(
            2,
            "/cam/rear",
            "sensor_msgs/Image",
            "ros1",
            1_100_000,
            5,
            1_100_000,
        ),
    );
    let opts = PlanOptions {
        video_enabled: true,
        ..Default::default()
    };
    let (tracks, map) = plan(&stats, &opts);
    assert_eq!(tracks.len(), 2);
    assert_eq!(
        tracks.iter().filter(|t| t.kind == TrackKind::Video).count(),
        2,
        "{tracks:?}"
    );
    assert_eq!(map.len(), 2);
}

/// N6：压缩图片码率够不着独占轨的门槛，只有开 `--jpeg-policy transcode` 时才不看码率直接成视频轨。
#[test]
fn compressed_images_become_video_only_when_transcoding() {
    let mut stats = BTreeMap::new();
    stats.insert(
        1,
        stat(
            1,
            "/cam/front/compressed",
            "sensor_msgs/msg/CompressedImage",
            "cdr",
            25_000,
            10,
            25_000,
        ),
    );
    let mut opts = PlanOptions {
        video_enabled: true,
        ..Default::default()
    };
    let (tracks, _) = plan(&stats, &opts);
    assert_eq!(
        tracks[0].kind,
        TrackKind::Midrate,
        "默认按码率判：低速图片流进 midrate 组"
    );

    opts.transcode_compressed_images = true;
    let (tracks, map) = plan(&stats, &opts);
    assert_eq!(tracks[0].kind, TrackKind::Video);
    assert_eq!(tracks[0].channel_ids, vec![1]);
    assert_eq!(map[&1], tracks[0].track_id);
}

#[test]
fn state_grouping_respects_budget() {
    let mut stats = BTreeMap::new();
    // 10 条 60KiB/s 的状态通道：每组上限 512KiB/s -> 前 8 条一组，后 2 条一组
    for i in 1..=10 {
        stats.insert(i, stat(i, &format!("/s{i}"), "Diag", "cdr", 200, 300, 200));
    }
    let (tracks, _) = plan(&stats, &PlanOptions::default());
    let state_tracks: Vec<_> = tracks
        .iter()
        .filter(|t| t.kind == TrackKind::State)
        .collect();
    assert_eq!(state_tracks.len(), 2);
    assert_eq!(state_tracks[0].channel_ids.len(), 8);
    assert_eq!(state_tracks[1].channel_ids.len(), 2);
}

#[test]
fn determinism() {
    let mut stats = BTreeMap::new();
    for i in 1..=30 {
        stats.insert(
            i,
            stat(
                i,
                &format!("/t{i}"),
                "Msg",
                "cdr",
                i as u64 * 100,
                20,
                8_000,
            ),
        );
    }
    let a = plan(&stats, &PlanOptions::default());
    let b = plan(&stats, &PlanOptions::default());
    assert_eq!(a.0, b.0);
    assert_eq!(a.1, b.1);
}

#[test]
fn empty_input() {
    let (tracks, map) = plan(&BTreeMap::new(), &PlanOptions::default());
    assert!(tracks.is_empty());
    assert!(map.is_empty());
}
