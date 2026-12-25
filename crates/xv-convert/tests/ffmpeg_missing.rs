//! ffmpeg 起不来时转换要报错，不能打一行警告就回退成 zstd、还算成功（安装包不捆绑 ffmpeg）。
//! 单独一个测试文件：它要改「ffmpeg 在哪」那个全局量，不能和真用 ffmpeg 的测试跑在一个进程里。

mod mcap_writer;
mod video_fixture;

use mcap_writer::*;
use std::path::{Path, PathBuf};
use video_fixture::*;
use xv_convert::{convert_mcap_to_xvp, set_ffmpeg_program, ConvertOptions, Shell};

/// 一路相机（480x270 yuv420，40fps——码率过 4MiB/s 才单独成视频轨）加一路状态。
fn build_camera_mcap(dir: &Path) -> PathBuf {
    let schemas = vec![TestSchema {
        id: 1,
        name: "foxglove.RawImage".into(),
        encoding: "protobuf".into(),
        data: vec![],
    }];
    let channels = vec![
        TestChannel {
            id: 10,
            schema_id: 1,
            topic: "/camera/front".into(),
            message_encoding: "protobuf".into(),
        },
        TestChannel {
            id: 11,
            schema_id: 1,
            topic: "/vehicle/state".into(),
            message_encoding: "cdr".into(),
        },
    ];
    let t0: u64 = 1_700_000_000_000_000_000;
    let (w, h) = (480u32, 270u32);
    let mut messages = Vec::new();
    for i in 0..25u64 {
        let msg = rawimage_msg(w, h, "yuv420p", &yuv420_frame(i as usize, w, h));
        messages.push(TestMessage {
            channel_id: 10,
            sequence: i as u32,
            log_time_ns: t0 + i * 25_000_000,
            publish_time_ns: t0 + i * 25_000_000,
            data: msg,
        });
    }
    for i in 0..50u64 {
        messages.push(TestMessage {
            channel_id: 11,
            sequence: i as u32,
            log_time_ns: t0 + i * 10_000_000,
            publish_time_ns: t0 + i * 10_000_000,
            data: vec![0x11; 512],
        });
    }
    messages.sort_by_key(|m| m.log_time_ns);
    let src = dir.join("camera.mcap");
    write_test_mcap(&src, &schemas, &channels, &messages).unwrap();
    src
}

#[test]
fn ffmpeg_that_cannot_start_fails_the_conversion() {
    let dir = std::env::temp_dir().join(format!("xv_ffmpeg_missing_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let src = build_camera_mcap(&dir);
    let out = dir.join("out.xvp");
    set_ffmpeg_program("/nonexistent/xvdata-ffmpeg");

    let video = ConvertOptions {
        shell: Shell::Dir,
        video_enabled: true,
        video_preset: "veryfast".into(),
        ..Default::default()
    };
    let err = convert_mcap_to_xvp(&src, &out, &video)
        .expect_err("ffmpeg 起不来，要视频的转换不能算成功")
        .to_string();
    assert!(err.contains("/nonexistent/xvdata-ffmpeg"), "{err}");
    assert!(
        err.contains("XV_FFMPEG") && err.contains("--ffmpeg"),
        "{err}"
    );
    // 失败不留半成品
    assert!(
        !out.with_extension("xvp.building").exists(),
        "staging 目录没清"
    );
    assert!(!out.exists());

    // 不转视频就用不到 ffmpeg：同一个路径设着，照常能转
    let plain = ConvertOptions::default();
    let stats = convert_mcap_to_xvp(&src, &dir.join("plain.xvp"), &plain).unwrap();
    assert_eq!(stats.message_count, 75);
    assert_eq!(stats.video_es_bytes, 0);

    set_ffmpeg_program("");
    let _ = std::fs::remove_dir_all(&dir);
}
