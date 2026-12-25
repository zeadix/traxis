//! 规范黄金向量（golden vectors）的权威构造器。
//!
//! `format/golden/` 中的字节文件由 `examples/gen_golden.rs` 用本模块生成，
//! `tests/golden.rs` 断言当前编码器输出与已提交文件逐字节一致。
//! **任何导致向量变化的改动都是规范变更**：必须显式重新生成向量，
//! 并在 docs/format-spec.md 的变更记录表中登记。

use crate::index::*;
use crate::pack::PackWriter;
use crate::types::*;
use crate::{BlockBuilder, MessageRecord, VideoBlockBuilder};

pub const GOLDEN_VERSION_NOTE: &str = "XVP v2 golden vectors rev1";

/// 黄金向量包：1 视频轨（2 GOP / 4 帧）+ 1 state 轨（2 块 / 6 消息）+ 1 字典。
pub struct GoldenPackage {
    pub index: PackageIndex,
    pub index_bytes: Vec<u8>,
    /// 文件路径 -> 内容（packs 与 dict 文件）。
    pub files: Vec<(String, Vec<u8>)>,
    /// state 轨第 1 块的原始字节（块级黄金向量）。
    pub state_block: Vec<u8>,
    /// 视频轨 GOP 0 的块字节。
    pub video_block: Vec<u8>,
}

