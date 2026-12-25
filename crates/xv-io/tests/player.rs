//! XvpPlayer 播放器测试：对一个带视频轨的包做打开 / seek / 消息解码 / 视频帧读取。
//!
//! 读哪个包见 common/mod.rs：默认是仓库里的合成样例（4 路 H.264 相机 + 37 个其它通道），
//! 设 `XV_TEST_PACKAGE` 可以换成自己转出来的包；都没有就跳过。

mod common;

use xv_io::XvpPlayer;

fn open() -> Option<XvpPlayer> {
    let pkg = common::sample_package()?;
    Some(XvpPlayer::open_dir(&pkg).unwrap())
}

#[test]
fn open_and_channels() {
    let Some(p) = open() else { return };
    let video_tracks: Vec<_> = p
        .index
        .tracks
        .iter()
        .filter(|t| t.kind == xv_format::TrackKind::Video)
        .collect();
    assert!(!video_tracks.is_empty(), "这个包应带视频轨");
    // 每个视频轨有 GOP 与帧表
    for t in &video_tracks {
        assert!(t.gop_count > 0);
        assert_eq!(
            t.frame_count,
            t.channel_ids.iter().map(|_| 0).sum::<u64>() + {
                // 帧数 = 该轨消息数（track_blocks 求和）
                p.index
                    .track_blocks(t)
                    .iter()
                    .map(|b| b.message_count)
                    .sum::<u64>()
            }
        );
    }
}

#[test]
fn seek_snapshot_messages() {
    let Some(mut p) = open() else { return };
    let t0 = p.index.start_time_ns;
    let t_end = p.index.end_time_ns;

    // 头部 seek
    let snap = p.seek(t0).unwrap();
    assert!(!snap.video_frames.is_empty(), "头部 seek 应命中视频帧");
    // 中点 seek
    let mid = t0 + (t_end - t0) / 2;
    let snap = p.seek(mid).unwrap();
    assert!(!snap.video_frames.is_empty());
    // 结构化通道 backfill：midrate/state 轨上的通道绝大多数都应有消息
    assert!(
        snap.latest.len() * 2 >= p.index.channels.len(),
        "快照应覆盖至少一半的通道（{} / {}）",
        snap.latest.len(),
        p.index.channels.len()
    );
    // 消息时间不越过 seek 点
    for m in snap.latest.values() {
        assert!(m.log_time_ns <= mid + 1);
    }
    // 末尾 seek
    let snap = p.seek(t_end).unwrap();
    assert!(!snap.video_frames.is_empty());
}

#[test]
fn video_frame_bytes_readable() {
    let Some(mut p) = open() else { return };
    // 第一个视频轨的首帧与中点帧：字节可读且 NAL 可解析
    let track = p
        .index
        .tracks
        .iter()
        .find(|t| t.kind == xv_format::TrackKind::Video)
        .unwrap()
        .clone();
    let range = p.index.gop_frame_range(track.gop_first as usize);
    let first_frame = p.video_frame_bytes(track.track_id, range.start).unwrap();
    let nals = xv_format::parse_nals(&first_frame).unwrap();
    assert!(!nals.is_empty());
    // 首帧必须关键帧（GOP 首帧）
    assert!(p.index.frames[range.start].is_keyframe());

    // 中点帧（跨 GOP 读取）
    let mid_frame_idx = range.start + (track.frame_count as usize) / 2;
    let bytes = p.video_frame_bytes(track.track_id, mid_frame_idx).unwrap();
    let nals = xv_format::parse_nals(&bytes).unwrap();
    assert!(!nals.is_empty());
    // 帧字节非空，且不超过一帧原始像素的大小
    assert!(
        bytes.len() > 100 && bytes.len() < 4_000_000,
        "帧大小异常：{}",
        bytes.len()
    );
}

#[test]
fn seek_to_keyframe_only_frames() {
    let Some(mut p) = open() else { return };
    // 任意时刻 seek，命中帧所属 GOP 的首帧应为关键帧
    let t0 = p.index.start_time_ns;
    let t_end = p.index.end_time_ns;
    for frac in [0.1f64, 0.3, 0.5, 0.7, 0.9] {
        let t = t0 + ((t_end - t0) as f64 * frac) as u64;
        let snap = p.seek(t).unwrap();
        for (track_id, &frame_idx) in &snap.video_frames {
            let frame = &p.index.frames[frame_idx];
            // 帧本身可非关键帧（GOP 内前向），但必须能定位到所属 GOP 首帧为关键帧
            let track = p
                .index
                .tracks
                .iter()
                .find(|t| t.track_id == *track_id)
                .unwrap();
            let _ = frame;
            let gop_idx = p.index.find_gop_index(track, t).unwrap();
            let gop_global = track.gop_first as usize + gop_idx;
            let first = p.index.gop_frame_range(gop_global).start;
            assert!(p.index.frames[first].is_keyframe());
        }
    }
}
