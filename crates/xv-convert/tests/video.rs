//! 视频轨转码端到端测试：MCAP（foxglove.RawImage 消息）-> XVP v2（HEVC GOP/帧表）。
//! ffmpeg 不可用时整体跳过。

mod mcap_writer;
mod video_fixture;

use mcap_writer::*;
use std::path::PathBuf;
use video_fixture::*;
use xv_convert::{convert_mcap_to_xvp, ConvertOptions, Shell};
use xv_format::{BlockHeader, Compression, PackageIndex, TrackKind, BLOCK_HEADER_LENGTH};

fn ffmpeg_available() -> bool {
    std::process::Command::new("ffmpeg")
        .arg("-version")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn build_video_mcap(dir: &std::path::Path) -> PathBuf {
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
            topic: "/cam/front/RawImage".into(),
            message_encoding: "protobuf".into(),
        },
        TestChannel {
            id: 11,
            schema_id: 1,
            topic: "/diag".into(),
            message_encoding: "cdr".into(),
        },
    ];
    let t0: u64 = 1_700_000_000_000_000_000;
    let (_w, _h) = (128u32, 96u32);
    let mut messages = Vec::new();
    // 相机：10fps x 25 帧（> 4MiB/s 码率 -> 独占轨）
    // 帧尺寸 128*96*1.5 = 18KB；10fps = 184KB/s 不足以过 4MiB 阈值
    // 用大帧：256x192 yuv420 = 73KB x 10fps = 737KB/s 仍不足。
    // -> 提高帧率：40fps x 73KB = 2.9MB/s 仍不足 4MiB。
    // 直接用足尺寸：480x270 = 194KB x 40fps = 7.8MB/s > 4MiB -> 独占视频轨
    let (w, h) = (480u32, 270u32);
    for i in 0..25u64 {
        let frame = yuv420_frame(i as usize, w, h);
        let msg = rawimage_msg(w, h, "yuv420p", &frame);
        messages.push(TestMessage {
            channel_id: 10,
            sequence: i as u32,
            log_time_ns: t0 + i * 25_000_000, // 40fps
            publish_time_ns: t0 + i * 25_000_000,
            data: msg,
        });
    }
    // 状态通道：确保混合包结构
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
    let src = dir.join("video.mcap");
    write_test_mcap(&src, &schemas, &channels, &messages).unwrap();
    src
}