pub fn golden_package() -> GoldenPackage {
    const T0: u64 = 1_700_000_000_000_000_000; // 2023-11-14T22:13:20Z

    // ---- 视频轨（track 0）：1 块含 2 GOP，每 GOP 2 帧 ----
    let mut video = VideoBlockBuilder::new(0);
    let idr = [0x26u8, 0x01, 0xAF, 0x10, 0x00, 0x00, 0x03, 0x00, 0x01];
    let sei = [0x06u8, 0x05, 0x01, 0xFF, 0x80];
    let pframe = [0x02u8, 0x01, 0xD0, 0x10];
    // GOP 0：IDR（含 SEI 两个 NAL）+ P
    video.push_frame(T0, T0, true, &[&idr, &sei]);
    video.push_frame(T0 + 100_000_000, T0 + 100_000_000, false, &[&pframe]);
    // GOP 1：IDR + P
    video.push_frame(T0 + 1_000_000_000, T0 + 1_000_000_000, true, &[&idr]);
    video.push_frame(
        T0 + 1_100_000_000,
        T0 + 1_100_000_000,
        false,
        &[&pframe, &pframe],
    );
    let (video_block, video_frames_raw) = video.finish();
    // 帧表语义：byte_offset 相对 **GOP 负载起点**；块构建器输出的是块内连续偏移，
    // 此处按 GOP 切分转换（转换器 xvconvert 同样要做这一步）。
    let gop_frame_counts = [2usize, 2];
    let mut video_frames = video_frames_raw;
    let mut base = 0usize;
    let mut i = 0usize;
    for (gi, &count) in gop_frame_counts.iter().enumerate() {
        if gi > 0 {
            base +=
                video_frames[i - 1].byte_offset as usize + video_frames[i - 1].byte_length as usize;
        }
        for f in &mut video_frames[i..i + count] {
            f.byte_offset -= base as u64;
        }
        i += count;
    }

    let mut pack0 = PackWriter::new();
    let video_off = pack0.append_block(&video_block);

    // ---- state 轨（track 1）：2 块，每块 3 消息、2 通道 ----
    let mut state_block1 = BlockBuilder::new(1);
    for (i, (ch, t)) in [(11u16, T0), (11, T0 + 40_000_000), (12, T0 + 80_000_000)]
        .into_iter()
        .enumerate()
    {
        state_block1
            .push(MessageRecord {
                channel_id: ch,
                sequence: i as u32,
                log_time_ns: t,
                publish_time_ns: t,
                data: vec![0xA5; 24],
            })
            .unwrap();
    }
    let state_block = state_block1.finish(Compression::None, |_| None).unwrap();

    let mut state_block2 = BlockBuilder::new(1);
    for (i, (ch, t)) in [
        (11u16, T0 + 2_000_000_000),
        (12, T0 + 2_040_000_000),
        (12, T0 + 2_080_000_000),
    ]
    .into_iter()
    .enumerate()
    {
        state_block2
            .push(MessageRecord {
                channel_id: ch,
                sequence: 3 + i as u32,
                log_time_ns: t,
                publish_time_ns: t,
                data: vec![0x5A; 16],
            })
            .unwrap();
    }
    let state_block2 = state_block2.finish(Compression::None, |_| None).unwrap();

    let mut pack1 = PackWriter::new();
    let sb1_off = pack1.append_block(&state_block);
    let sb2_off = pack1.append_block(&state_block2);

    // ---- 索引 ----
    let mut idx = PackageIndex {
        source_file_size: 0,
        start_time_ns: T0,
        end_time_ns: T0 + 2_080_000_000,
        ..Default::default()
    };
    idx.schemas.push(SchemaRecord {
        schema_id: 1,
        name: "sensor_msgs/msg/Image".into(),
        encoding: "ros2msg".into(),
        data: b"uint32 height\nuint32 width\n".to_vec(),
    });
    idx.schemas.push(SchemaRecord {
        schema_id: 2,
        name: "diagnostic_msgs/msg/DiagnosticArray".into(),
        encoding: "ros2msg".into(),
        data: b"Header header\n".to_vec(),
    });
    idx.channels.push(ChannelRecord {
        channel_id: 11,
        topic: "/camera/front/raw".into(),
        schema_id: 1,
        message_encoding: "cdr".into(),
        track_id: 0,
    });
    idx.channels.push(ChannelRecord {
        channel_id: 12,
        topic: "/diagnostics".into(),
        schema_id: 2,
        message_encoding: "cdr".into(),
        track_id: 1,
    });
    idx.channels.push(ChannelRecord {
        channel_id: 13,
        topic: "/unused".into(),
        schema_id: 2,
        message_encoding: "cdr".into(),
        track_id: UNASSIGNED_TRACK,
    });

    let mut t0 = TrackRecord::new(0, TrackKind::Video);
    t0.channel_ids = vec![11];
    t0.codec = "hevc".into();
    t0.codec_config = r#"{"crf":24,"preset":"medium","gop_ns":1000000000}"#.into();
    t0.extradata = vec![0x01, 0x01, 0x02, 0x03, 0x04, 0x05];
    t0.block_first = 0;
    t0.block_count = 1;
    t0.gop_first = 0;
    t0.gop_count = 2;
    t0.frame_first = 0;
    t0.frame_count = video_frames.len() as u64;
    t0.gop_ns = 1_000_000_000;
    t0.declared_bitrate = 4_000_000;
    let mut t1 = TrackRecord::new(1, TrackKind::State);
    t1.channel_ids = vec![12];
    t1.codec = "zstd-dict".into();
    t1.dict_id = 5;
    t1.block_first = 1;
    t1.block_count = 2;
    t1.block_target_ms = 2000;
    idx.tracks = vec![t0, t1];

    idx.blocks.push(BlockRecord {
        track_id: 0,
        pack_path_id: 0,
        pack_offset: video_off,
        block_length: video_block.len() as u64,
        start_time_ns: T0,
        end_time_ns: T0 + 1_100_000_000,
        message_count: 4,
        uncompressed_size: video_block.len() as u64 - BLOCK_HEADER_LENGTH as u64,
        stored_size: video_block.len() as u64 - BLOCK_HEADER_LENGTH as u64,
        compression: Compression::None,
        flags: FLAG_KEYFRAME_START,
        crc32: 0,
    });
    idx.blocks.push(BlockRecord {
        track_id: 1,
        pack_path_id: 1,
        pack_offset: sb1_off,
        block_length: state_block.len() as u64,
        start_time_ns: T0,
        end_time_ns: T0 + 80_000_000,
        message_count: 3,
        uncompressed_size: 3 * (MESSAGE_PREFIX_LENGTH as u64 + 24),
        stored_size: state_block.len() as u64 - BLOCK_HEADER_LENGTH as u64,
        compression: Compression::None,
        flags: FLAG_HAS_CELL_TABLE,
        crc32: 0,
    });
    idx.blocks.push(BlockRecord {
        track_id: 1,
        pack_path_id: 1,
        pack_offset: sb2_off,
        block_length: state_block2.len() as u64,
        start_time_ns: T0 + 2_000_000_000,
        end_time_ns: T0 + 2_080_000_000,
        message_count: 3,
        uncompressed_size: 3 * (MESSAGE_PREFIX_LENGTH as u64 + 16),
        stored_size: state_block2.len() as u64 - BLOCK_HEADER_LENGTH as u64,
        compression: Compression::None,
        flags: FLAG_HAS_CELL_TABLE,
        crc32: 0,
    });

    // GOP 表：块负载起点 = 块偏移 + 块头；GOP0 2 帧、GOP1 2 帧
    let g0_len: u64 = video_frames[0..2].iter().map(|f| f.byte_length).sum();
    let g1_len: u64 = video_frames[2..4].iter().map(|f| f.byte_length).sum();
    idx.gops.push(GopRecord {
        start_pts_ns: T0,
        frame_count: 2,
        pack_path_id: 0,
        pack_offset: video_off + BLOCK_HEADER_LENGTH as u64,
        byte_length: g0_len,
    });
    idx.gops.push(GopRecord {
        start_pts_ns: T0 + 1_000_000_000,
        frame_count: 2,
        pack_path_id: 0,
        pack_offset: video_off + BLOCK_HEADER_LENGTH as u64 + g0_len,
        byte_length: g1_len,
    });
    idx.frames.extend(video_frames);

    idx.dicts.push(DictRecord {
        dict_id: 5,
        file_path_id: 2,
        length: 8,
    });
    idx.file_paths = vec![
        "tracks/track-000-pack-00000.bin".into(),
        "tracks/track-001-pack-00000.bin".into(),
        "dicts/dict-001.zdict".into(),
    ];
    idx.validate().unwrap();
    let index_bytes = idx.encode().unwrap();

    GoldenPackage {
        index: idx,
        index_bytes,
        files: vec![
            (
                "tracks/track-000-pack-00000.bin".to_string(),
                pack0.into_bytes(),
            ),
            (
                "tracks/track-001-pack-00000.bin".to_string(),
                pack1.into_bytes(),
            ),
            (
                "dicts/dict-001.zdict".to_string(),
                vec![0x28, 0xB5, 0x2F, 0xFD, 0, 0, 0, 0],
            ),
        ],
        state_block,
        video_block,
    }
}
