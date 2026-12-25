//! xv-mcap 集成测试：对着一份真实写出的 MCAP 文件读摘要、走消息流、拒绝坏文件。
//!
//! 默认读仓库里的合成录制 `tests/synth/fixtures/drive-1s.mcap`（`tests/synth/gen_drive.py --seconds 1
//! --cameras 1` 生成，mcap 的 Python 库写出：zstd 分块，protobuf / JSON / CDR 三种编码，带 statistics 段），
//! 数字核对到条。设了 `XV_TEST_MCAP` 就读那个文件——手头有任何录制都能拿它跑一遍——这时不核对
//! 具体数字，只核对「摘要、statistics 和消息流三者对得上」这类不变量。

use std::path::{Path, PathBuf};
use xv_mcap::*;

/// 读哪个文件，以及它是不是仓库里的那份（是才核对到条）。
fn recording() -> (PathBuf, bool) {
    match std::env::var_os("XV_TEST_MCAP") {
        Some(p) => (PathBuf::from(p), false),
        None => (
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/synth/fixtures/drive-1s.mcap"),
            true,
        ),
    }
}

#[test]
fn summary_matches_the_file() {
    let (path, fixture) = recording();
    let s = read_summary(&path).unwrap();
    assert!(!s.channels.is_empty());
    // 每个通道的 schema 都在（没有 schema 的 JSON 通道记 NO_SCHEMA 或共用一个空 schema）
    for c in &s.channels {
        assert!(
            c.schema_id == NO_SCHEMA || s.schemas.iter().any(|x| x.id == c.schema_id),
            "通道 {} 的 schema {} 不在摘要里",
            c.topic,
            c.schema_id
        );
    }
    let stats = s.statistics.expect("文件应带 statistics 段");
    assert_eq!(stats.channel_count as usize, s.channels.len());
    if !fixture {
        return;
    }
    assert_eq!(s.profile, "ros2");
    assert_eq!(s.library, "xvdata synth");
    assert_eq!(s.schemas.len(), 24);
    assert_eq!(s.channels.len(), 36);
    assert_eq!(stats.message_count, 331);
    assert_eq!(stats.chunk_count, 6);
    assert_eq!(stats.message_start_time, 1_700_000_000_000_000_000);
    assert_eq!(stats.message_end_time, 1_700_000_000_980_000_000);

    let cam = s
        .channels
        .iter()
        .find(|c| c.topic == "/sensors/cameras/front/raw_image")
        .unwrap();
    assert_eq!(cam.message_encoding, "protobuf");
    let schema = s.schemas.iter().find(|x| x.id == cam.schema_id).unwrap();
    assert_eq!(schema.name, "foxglove.RawImage");
    assert_eq!(schema.encoding, "protobuf");
    assert!(schema.data.starts_with(b"message RawImage"));
    let odom = s
        .channels
        .iter()
        .find(|c| c.topic == "/vehicle/odom")
        .unwrap();
    assert_eq!(odom.message_encoding, "cdr");
    let state = s
        .channels
        .iter()
        .find(|c| c.topic == "/vehicle/state")
        .unwrap();
    assert_eq!(state.message_encoding, "json");
}

#[test]
fn message_stream_agrees_with_statistics() {
    let (path, fixture) = recording();
    let stats = read_summary(&path)
        .unwrap()
        .statistics
        .expect("文件应带 statistics 段");

    // 全量走查：chunk 全部解压，条数与 statistics 守恒，最后一条的时间就是 statistics 的结束时间
    let mut count: u64 = 0;
    let mut last_log: u64 = 0;
    let mut bytes: u64 = 0;
    for msg in MessageStream::open(&path).unwrap() {
        let m = msg.unwrap();
        if fixture {
            assert!(
                m.log_time_ns >= last_log,
                "合成录制的消息按时间写出，log_time 必须单调不减"
            );
        }
        last_log = m.log_time_ns.max(last_log);
        bytes += m.data.len() as u64;
        count += 1;
    }
    assert_eq!(count, stats.message_count, "消息数必须与 statistics 守恒");
    assert_eq!(last_log, stats.message_end_time);
    assert!(bytes > 0);
    if fixture {
        // 15 帧 640x360 yuv420p 的相机消息（每帧 345 KB 左右）加上其余小消息
        assert!(bytes > 4_000_000, "总负载字节数异常偏小：{bytes}");
    }
}

#[test]
fn rejects_bad_magic() {
    let (path, _) = recording();
    // 取文件头 4 KB 并破坏 magic
    let mut data = std::fs::read(&path).unwrap();
    data.truncate(4096);
    data[0] = b'X';
    let tmp = std::env::temp_dir().join(format!("xv_mcap_bad_magic_{}.mcap", std::process::id()));
    std::fs::write(&tmp, &data).unwrap();
    assert!(matches!(
        read_summary(&tmp),
        Err(xv_format::FormatError::InvalidMagic)
    ));
    let _ = std::fs::remove_file(&tmp);
}