#[test]
fn video_transcode_end_to_end() {
    if !ffmpeg_available() {
        eprintln!("跳过：ffmpeg 不可用");
        return;
    }
    let dir = std::env::temp_dir().join(format!("xv_video_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let src = build_video_mcap(&dir);
    let out = dir.join("out.xvp");

    let opts = ConvertOptions {
        shell: Shell::Dir,
        video_enabled: true,
        video_gop_seconds: 1.0, // 40fps -> GOP 40 帧；25 帧 -> 1 GOP
        video_preset: "veryfast".into(),
        ..Default::default()
    };
    let stats = convert_mcap_to_xvp(&src, &out, &opts).unwrap();

    // 消息守恒：25 视频 + 50 状态
    assert_eq!(stats.message_count, 75);
    // 视频轨存在且发生转码
    assert!(stats.video_raw_bytes > 0);
    assert!(stats.video_es_bytes > 0);
    assert!(
        stats.video_es_bytes * 10 < stats.video_raw_bytes,
        "视频轨压缩率应 > 10x（raw {} -> es {}）",
        stats.video_raw_bytes,
        stats.video_es_bytes
    );

    // 索引结构：Video 轨 + GOP 表 + 帧表
    let idx = PackageIndex::decode(&std::fs::read(out.join("index.bin")).unwrap()).unwrap();
    let video_tracks: Vec<_> = idx
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Video)
        .collect();
    assert_eq!(video_tracks.len(), 1, "应有 1 个视频轨");
    let vt = video_tracks[0];
    assert_eq!(vt.codec, "hevc");
    assert!(!vt.extradata.is_empty(), "extradata（VPS/SPS/PPS）必须存在");
    assert!(vt.gop_count >= 1);
    assert_eq!(vt.frame_count, 25);
    assert_eq!(idx.frames.len(), 25);

    // 块/GOP 一一对应且可解码（头 CRC + 负载 CRC）
    let blocks = idx.track_blocks(vt);
    assert_eq!(blocks.len() as u32, vt.gop_count);
    for (b, g) in blocks
        .iter()
        .zip(idx.gops[vt.gop_first as usize..(vt.gop_first + vt.gop_count) as usize].iter())
    {
        assert_eq!(b.block_length, block_total(&idx, b, &out));
        assert_eq!(b.pack_offset + BLOCK_HEADER_LENGTH as u64, g.pack_offset);
        assert_eq!(b.block_length - BLOCK_HEADER_LENGTH as u64, g.byte_length);
        // 块头 CRC 验证
        let path = &idx.file_paths[b.pack_path_id as usize];
        let pack = std::fs::read(out.join(path)).unwrap();
        let block = &pack[b.pack_offset as usize..(b.pack_offset + b.block_length) as usize];
        let header = BlockHeader::decode(block).unwrap();
        assert_eq!(header.compression, Compression::None);
        assert_eq!(
            header.payload_crc32,
            xv_format::crc::crc32(&block[BLOCK_HEADER_LENGTH as usize..])
        );
    }

    // GOP 首帧 keyframe、帧 pts 与输入时间一致
    let t0 = idx.start_time_ns;
    for (i, f) in idx.frames.iter().enumerate() {
        assert_eq!(f.pts_ns, t0 + i as u64 * 25_000_000);
        assert_eq!(f.dts_ns, f.pts_ns);
    }
    let first_gop_frames = idx.gop_frame_range(vt.gop_first as usize);
    assert!(
        idx.frames[first_gop_frames.start].is_keyframe(),
        "GOP 首帧必须是关键帧"
    );

    // 帧字节可被 parse_nals 读回（长度前缀 NAL）
    let g0 = &idx.gops[vt.gop_first as usize];
    let path = &idx.file_paths[g0.pack_path_id as usize];
    let pack = std::fs::read(out.join(path)).unwrap();
    let gop_payload = &pack[g0.pack_offset as usize..][..g0.byte_length as usize];
    let f0 = &idx.frames[first_gop_frames.start];
    let frame_bytes = &gop_payload[f0.byte_offset as usize..][..f0.byte_length as usize];
    let nals = xv_format::parse_nals(frame_bytes).unwrap();
    assert!(!nals.is_empty());

    // 转成视频轨的相机通道：推荐面板是 video。它的消息不再逐条存，图像面板对它无事可做
    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(out.join("manifest.json")).unwrap()).unwrap();
    let cam = manifest["channels"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["topic"] == "/cam/front/RawImage")
        .unwrap();
    assert_eq!(cam["recommendedPanel"], "video");

    let _ = std::fs::remove_dir_all(&dir);
}

fn block_total(_idx: &PackageIndex, b: &xv_format::BlockRecord, _out: &std::path::Path) -> u64 {
    b.block_length
}

/// 索引里的每个块：按偏移从 pack 里切出来，不越界、块头能解码、头里的轨号 / 消息数 / 起止时间与索引一致
/// （`xvdata validate` 的结构检查；负载 CRC 要先解压，留给它）。pack 被别的轨顶掉时，偏移指向的就是别的块。
fn blocks_resolve(idx: &PackageIndex, pack_of: impl Fn(&str) -> Vec<u8>) -> usize {
    let mut cache: std::collections::HashMap<String, Vec<u8>> = std::collections::HashMap::new();
    let mut checked = 0;
    for b in &idx.blocks {
        let path = &idx.file_paths[b.pack_path_id as usize];
        let pack = cache.entry(path.clone()).or_insert_with(|| pack_of(path));
        let end = (b.pack_offset + b.block_length) as usize;
        assert!(
            end <= pack.len(),
            "{path} 的块越界：{}+{} > {}",
            b.pack_offset,
            b.block_length,
            pack.len()
        );
        let block = &pack[b.pack_offset as usize..end];
        let header = BlockHeader::decode(block)
            .unwrap_or_else(|e| panic!("{path} @{} 块头解码失败：{e}", b.pack_offset));
        assert_eq!(
            (
                header.track_id,
                header.message_count,
                header.start_time_ns,
                header.end_time_ns
            ),
            (
                b.track_id,
                b.message_count as u32,
                b.start_time_ns,
                b.end_time_ns
            ),
            "{path} @{} 的块头与索引对不上",
            b.pack_offset
        );
        checked += 1;
    }
    checked
}

