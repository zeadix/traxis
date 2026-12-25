//! 录制 -> 转换 -> 播放 全链路验证：xv-record 产出 -> xv-convert -> XvpPlayer。

use xv_record::{McapRecorder, RecordOptions, RecordingChannel, RecordingMessage};

#[test]
fn record_convert_play_chain() {
    let dir = std::env::temp_dir().join(format!("xv_chain_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    // ---- 1. 录制：2 通道（模拟相机 + 状态），小 chunk 驱动滚动 ----
    let mcap = dir.join("rec.mcap");
    {
        let mut rec = McapRecorder::<std::fs::File>::start(
            &mcap,
            RecordOptions {
                chunk_target_bytes: 512,
                zstd_level: 3,
            },
        )
        .unwrap();
        rec.add_schema(1, "foxglove.RawImage", "protobuf", b"")
            .unwrap();
        rec.add_schema(2, "diag/Msg", "ros2msg", b"x").unwrap();
        rec.add_channel(RecordingChannel {
            id: 10,
            schema_id: 1,
            topic: "/cam/RawImage".into(),
            message_encoding: "protobuf".into(),
            track_id: 0,
        })
        .unwrap();
        rec.add_channel(RecordingChannel {
            id: 20,
            schema_id: 2,
            topic: "/diag".into(),
            message_encoding: "cdr".into(),
            track_id: 0,
        })
        .unwrap();
        let t0: u64 = 1_700_000_000_000_000_000;
        // 相机 10 帧（480x270 yuv420 = 194KB/帧 -> 独占轨码率），状态 50 条
        for i in 0..10u64 {
            // 构造 RawImage protobuf（field 2/3 fixed32 宽高，4 编码，5 step，6 data）
            let (w, h) = (480u32, 270u32);
            let frame = vec![0x80u8; (w * h * 3 / 2) as usize];
            let mut pb = Vec::new();
            pb.push(21);
            pb.extend_from_slice(&w.to_le_bytes());
            pb.push(29);
            pb.extend_from_slice(&h.to_le_bytes());
            pb.push(34);
            pb.push(7);
            pb.extend_from_slice(b"yuv420p");
            pb.push(45);
            pb.extend_from_slice(&(w * 3 / 2).to_le_bytes());
            pb.push(50);
            let mut v = frame.len() as u64;
            loop {
                let mut b = (v & 0x7f) as u8;
                v >>= 7;
                if v != 0 {
                    b |= 0x80;
                }
                pb.push(b);
                if v == 0 {
                    break;
                }
            }
            pb.extend_from_slice(&frame);
            rec.record_message(RecordingMessage {
                channel_id: 10,
                sequence: i as u32,
                log_time_ns: t0 + i * 100_000_000,
                publish_time_ns: t0 + i * 100_000_000,
                data: pb,
            })
            .unwrap();
        }
        for i in 0..50u64 {
            rec.record_message(RecordingMessage {
                channel_id: 20,
                sequence: i as u32,
                log_time_ns: t0 + i * 20_000_000,
                publish_time_ns: t0 + i * 20_000_000,
                data: vec![0x5A; 128],
            })
            .unwrap();
        }
        rec.finish().unwrap();
    }

    // ---- 2. 转换（无转码路径；视频轨转码依赖 ffmpeg，此处验证结构化链路）----
    let out = dir.join("out.xvp");
    let stats = xv_convert::convert_mcap_to_xvp(
        &mcap,
        &out,
        &xv_convert::ConvertOptions {
            shell: xv_convert::Shell::Dir,
            ..Default::default()
        },
    )
    .unwrap();
    // 消息守恒：60（10 相机 + 50 状态；无转码时相机也按消息计）
    assert_eq!(stats.message_count, 60);

    // ---- 3. 播放器打开 + seek ----
    let mut player = xv_io::XvpPlayer::open_dir(&out).unwrap();
    assert_eq!(player.index.channels.len(), 2);
    let snap = player
        .seek(player.index.start_time_ns + 1_000_000_000)
        .unwrap();
    // 相机通道或状态通道至少其一有消息快照
    assert!(!snap.latest.is_empty());
    let cam_msg = snap.latest.get(&10);
    let diag_msg = snap.latest.get(&20);
    assert!(cam_msg.is_some() || diag_msg.is_some());

    // 全量消息走查守恒
    let total: u64 = player.index.blocks.iter().map(|b| b.message_count).sum();
    assert_eq!(total, 60);
    // 状态通道块可解码
    let state_track = player
        .index
        .tracks
        .iter()
        .find(|t| t.kind == xv_format::TrackKind::State)
        .expect("状态轨应存在");
    let msgs = player
        .block_messages(state_track.block_first as usize)
        .unwrap();
    assert!(!msgs.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}