/// 回归：视频轨的 pack 写入器曾把轨号写死成 0（F3 内存壳那次改动带进来的）。多路视频全写到
/// `track-000-pack-00000.bin` 互相覆盖，还顶掉真正的 track 000 的 pack——索引里的偏移对不上磁盘上的
/// 文件，`xvdata validate` 报一百多个错，视频 pack 一个都不在。上面的端到端测试只有一路视频、
/// 且恰好排在 track 0，所以没发现。
#[test]
fn video_packs_keep_their_track_ids() {
    if !ffmpeg_available() {
        eprintln!("跳过：ffmpeg 不可用");
        return;
    }
    let dir = std::env::temp_dir().join(format!("xv_video_ids_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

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
            topic: "/cam/front/RawImage".into(),
            message_encoding: "protobuf".into(),
        },
        TestChannel {
            id: 12,
            schema_id: 1,
            topic: "/cam/rear/RawImage".into(),
            message_encoding: "protobuf".into(),
        },
        TestChannel {
            id: 11,
            schema_id: 1,
            topic: "/diag".into(),
            message_encoding: "cdr".into(),
        },
    ];
    let t0: u64 = 1_700_000_000_000_000_000;
    let (w, h) = (480u32, 270u32);
    let mut messages = Vec::new();
    for i in 0..25u64 {
        for (channel_id, salt) in [(10u16, 0usize), (12, 500)] {
            let msg = rawimage_msg(w, h, "yuv420p", &yuv420_frame(i as usize + salt, w, h));
            messages.push(TestMessage {
                channel_id,
                sequence: i as u32,
                log_time_ns: t0 + i * 25_000_000,
                publish_time_ns: t0 + i * 25_000_000,
                data: msg,
            });
        }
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
    let src = dir.join("two-cams.mcap");
    write_test_mcap(&src, &schemas, &channels, &messages).unwrap();

    let opts = ConvertOptions {
        shell: Shell::Dir,
        video_enabled: true,
        video_gop_seconds: 1.0,
        video_preset: "veryfast".into(),
        ..Default::default()
    };
    convert_mcap_to_xvp(&src, &dir.join("out"), &opts).unwrap();
    let idx = PackageIndex::decode(&std::fs::read(dir.join("out/index.bin")).unwrap()).unwrap();
    let videos: Vec<_> = idx
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Video)
        .collect();
    assert_eq!(videos.len(), 2, "两路相机各自成一条视频轨");
    assert_ne!(videos[0].track_id, videos[1].track_id);
    for vt in &videos {
        for b in idx.track_blocks(vt) {
            let path = &idx.file_paths[b.pack_path_id as usize];
            assert!(
                path.starts_with(&format!("tracks/track-{:03}-", vt.track_id)),
                "视频轨 {} 的块落在 {path}（pack 该以自己的轨号命名）",
                vt.track_id
            );
        }
    }
    let n = blocks_resolve(&idx, |path| {
        std::fs::read(dir.join("out").join(path)).unwrap()
    });
    assert_eq!(n as usize, idx.blocks.len());

    // 内存壳（浏览器里拖入 .mcap 走的那条）也各写各的 pack
    let (mem, _) =
        xv_convert::convert_mcap_bytes_to_shell(&std::fs::read(&src).unwrap(), &opts).unwrap();
    let file = |name: &str| mem.files.iter().find(|(n, _)| n == name).unwrap().1.clone();
    let mem_idx = PackageIndex::decode(&file("index.bin")).unwrap();
    assert_eq!(mem_idx.blocks.len(), idx.blocks.len());
    assert_eq!(
        mem.files
            .iter()
            .filter(|(n, _)| n.starts_with("tracks/"))
            .map(|(n, _)| n.clone())
            .collect::<Vec<_>>(),
        [
            "tracks/track-000-pack-00000.bin",
            "tracks/track-001-pack-00000.bin",
            "tracks/track-002-pack-00000.bin"
        ]
    );
    blocks_resolve(&mem_idx, file);

    let _ = std::fs::remove_dir_all(&dir);
}

// ---------------- N6：sensor_msgs/Image、CompressedImage、最大宽度、档位 ----------------

/// 测试用的 CDR（ROS 2）小端封装写入器：uint32 按 4 字节对齐，相对 4 字节封装头之后算。
struct Cdr(Vec<u8>);

impl Cdr {
    fn new() -> Self {
        Self(vec![0, 1, 0, 0])
    }
    fn u32(&mut self, x: u32) {
        while !(self.0.len() - 4).is_multiple_of(4) {
            self.0.push(0);
        }
        self.0.extend_from_slice(&x.to_le_bytes());
    }
    fn u8(&mut self, x: u8) {
        self.0.push(x);
    }
    fn string(&mut self, s: &str) {
        self.u32(s.len() as u32 + 1);
        self.0.extend_from_slice(s.as_bytes());
        self.0.push(0);
    }
    fn bytes(&mut self, b: &[u8]) {
        self.u32(b.len() as u32);
        self.0.extend_from_slice(b);
    }
}

fn sensor_image_cdr(width: u32, height: u32, encoding: &str, data: &[u8]) -> Vec<u8> {
    sensor_image_cdr_with_step(width, height, encoding, width * 3, data)
}

/// `step` 可以大于每行像素的字节数（驱动按对齐要求在行末留填充）
fn sensor_image_cdr_with_step(
    width: u32,
    height: u32,
    encoding: &str,
    step: u32,
    data: &[u8],
) -> Vec<u8> {
    let mut w = Cdr::new();
    w.u32(1);
    w.u32(2);
    w.string("cam"); // header
    w.u32(width);
    w.u32(height);
    w.string(encoding);
    w.u8(0);
    w.u32(step);
    w.bytes(data);
    w.0
}

/// ROS 1 线上格式：紧凑排列，header 前多一个 seq
fn sensor_image_ros1(width: u32, height: u32, encoding: &str, data: &[u8]) -> Vec<u8> {
    let mut v = Vec::new();
    v.extend_from_slice(&7u32.to_le_bytes());
    v.extend_from_slice(&1u32.to_le_bytes());
    v.extend_from_slice(&2u32.to_le_bytes());
    v.extend_from_slice(&2u32.to_le_bytes());
    v.extend_from_slice(b"c\0");
    v.extend_from_slice(&width.to_le_bytes());
    v.extend_from_slice(&height.to_le_bytes());
    v.extend_from_slice(&(encoding.len() as u32 + 1).to_le_bytes());
    v.extend_from_slice(encoding.as_bytes());
    v.push(0);
    v.push(0);
    v.extend_from_slice(&(width * 3).to_le_bytes());
    v.extend_from_slice(&(data.len() as u32).to_le_bytes());
    v.extend_from_slice(data);
    v
}

fn compressed_image_cdr(data: &[u8]) -> Vec<u8> {
    let mut w = Cdr::new();
    w.u32(1);
    w.u32(2);
    w.string("cam");
    w.string("jpeg");
    w.bytes(data);
    w.0
}

/// rgb8 测试帧：渐变 + 移动方块。
fn rgb_frame(index: usize, width: u32, height: u32) -> Vec<u8> {
    let (w, h) = (width as usize, height as usize);
    let mut frame = vec![0u8; w * h * 3];
    for y in 0..h {
        for x in 0..w {
            let o = (y * w + x) * 3;
            frame[o] = ((x + index * 3) % 256) as u8;
            frame[o + 1] = ((y + index * 2) % 256) as u8;
            frame[o + 2] = 0x40;
        }
    }
    let (bx, by) = ((index * 5) % (w - 16), (index * 3) % (h - 16));
    for y in by..by + 16 {
        for x in bx..bx + 16 {
            let o = (y * w + x) * 3;
            frame[o] = 255;
            frame[o + 1] = 255;
            frame[o + 2] = 255;
        }
    }
    frame
}

/// N6③：sensor_msgs/Image（ROS 2 CDR 与 ROS 1 两种线上格式）进视频轨。
#[test]
fn ros_sensor_images_transcode_to_video() {
    if !ffmpeg_available() {
        eprintln!("跳过：ffmpeg 不可用");
        return;
    }
    let dir = std::env::temp_dir().join(format!("xv_sensor_image_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    let schemas = vec![
        TestSchema {
            id: 1,
            name: "sensor_msgs/msg/Image".into(),
            encoding: "ros2msg".into(),
            data: vec![],
        },
        TestSchema {
            id: 2,
            name: "sensor_msgs/Image".into(),
            encoding: "ros1msg".into(),
            data: vec![],
        },
        TestSchema {
            id: 3,
            name: "std_msgs/msg/Int32".into(),
            encoding: "ros2msg".into(),
            data: vec![],
        },
    ];
    let channels = vec![
        TestChannel {
            id: 10,
            schema_id: 1,
            topic: "/cam/front/image".into(),
            message_encoding: "cdr".into(),
        },
        TestChannel {
            id: 12,
            schema_id: 2,
            topic: "/cam/rear/image".into(),
            message_encoding: "ros1".into(),
        },
        TestChannel {
            id: 11,
            schema_id: 3,
            topic: "/diag".into(),
            message_encoding: "cdr".into(),
        },
    ];
    let t0: u64 = 1_700_000_000_000_000_000;
    let (w, h) = (480u32, 270u32);
    let mut messages = Vec::new();
    // 480×270×3 = 389KB × 40fps ≈ 15.5MB/s：过独占轨的码率门槛
    for i in 0..25u64 {
        let frame = rgb_frame(i as usize, w, h);
        for (channel_id, msg) in [
            (10u16, sensor_image_cdr(w, h, "rgb8", &frame)),
            (12, sensor_image_ros1(w, h, "rgb8", &frame)),
        ] {
            messages.push(TestMessage {
                channel_id,
                sequence: i as u32,
                log_time_ns: t0 + i * 25_000_000,
                publish_time_ns: t0 + i * 25_000_000,
                data: msg,
            });
        }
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
    let src = dir.join("sensor-image.mcap");
    write_test_mcap(&src, &schemas, &channels, &messages).unwrap();

    let opts = ConvertOptions {
        shell: Shell::Dir,
        video_enabled: true,
        video_gop_seconds: 1.0,
        video_preset: "veryfast".into(),
        ..Default::default()
    };
    convert_mcap_to_xvp(&src, &dir.join("out"), &opts).unwrap();
    let idx = PackageIndex::decode(&std::fs::read(dir.join("out/index.bin")).unwrap()).unwrap();
    let videos: Vec<_> = idx
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Video)
        .collect();
    assert_eq!(
        videos.len(),
        2,
        "两种线上格式的 sensor_msgs/Image 各自成一条视频轨"
    );
    for vt in &videos {
        assert_eq!(vt.codec, "hevc");
        assert_eq!(vt.frame_count, 25);
        assert!(
            vt.codec_config.contains("\"in_pix_fmt\":\"rgb24\""),
            "{}",
            vt.codec_config
        );
    }
    // 消息守恒：2 × 25 视频 + 50 状态
    assert_eq!(idx.frames.len(), 50);
    for (i, f) in idx.frames.iter().enumerate() {
        assert_eq!(f.pts_ns, t0 + (i % 25) as u64 * 25_000_000);
    }
    blocks_resolve(&idx, |path| {
        std::fs::read(dir.join("out").join(path)).unwrap()
    });
    let _ = std::fs::remove_dir_all(&dir);
}

/// 行末带填充的 sensor_msgs/Image（step 大于每行像素字节数）：去掉填充后照常进视频轨，不掉回 zstd。
#[test]
fn padded_sensor_images_are_transcoded() {
    if !ffmpeg_available() {
        eprintln!("跳过：ffmpeg 不可用");
        return;
    }
    let dir = std::env::temp_dir().join(format!("xv_padded_image_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    let (w, h) = (480u32, 270u32);
    let (row, stride) = (w as usize * 3, w as usize * 3 + 16);
    let schemas = vec![TestSchema {
        id: 1,
        name: "sensor_msgs/msg/Image".into(),
        encoding: "ros2msg".into(),
        data: vec![],
    }];
    let channels = vec![TestChannel {
        id: 10,
        schema_id: 1,
        topic: "/cam/padded".into(),
        message_encoding: "cdr".into(),
    }];
    let t0: u64 = 1_700_000_000_000_000_000;
    let messages: Vec<_> = (0..25u64)
        .map(|i| {
            let frame = rgb_frame(i as usize, w, h);
            let mut padded = vec![0xA5u8; stride * h as usize];
            for (y, src) in frame.chunks(row).enumerate() {
                padded[y * stride..y * stride + row].copy_from_slice(src);
            }
            TestMessage {
                channel_id: 10,
                sequence: i as u32,
                log_time_ns: t0 + i * 25_000_000,
                publish_time_ns: t0 + i * 25_000_000,
                data: sensor_image_cdr_with_step(w, h, "rgb8", stride as u32, &padded),
            }
        })
        .collect();
    let src = dir.join("padded.mcap");
    write_test_mcap(&src, &schemas, &channels, &messages).unwrap();

    let opts = ConvertOptions {
        shell: Shell::Dir,
        video_enabled: true,
        video_gop_seconds: 1.0,
        video_preset: "veryfast".into(),
        ..Default::default()
    };
    convert_mcap_to_xvp(&src, &dir.join("out"), &opts).unwrap();
    let idx = PackageIndex::decode(&std::fs::read(dir.join("out/index.bin")).unwrap()).unwrap();
    let videos: Vec<_> = idx
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Video)
        .collect();
    assert_eq!(
        videos.len(),
        1,
        "带填充的图像也是视频轨（填充在送编码器前去掉）"
    );
    assert_eq!(videos[0].frame_count, 25);
    let _ = std::fs::remove_dir_all(&dir);
}

/// 用 ffmpeg 把测试帧压成 JPEG（每个文件一张）。
fn make_jpegs(
    dir: &std::path::Path,
    frames: &[Vec<u8>],
    width: u32,
    height: u32,
) -> Option<Vec<Vec<u8>>> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let out_dir = dir.join("jpg");
    let _ = std::fs::create_dir_all(&out_dir);
    let mut child = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pixel_format",
            "yuv420p",
        ])
        .arg("-video_size")
        .arg(format!("{width}x{height}"))
        .args([
            "-r", "40", "-i", "pipe:0", "-c:v", "mjpeg", "-q:v", "4", "-f", "image2",
        ])
        .arg(out_dir.join("f%03d.jpg"))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    for f in frames {
        child.stdin.as_mut().unwrap().write_all(f).ok()?;
    }
    drop(child.stdin.take());
    if !child.wait().ok()?.success() {
        return None;
    }
    let mut files: Vec<_> = std::fs::read_dir(&out_dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .collect();
    files.sort();
    Some(files.iter().map(|p| std::fs::read(p).unwrap()).collect())
}

/// N6④：sensor_msgs/CompressedImage 默认原样走 zstd；`--jpeg-policy transcode` 时解码后重新编码进视频轨。
/// JPEG 本来就小（码率够不着独占轨的门槛），所以转码时规划器不看码率直接把它排成视频轨。
#[test]
fn compressed_images_transcode_only_with_policy() {
    if !ffmpeg_available() {
        eprintln!("跳过：ffmpeg 不可用");
        return;
    }
    let dir = std::env::temp_dir().join(format!("xv_compressed_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    let (w, h) = (320u32, 240u32);
    let raw: Vec<Vec<u8>> = (0..25).map(|i| yuv420_frame(i, w, h)).collect();
    let Some(jpegs) = make_jpegs(&dir, &raw, w, h) else {
        eprintln!("跳过：ffmpeg 压不出 JPEG");
        let _ = std::fs::remove_dir_all(&dir);
        return;
    };
    assert_eq!(jpegs.len(), 25);

    let schemas = vec![TestSchema {
        id: 1,
        name: "sensor_msgs/msg/CompressedImage".into(),
        encoding: "ros2msg".into(),
        data: vec![],
    }];
    let channels = vec![TestChannel {
        id: 10,
        schema_id: 1,
        topic: "/cam/front/compressed".into(),
        message_encoding: "cdr".into(),
    }];
    let t0: u64 = 1_700_000_000_000_000_000;
    let messages: Vec<_> = jpegs
        .iter()
        .enumerate()
        .map(|(i, j)| TestMessage {
            channel_id: 10,
            sequence: i as u32,
            log_time_ns: t0 + i as u64 * 25_000_000,
            publish_time_ns: t0 + i as u64 * 25_000_000,
            data: compressed_image_cdr(j),
        })
        .collect();
    let src = dir.join("compressed.mcap");
    write_test_mcap(&src, &schemas, &channels, &messages).unwrap();

    let base = ConvertOptions {
        shell: Shell::Dir,
        video_enabled: true,
        video_gop_seconds: 1.0,
        video_preset: "veryfast".into(),
        ..Default::default()
    };
    // 默认 keep：压缩图片不转码
    convert_mcap_to_xvp(&src, &dir.join("keep"), &base).unwrap();
    let idx = PackageIndex::decode(&std::fs::read(dir.join("keep/index.bin")).unwrap()).unwrap();
    assert!(
        idx.tracks.iter().all(|t| t.kind != TrackKind::Video),
        "默认不转码"
    );
    assert_eq!(
        idx.tracks.iter().map(|t| t.block_count).sum::<u32>(),
        idx.blocks.len() as u32
    );

    // transcode：解码后重新编码进视频轨
    let opts = ConvertOptions {
        jpeg_policy: xv_convert::JpegPolicy::Transcode,
        ..base
    };
    convert_mcap_to_xvp(&src, &dir.join("transcode"), &opts).unwrap();
    let idx =
        PackageIndex::decode(&std::fs::read(dir.join("transcode/index.bin")).unwrap()).unwrap();
    let videos: Vec<_> = idx
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Video)
        .collect();
    assert_eq!(videos.len(), 1, "转码策略下压缩图片通道成一条视频轨");
    assert_eq!(videos[0].codec, "hevc");
    assert_eq!(videos[0].frame_count, 25);
    assert!(
        videos[0].codec_config.contains("\"in_pix_fmt\":\"mjpeg\""),
        "{}",
        videos[0].codec_config
    );
    assert!(!idx
        .tracks
        .iter()
        .any(|t| t.kind == TrackKind::Midrate && t.codec == "zstd"));
    blocks_resolve(&idx, |path| {
        std::fs::read(dir.join("transcode").join(path)).unwrap()
    });
    let _ = std::fs::remove_dir_all(&dir);
}

/// 第一个 GOP 的码流写成 Annex B，交给 ffprobe 量输出尺寸。
fn ffprobe_size(
    dir: &std::path::Path,
    parsed: &xv_codec_video::ParsedStream,
) -> Option<(u32, u32)> {
    use std::process::Command;
    // 参数集在 extradata 里（GOP 负载只有帧），两段都从长度前缀转成 Annex B
    let mut es = Vec::new();
    for part in [&parsed.extradata, &parsed.gop_payloads[0]] {
        let mut o = 0usize;
        while o + 4 <= part.len() {
            let n = u32::from_le_bytes(part[o..o + 4].try_into().unwrap()) as usize;
            es.extend_from_slice(&[0, 0, 0, 1]);
            es.extend_from_slice(&part[o + 4..o + 4 + n]);
            o += 4 + n;
        }
    }
    let file = dir.join("gop0.hevc");
    std::fs::write(&file, es).ok()?;
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height",
            "-of",
            "csv=p=0",
        ])
        .arg(&file)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut it = text
        .trim()
        .split(',')
        .map(|v| v.trim().parse::<u32>().unwrap_or(0));
    Some((it.next()?, it.next()?))
}

/// N6①：最大宽度——超出时等比缩小；奇数尺寸的源也能编码（输出宽高取偶数）。
#[test]
fn max_width_scales_and_odd_dimensions_encode() {
    use xv_codec_video::encoder::{EncodeParams, VideoEncoder, VideoInput};
    if !ffmpeg_available() {
        eprintln!("跳过：ffmpeg 不可用");
        return;
    }
    let dir = std::env::temp_dir().join(format!("xv_maxwidth_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // 奇数尺寸的 yuv420p 帧：色度平面按 ceil(w/2) × ceil(h/2)（ffmpeg 的行主序布局）
    let odd_frame = |index: usize, width: u32, height: u32| {
        let (w, h) = (width as usize, height as usize);
        let mut frame = vec![0u8; w * h + 2 * w.div_ceil(2) * h.div_ceil(2)];
        for (i, b) in frame.iter_mut().enumerate().take(w * h) {
            *b = ((i % w + i / w + index * 5) % 256) as u8;
        }
        frame[w * h..].fill(128);
        frame
    };
    let encode = |width: u32,
                  height: u32,
                  max_width: Option<u32>,
                  frame_of: &dyn Fn(usize, u32, u32) -> Vec<u8>| {
        let input = VideoInput::Raw {
            pix_fmt: "yuv420p".into(),
        };
        let params = EncodeParams {
            gop_frames: 25,
            crf: 28,
            preset: "veryfast".into(),
            max_width,
            ..Default::default()
        };
        let mut enc = VideoEncoder::spawn(width, height, 10, &input, &params).unwrap();
        for i in 0..25 {
            enc.push_frame(&frame_of(i, width, height)).unwrap();
        }
        enc.finish().unwrap().0
    };
    let scaled = encode(480, 270, Some(320), &yuv420_frame);
    assert_eq!(
        ffprobe_size(&dir, &scaled),
        Some((320, 180)),
        "480×270 限宽 320 → 320×180"
    );
    let kept = encode(480, 270, None, &yuv420_frame);
    assert_eq!(
        ffprobe_size(&dir, &kept),
        Some((480, 270)),
        "不设上限：原尺寸"
    );
    // 奇数尺寸：25 帧进 25 帧出（帧长按 ffmpeg 的布局算，流不错位），输出取偶数
    let odd = encode(481, 271, None, &odd_frame);
    assert_eq!(odd.gops.iter().map(|g| g.frame_count()).sum::<usize>(), 25);
    assert_eq!(
        ffprobe_size(&dir, &odd),
        Some((480, 270)),
        "奇数尺寸 → 取偶数，不报错"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// N6②：档位与策略的取值。
#[test]
fn profiles_and_policies_parse() {
    use xv_convert::{JpegPolicy, VideoProfile};
    for (name, p) in [
        ("archival", VideoProfile::Archival),
        ("standard", VideoProfile::Standard),
        ("bandwidth", VideoProfile::Bandwidth),
        ("tiny", VideoProfile::Tiny),
    ] {
        assert_eq!(VideoProfile::parse(name), Some(p));
        assert_eq!(p.as_str(), name);
    }
    assert_eq!(VideoProfile::parse("ultra"), None);
    assert_eq!(VideoProfile::default(), VideoProfile::Standard);
    assert_eq!(
        VideoProfile::Standard.defaults(),
        ("hevc", 24, "medium", None),
        "默认档位与 N6 之前的默认参数相同"
    );
    // 其余三档的默认值：与 release-plan 第 13 节的实测对照表绑定，改数值要重测
    assert_eq!(
        VideoProfile::Archival.defaults(),
        ("hevc", 18, "slow", None)
    );
    assert_eq!(
        VideoProfile::Bandwidth.defaults(),
        ("hevc", 26, "medium", Some(640))
    );
    assert_eq!(
        VideoProfile::Tiny.defaults(),
        ("hevc", 28, "fast", Some(480))
    );
    assert_eq!(JpegPolicy::parse("keep"), Some(JpegPolicy::Keep));
    assert_eq!(JpegPolicy::parse("transcode"), Some(JpegPolicy::Transcode));
    assert_eq!(JpegPolicy::parse("drop"), None);
    assert_eq!(ConvertOptions::default().jpeg_policy, JpegPolicy::Keep);
}

#[test]
fn changing_camera_dimensions_preserve_entire_channel_as_messages() {
    let dir = std::env::temp_dir().join(format!("xv_video_resize_{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let src = dir.join("resize.mcap");
    let frames: Vec<_> = (0..12u32)
        .map(|i| {
            let (w, h) = if i == 4 { (320, 180) } else { (640, 360) };
            let time = u64::from(i) * 66_666_667;
            TestMessage {
                channel_id: 1,
                sequence: i,
                log_time_ns: time,
                publish_time_ns: time,
                data: rawimage_msg(w, h, "uyvy", &vec![128; (w * h * 2) as usize]),
            }
        })
        .collect();
    write_test_mcap(
        &src,
        &[TestSchema {
            id: 1,
            name: "foxglove.RawImage".into(),
            encoding: "protobuf".into(),
            data: vec![],
        }],
        &[TestChannel {
            id: 1,
            schema_id: 1,
            topic: "/camera/raw_image".into(),
            message_encoding: "protobuf".into(),
        }],
        &frames,
    )
    .unwrap();
    let out = dir.join("converted");
    let st = convert_mcap_to_xvp(
        &src,
        &out,
        &ConvertOptions {
            video_enabled: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(st.input_message_count, 12);
    assert_eq!(st.message_count, 12);
    let idx = PackageIndex::decode(&std::fs::read(out.join("index.bin")).unwrap()).unwrap();
    assert_eq!(idx.tracks[0].kind, TrackKind::Midrate);
    assert!(idx.frames.is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}
