//! xv-convert 端到端测试：MCAP -> XVP v2（目录包 + bundle 双外壳），
//! 消息守恒、双外壳等价、原子发布、确定性。

mod mcap_writer;

use mcap_writer::*;
use std::path::PathBuf;
use xv_convert::{convert_mcap_bytes_to_shell, convert_mcap_to_xvp, ConvertOptions, Shell};
use xv_format::{PackResolver, PackageIndex};

fn temp_dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("xv_convert_{name}_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// 合成 MCAP：2 schema/4 通道/200 消息（模拟相机+点云+状态+中速率）。
fn build_source(dir: &std::path::Path) -> PathBuf {
    let schemas = vec![
        TestSchema {
            id: 1,
            name: "foxglove.RawImage".into(),
            encoding: "protobuf".into(),
            data: vec![1, 2, 3],
        },
        TestSchema {
            id: 2,
            name: "diagnostic_msgs/msg/DiagnosticArray".into(),
            encoding: "ros2msg".into(),
            data: b"Header header".to_vec(),
        },
    ];
    let channels = vec![
        TestChannel {
            id: 10,
            schema_id: 1,
            topic: "/cam/front/RawImage".into(),
            message_encoding: "protobuf".into(),
        },
        TestChannel {
            id: 11,
            schema_id: 2,
            topic: "/diag".into(),
            message_encoding: "cdr".into(),
        },
        TestChannel {
            id: 12,
            schema_id: 2,
            topic: "/odom".into(),
            message_encoding: "cdr".into(),
        },
        TestChannel {
            id: 13,
            schema_id: 2,
            topic: "/tf".into(),
            message_encoding: "cdr".into(),
        },
    ];
    let t0: u64 = 1_700_000_000_000_000_000;
    let mut messages = Vec::new();
    // 相机：10fps x 400KB x 20s = 80MB/s?过大，用 500KB/s（500B x 10fps x 20s）
    // 需要高于 midrate 组阈值的码率来产生独占轨道：5fps x 200KB = 1MB/s < 4MiB 阈值
    // -> midrate。让相机 > 4MiB/s：20fps x 300KiB = 6MiB/s -> 独占 midrate（M1 无转码）
    for i in 0..200u64 {
        messages.push(TestMessage {
            channel_id: 10,
            sequence: i as u32,
            log_time_ns: t0 + i * 50_000_000,
            publish_time_ns: t0 + i * 50_000_000,
            data: vec![0x80; 300 * 1024],
        });
    }
    // 状态：50Hz x 2KB x 4s
    for i in 0..200u64 {
        messages.push(TestMessage {
            channel_id: 11,
            sequence: i as u32,
            log_time_ns: t0 + i * 20_000_000,
            publish_time_ns: t0 + i * 20_000_000,
            data: vec![0x11; 2 * 1024],
        });
    }
    // 中速率 + state
    for i in 0..100u64 {
        messages.push(TestMessage {
            channel_id: 12,
            sequence: i as u32,
            log_time_ns: t0 + i * 40_000_000,
            publish_time_ns: t0 + i * 40_000_000,
            data: vec![0x22; 80 * 1024], // 80KB > state 尺寸上限 -> midrate
        });
    }
    for i in 0..100u64 {
        messages.push(TestMessage {
            channel_id: 13,
            sequence: i as u32,
            log_time_ns: t0 + i * 40_000_000,
            publish_time_ns: t0 + i * 40_000_000,
            data: vec![0x33; 1024],
        });
    }
    // log_time 排序（MessageStream 依赖）
    messages.sort_by_key(|m| m.log_time_ns);
    let src = dir.join("input.mcap");
    write_test_mcap(&src, &schemas, &channels, &messages).unwrap();
    src
}

fn read_block(dir: &std::path::Path, idx: &PackageIndex, b: &xv_format::BlockRecord) -> Vec<u8> {
    let path = idx.file_paths[b.pack_path_id as usize].clone();
    let pack = std::fs::read(dir.join(path)).unwrap();
    pack[b.pack_offset as usize..(b.pack_offset + b.block_length) as usize].to_vec()
}

#[test]
fn end_to_end_dir_and_bundle() {
    let dir = temp_dir("e2e");
    let src = build_source(&dir);
    let out = dir.join("out.xvp");

    let opts = ConvertOptions {
        shell: Shell::Both,
        ..Default::default()
    };
    let stats = convert_mcap_to_xvp(&src, &out, &opts).unwrap();

    // ---- 消息守恒（600 = 200+200+100+100）----
    assert_eq!(stats.message_count, 600);
    // ---- 包结构 ----
    assert!(out.join("manifest.json").exists());
    assert!(out.join("index.bin").exists());
    assert!(out.join(".build-complete").exists());
    // bundle 命名规则：目录名以 .xvp 结尾 -> out.bundle.xvp
    let bundle = dir.join("out.bundle.xvp");
    assert!(bundle.exists());
    let bundle_len = std::fs::metadata(&bundle).unwrap().len();
    assert!(bundle_len > 0);
    // 300KiB 重复数据高度可压 -> bundle 显著小于未压缩总量
    assert!(stats.package_bytes < 80 * 1024 * 1024);

    // ---- 索引解码 + 结构校验 ----
    let index_bytes = std::fs::read(out.join("index.bin")).unwrap();
    let idx = PackageIndex::decode(&index_bytes).unwrap();
    assert!(idx.tracks.len() >= 3);
    let total_msgs: u64 = idx.blocks.iter().map(|b| b.message_count).sum();
    assert_eq!(total_msgs, 600);

    // ---- 块可读 + 消息可解 + zstd 生效 ----
    let mut found_compressed = false;
    for b in &idx.blocks {
        let bytes = read_block(&out, &idx, b);
        let header = xv_format::BlockHeader::decode(&bytes).unwrap();
        assert_eq!(header.track_id, b.track_id);
        if header.compression == xv_format::Compression::Zstd {
            found_compressed = true;
            assert!(header.stored_size < header.uncompressed_size);
        }
    }
    if cfg!(feature = "zstd-c") {
        assert!(found_compressed, "zstd 压缩必须至少在一个轨道生效");
    } else {
        assert!(!found_compressed);
        assert!(idx
            .blocks
            .iter()
            .all(|b| b.compression == xv_format::Compression::None));
    }

    // ---- 逐消息字节守恒：经 BundleResolver 全量解码 ----
    let bundle_bytes = std::fs::read(&bundle).unwrap();
    let reader = xv_bundle::BundleReader::parse(&bundle_bytes).unwrap();
    let mut r = xv_bundle::BundleResolver::new(reader, &idx);
    let mut decoded: Vec<(u16, u64, Vec<u8>)> = Vec::new();
    for b in &idx.blocks {
        let bytes = r
            .read_at(b.pack_path_id, b.pack_offset, b.block_length)
            .unwrap();
        let header = xv_format::BlockHeader::decode(&bytes).unwrap();
        let cells = xv_format::decode_cell_table(
            &bytes[header.cell_table_offset as usize..][..header.cell_table_length as usize],
            header.start_time_ns,
        )
        .unwrap();
        let payload_start = (header.cell_table_offset + header.cell_table_length) as usize;
        for cell in &cells {
            let cell_bytes = &bytes[payload_start + cell.payload_offset as usize
                ..payload_start + cell.payload_offset as usize + cell.stored_size as usize];
            let uncompressed = match header.compression {
                xv_format::Compression::Zstd | xv_format::Compression::ZstdDict => {
                    xv_playback1::zstd_decompress(cell_bytes).unwrap()
                }
                _ => cell_bytes.to_vec(),
            };
            assert_eq!(uncompressed.len() as u64, cell.uncompressed_size);
            for m in xv_format::decode_messages(&uncompressed).unwrap() {
                decoded.push((m.channel_id, m.log_time_ns, m.data));
            }
        }
    }
    assert_eq!(decoded.len(), 600);
    // 每通道计数守恒
    assert_eq!(decoded.iter().filter(|(c, _, _)| *c == 10).count(), 200);
    assert_eq!(decoded.iter().filter(|(c, _, _)| *c == 11).count(), 200);
    assert_eq!(decoded.iter().filter(|(c, _, _)| *c == 12).count(), 100);
    assert_eq!(decoded.iter().filter(|(c, _, _)| *c == 13).count(), 100);
    // 数据内容守恒（相机通道首条 = 0x80 重复）
    let cam = decoded.iter().find(|(c, _, _)| *c == 10).unwrap();
    assert_eq!(cam.2.len(), 300 * 1024);
    assert!(cam.2.iter().all(|&b| b == 0x80));

    // ---- 确定性：重转一次，index/bin 逐字节一致 ----
    let out2 = dir.join("out2.xvp");
    let opts2 = ConvertOptions {
        shell: Shell::Dir,
        ..Default::default()
    };
    // manifest 的 shell 字段随参数变化，仅比对转换参数无关的核心字段（index.bin 即 P-12 主体）
    convert_mcap_to_xvp(&src, &out2, &opts2).unwrap();
    assert_eq!(std::fs::read(out2.join("index.bin")).unwrap(), index_bytes);
    // 同 shell 参数重转：manifest 逐字节一致（完整确定性）
    let out3 = dir.join("out3.xvp");
    let opts3 = ConvertOptions {
        shell: Shell::Both,
        ..Default::default()
    };
    convert_mcap_to_xvp(&src, &out3, &opts3).unwrap();
    assert_eq!(
        std::fs::read(out3.join("manifest.json")).unwrap(),
        std::fs::read(out.join("manifest.json")).unwrap()
    );
    let _ = opts2;

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn refuses_to_overwrite_completed_package() {
    let dir = temp_dir("overwrite");
    let src = build_source(&dir);
    let out = dir.join("out.xvp");
    let opts = ConvertOptions {
        shell: Shell::Dir,
        ..Default::default()
    };
    convert_mcap_to_xvp(&src, &out, &opts).unwrap();
    // 无 --force：拒绝
    let err = convert_mcap_to_xvp(&src, &out, &opts);
    assert!(err.is_err());
    // --force：成功
    let mut forced = opts.clone();
    forced.force = true;
    assert!(convert_mcap_to_xvp(&src, &out, &forced).is_ok());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn bundle_shell_only() {
    let dir = temp_dir("bundle");
    let src = build_source(&dir);
    let out = dir.join("pkg");
    let opts = ConvertOptions {
        shell: Shell::Bundle,
        ..Default::default()
    };
    let stats = convert_mcap_to_xvp(&src, &out, &opts).unwrap();
    assert_eq!(stats.message_count, 600);
    assert!(!out.exists());
    let bundle = dir.join("pkg.xvp");
    assert!(bundle.exists());
    let bundle_bytes = std::fs::read(&bundle).unwrap();
    let reader = xv_bundle::BundleReader::parse(&bundle_bytes).unwrap();
    assert_eq!(
        reader.verify_all().unwrap(),
        PackageIndex::decode(reader.entry_data("index.bin").unwrap())
            .unwrap()
            .file_paths
            .len()
            + 2
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// ROS1 / ROS2 消息通道也要有数值路径、摘要与推荐面板——Plot 才能画标准 ROS 消息。
/// 此前只有 JSON 通道有这些预计算，ROS 通道转出来路径为空、推荐面板一律是 raw。
#[test]
fn ros_channels_get_numeric_paths_and_summaries() {
    let dir = temp_dir("ros_paths");
    let src = dir.join("ros.mcap");
    let out = dir.join("out");
    let t0 = 1_700_000_000_000_000_000u64;

    // CDR（ROS2）：4 字节封装头（小端）+ 负载
    let cdr_int = |v: i32| {
        let mut b = vec![0x00, 0x01, 0x00, 0x00];
        b.extend_from_slice(&v.to_le_bytes());
        b
    };
    let cdr_point = |x: f64, y: f64, z: f64| {
        let mut b = vec![0x00, 0x01, 0x00, 0x00];
        for v in [x, y, z] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b
    };
    let cdr_string = |s: &str| {
        let mut b = vec![0x00, 0x01, 0x00, 0x00];
        b.extend_from_slice(&((s.len() + 1) as u32).to_le_bytes());
        b.extend_from_slice(s.as_bytes());
        b.push(0);
        b
    };
    // ROS1 序列化：无封装头、无对齐
    let ros1_f64 = |v: f64| v.to_le_bytes().to_vec();

    let mut messages = Vec::new();
    for i in 0..5u64 {
        let t = t0 + i * 100_000_000;
        let mk = |channel_id: u16, data: Vec<u8>| TestMessage {
            channel_id,
            sequence: i as u32,
            log_time_ns: t,
            publish_time_ns: t,
            data,
        };
        messages.push(mk(1, cdr_int(i as i32 * 10)));
        messages.push(mk(2, cdr_point(i as f64, 2.0 * i as f64, 3.0)));
        messages.push(mk(3, ros1_f64(0.5 * i as f64)));
        messages.push(mk(4, cdr_string("note")));
        // nav_msgs/Path：Header + 空 poses 序列
        let mut route = vec![0x00, 0x01, 0x00, 0x00];
        route.extend_from_slice(&12i32.to_le_bytes());
        route.extend_from_slice(&345u32.to_le_bytes());
        route.extend_from_slice(&4u32.to_le_bytes()); // 长度含结尾 NUL："map\0" 共 4 字节
        route.extend_from_slice(b"map\0");
        // 负载至此 16 字节，序列长度天然 4 字节对齐（对齐相对封装头之后的负载起点）
        route.extend_from_slice(&0u32.to_le_bytes());
        messages.push(mk(5, route));
    }
    write_test_mcap(
        &src,
        &[
            TestSchema {
                id: 1,
                name: "std_msgs/msg/Int32".into(),
                encoding: "ros2msg".into(),
                data: b"int32 data\n".to_vec(),
            },
            TestSchema {
                id: 2,
                name: "geometry_msgs/msg/Point".into(),
                encoding: "ros2msg".into(),
                data: b"float64 x\nfloat64 y\nfloat64 z\n".to_vec(),
            },
            TestSchema {
                id: 3,
                name: "std_msgs/Float64".into(),
                encoding: "ros1msg".into(),
                data: b"float64 data\n".to_vec(),
            },
            TestSchema {
                id: 4,
                name: "std_msgs/msg/String".into(),
                encoding: "ros2msg".into(),
                data: b"string data\n".to_vec(),
            },
            TestSchema {
                id: 5,
                name: "nav_msgs/msg/Path".into(),
                encoding: "ros2msg".into(),
                data: b"std_msgs/Header header\ngeometry_msgs/PoseStamped[] poses\n".to_vec(),
            },
        ],
        &[
            TestChannel {
                id: 1,
                schema_id: 1,
                topic: "/int".into(),
                message_encoding: "cdr".into(),
            },
            TestChannel {
                id: 2,
                schema_id: 2,
                topic: "/point".into(),
                message_encoding: "cdr".into(),
            },
            TestChannel {
                id: 3,
                schema_id: 3,
                topic: "/speed".into(),
                message_encoding: "ros1".into(),
            },
            TestChannel {
                id: 4,
                schema_id: 4,
                topic: "/text".into(),
                message_encoding: "cdr".into(),
            },
            TestChannel {
                id: 5,
                schema_id: 5,
                topic: "/route".into(),
                message_encoding: "cdr".into(),
            },
        ],
        &messages,
    )
    .unwrap();

    convert_mcap_to_xvp(&src, &out, &ConvertOptions::default()).unwrap();

    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(out.join("manifest.json")).unwrap()).unwrap();
    let channels = manifest["channels"].as_array().unwrap();
    let channel = |topic: &str| {
        channels
            .iter()
            .find(|c| c["topic"] == topic)
            .unwrap_or_else(|| panic!("manifest 缺通道 {topic}"))
    };
    let summary = |c: &serde_json::Value, path: &str| {
        c["summaries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["path"] == path)
            .unwrap_or_else(|| panic!("{} 缺摘要 {path}", c["topic"]))
            .clone()
    };

    // ROS2 Int32：数值字段 data，0..40 共 5 个采样
    let int = channel("/int");
    assert_eq!(int["paths"], serde_json::json!(["data"]));
    assert_eq!(int["recommendedPanel"], "plot");
    let s = summary(int, "data");
    assert_eq!(
        (s["min"].as_f64(), s["max"].as_f64(), s["samples"].as_u64()),
        (Some(0.0), Some(40.0), Some(5))
    );

    // ROS2 Point：三个数值字段
    let point = channel("/point");
    assert_eq!(point["paths"], serde_json::json!(["x", "y", "z"]));
    assert_eq!(point["recommendedPanel"], "plot");
    assert_eq!(summary(point, "x")["max"], 4.0);
    assert_eq!(summary(point, "y")["max"], 8.0);
    assert_eq!(
        (
            summary(point, "z")["min"].as_f64(),
            summary(point, "z")["max"].as_f64()
        ),
        (Some(3.0), Some(3.0))
    );

    // ROS1 Float64：没有封装头的线格式同样能解
    let speed = channel("/speed");
    assert_eq!(speed["paths"], serde_json::json!(["data"]));
    assert_eq!(speed["recommendedPanel"], "plot");
    assert_eq!(
        (
            summary(speed, "data")["min"].as_f64(),
            summary(speed, "data")["max"].as_f64()
        ),
        (Some(0.0), Some(2.0))
    );

    // 能直接出 3D 图元的 ROS 消息推荐 3D（而不是 Plot），哪怕它有数值字段
    let path = channel("/route");
    assert_eq!(path["recommendedPanel"], "scene3d");
    assert!(
        path["paths"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p == "header.stamp.sec"),
        "{}",
        path["paths"]
    );

    // 没有数值字段的消息：路径为空、不推荐 Plot、没有摘要
    let text = channel("/text");
    assert_eq!(text["paths"], serde_json::json!([]));
    assert_eq!(text["recommendedPanel"], "raw");
    assert_eq!(text["summaries"], serde_json::json!([]));
}

#[test]
fn replayed_window_matches_streamed_files() {
    let dir = temp_dir("replayed_window");
    let src = dir.join("window.mcap");
    let channel = TestChannel {
        id: 1,
        schema_id: 0,
        topic: "/values".into(),
        message_encoding: "json".into(),
    };
    let messages: Vec<_> = (0..400)
        .map(|i| TestMessage {
            channel_id: 1,
            sequence: i,
            log_time_ns: u64::from(i) * 1_000_000,
            publish_time_ns: u64::from(i) * 1_000_000 + 10,
            data: format!(r#"{{"n":{i}}}"#).into_bytes(),
        })
        .collect();
    write_test_mcap(&src, &[], &[channel], &messages).unwrap();
    let opts = ConvertOptions::default();
    let out = dir.join("streamed");
    let streamed = convert_mcap_to_xvp(&src, &out, &opts).unwrap();
    let (shell, stats) = convert_mcap_bytes_to_shell(&std::fs::read(src).unwrap(), &opts).unwrap();
    assert_eq!(stats, streamed);
    assert_eq!(stats.message_count, 400);
    for (path, bytes) in shell.files {
        assert_eq!(bytes, std::fs::read(out.join(path)).unwrap());
    }
}

/// F3：内存管线与文件管线产出一致（index.bin 逐字节相同；packs 集合相同）。
#[test]
fn mem_shell_matches_file_pipeline() {
    let dir = temp_dir("f3_mem_shell");
    std::fs::create_dir_all(&dir).unwrap();
    let src = build_source(&dir);

    let opts = ConvertOptions {
        shell: Shell::Dir,
        force: true,
        ..Default::default()
    };
    let out = dir.join("file-pipeline");
    let stats_file = convert_mcap_to_xvp(&src, &out, &opts).unwrap();

    let mcap = std::fs::read(&src).unwrap();
    let (shell, stats_mem) = convert_mcap_bytes_to_shell(&mcap, &opts).unwrap();

    // index.bin 一致
    let file_index = std::fs::read(out.join("index.bin")).unwrap();
    let mem_index = shell
        .files
        .iter()
        .find(|(p, _)| p == "index.bin")
        .map(|(_, d)| d.clone())
        .expect("index.bin in shell");
    // 字节级一致（最强保证；zstd 同版本确定性压缩）
    assert_eq!(file_index, mem_index, "index.bin 应逐字节一致");
    // 逐字段对比（诊断用，压缩输出若非确定则只比语义）
    let fi = PackageIndex::decode(&file_index).unwrap();
    let mi = PackageIndex::decode(&mem_index).unwrap();
    assert_eq!(fi.source_file_size, mi.source_file_size, "source_file_size");
    assert_eq!(fi.start_time_ns, mi.start_time_ns, "start_time_ns");
    assert_eq!(fi.end_time_ns, mi.end_time_ns, "end_time_ns");
    assert_eq!(fi.tracks, mi.tracks, "tracks");
    assert_eq!(fi.channels, mi.channels, "channels");
    assert_eq!(fi.schemas, mi.schemas, "schemas");
    assert_eq!(fi.file_paths, mi.file_paths, "file_paths");
    assert_eq!(fi.gops.len(), mi.gops.len(), "gops.len");
    assert_eq!(fi.frames.len(), mi.frames.len(), "frames.len");
    assert_eq!(fi.blocks.len(), mi.blocks.len(), "blocks.len");
    for (i, (a, b)) in fi.blocks.iter().zip(mi.blocks.iter()).enumerate() {
        assert_eq!(a.track_id, b.track_id, "block {i} track_id");
        assert_eq!(a.pack_path_id, b.pack_path_id, "block {i} pack_path_id");
        assert_eq!(a.start_time_ns, b.start_time_ns, "block {i} start");
        assert_eq!(a.end_time_ns, b.end_time_ns, "block {i} end");
        assert_eq!(a.message_count, b.message_count, "block {i} msg_count");
        assert_eq!(
            a.uncompressed_size, b.uncompressed_size,
            "block {i} uncompressed"
        );
        // stored_size / pack_offset / crc 允许不同（zstd 输出可能非逐字节确定）
    }

    // 诊断：压缩比（mem 包若未压缩，stored ≈ uncompressed）
    let st_f: u64 = fi.blocks.iter().map(|b| b.stored_size).sum();
    let un_f: u64 = fi.blocks.iter().map(|b| b.uncompressed_size).sum();
    let st_m: u64 = mi.blocks.iter().map(|b| b.stored_size).sum();
    let un_m: u64 = mi.blocks.iter().map(|b| b.uncompressed_size).sum();
    println!(
        "压缩诊断: file stored={} uncomp={} | mem stored={} uncomp={}",
        st_f, un_f, st_m, un_m
    );
    // 逐轨对账：index stored vs 实际 pack 大小
    for (ti, tr) in fi.tracks.iter().enumerate() {
        let sum: u64 = fi.blocks
            [tr.block_first as usize..(tr.block_first + tr.block_count) as usize]
            .iter()
            .map(|b| b.stored_size)
            .sum();
        let first_block = &fi.blocks[tr.block_first as usize];
        let rel = fi.file_paths[first_block.pack_path_id as usize].clone();
        let file_len = std::fs::metadata(out.join(&rel))
            .map(|m| m.len())
            .unwrap_or(0);
        let mem_len = shell
            .files
            .iter()
            .find(|(p, _)| *p == rel)
            .map(|(_, d)| d.len() as u64)
            .unwrap_or(0);
        println!(
            "track-{:03}: Σstored={} file_pack={} mem_pack={} blocks={}..{}",
            ti, sum, file_len, mem_len, tr.block_first, tr.block_count
        );
    }
    // packs 集合一致（路径集合 + 内容长度）
    let mut file_packs: Vec<(String, usize)> = std::fs::read_dir(out.join("tracks"))
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| {
            let p = e.path();
            let rel = format!("tracks/{}", p.file_name().unwrap().to_string_lossy());
            (rel, p.metadata().unwrap().len() as usize)
        })
        .collect();
    file_packs.sort();
    let mut mem_packs: Vec<(String, usize)> = shell
        .files
        .iter()
        .filter(|(p, _)| p.starts_with("tracks/"))
        .map(|(p, d)| (p.clone(), d.len()))
        .collect();
    mem_packs.sort();
    if file_packs != mem_packs {
        panic!(
            "pack 集合不一致\nfile: {:?}\nmem : {:?}\nshell 全部条目: {:?}",
            file_packs,
            mem_packs,
            shell
                .files
                .iter()
                .map(|(p, d)| (p.clone(), d.len()))
                .collect::<Vec<_>>()
        );
    }

    // 包头魔数对比（mem 包内容必须与文件包逐字节一致）
    for (rel, _) in &file_packs {
        let file_head = std::fs::read(out.join(rel)).unwrap();
        let mem_head = shell
            .files
            .iter()
            .find(|(p, _)| p == rel)
            .map(|(_, d)| d.clone())
            .unwrap();
        assert_eq!(
            &file_head[..16.min(file_head.len())],
            &mem_head[..16.min(mem_head.len())],
            "pack {rel} 头 16 字节应一致"
        );
        assert_eq!(file_head, mem_head, "pack {rel} 应逐字节一致");
    }

    // manifest 存在且统计一致
    assert!(shell.files.iter().any(|(p, _)| p == "manifest.json"));
    assert_eq!(stats_file.message_count, stats_mem.message_count);
    assert_eq!(stats_file.block_count, stats_mem.block_count);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn embed_only_the_associated_preview_and_never_replace_a_source() {
    let dir = temp_dir("preview-shell");
    let src = build_source(&dir);
    let dest = dir.join("root");
    let preview = dest.join("preview");
    let bundle = dir.join("root.xvp");
    for (folder, key) in [(&dest, "cameraPreview"), (&preview, "previewOf")] {
        convert_mcap_to_xvp(&src, folder, &ConvertOptions::default()).unwrap();
        let path = folder.join("manifest.json");
        let mut m: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        m[key] = serde_json::json!({"id":"0".repeat(32)});
        std::fs::write(path, serde_json::to_vec(&m).unwrap()).unwrap();
    }
    xv_convert::write_bundle(&dest, &bundle).unwrap();
    let contents = std::fs::read(&bundle).unwrap();
    let reader = xv_bundle::BundleReader::parse(&contents).unwrap();
    reader.verify_all().unwrap();
    assert!(reader.entry("preview/index.bin").is_some());
    assert!(reader.entry("preview/manifest.json").is_some());
    assert!(reader
        .entries()
        .iter()
        .any(|e| e.name.starts_with("preview/tracks/")));
    let path = preview.join("manifest.json");
    let text = std::fs::read_to_string(&path)
        .unwrap()
        .replace(&"0".repeat(32), &"1".repeat(32));
    std::fs::write(path, text).unwrap();
    let invalid = dir.join("invalid.xvp");
    assert!(xv_convert::write_bundle(&dest, &invalid).is_err());
    assert!(!invalid.exists());
    let prior = std::fs::read(&bundle).unwrap();
    let broken = dir.join("broken.mcap");
    std::fs::write(&broken, b"truncated").unwrap();
    let opts = ConvertOptions {
        force: true,
        shell: Shell::Bundle,
        ..Default::default()
    };
    assert!(convert_mcap_to_xvp(&broken, &bundle, &opts).is_err());
    assert_eq!(std::fs::read(&bundle).unwrap(), prior);
    assert!(convert_mcap_to_xvp(&bundle, &bundle, &opts).is_err());
    assert_eq!(std::fs::read(&bundle).unwrap(), prior);
    std::fs::remove_dir_all(dir).unwrap();
}

#[cfg(feature = "zstd-c")]
#[test]
fn large_single_message_planning_matches_full_decode_and_rejects_corrupt_data() {
    use xv_format::bytes::{put_str, put_u16, put_u32, put_u64};
    use xv_mcap::*;

    fn record(buf: &mut Vec<u8>, op: u8, bytes: &[u8]) {
        buf.push(op);
        put_u64(buf, bytes.len() as u64);
        buf.extend_from_slice(bytes);
    }

    let mut data = MCAP_MAGIC.to_vec();
    record(&mut data, OP_HEADER, &[0; 8]);
    let mut channel = Vec::new();
    put_u16(&mut channel, 7);
    put_u16(&mut channel, 0);
    put_str(&mut channel, "/large");
    put_str(&mut channel, "binary");
    put_u32(&mut channel, 0);
    record(&mut data, OP_CHANNEL, &channel);
    let mut crc_offset = 0;
    for i in 0..3u32 {
        let t = 1_000_000_000 + u64::from(i) * 50_000_000;
        let mut msg = Vec::new();
        put_u16(&mut msg, 7);
        put_u32(&mut msg, i);
        put_u64(&mut msg, t);
        put_u64(&mut msg, t - 1);
        msg.resize(msg.len() + 512 * 1024 + i as usize, i as u8);
        let mut inner = Vec::new();
        record(&mut inner, OP_MESSAGE, &msg);
        let frame = zstd::bulk::compress(&inner, 3).unwrap();
        let mut chunk = Vec::new();
        put_u64(&mut chunk, t);
        put_u64(&mut chunk, t);
        put_u64(&mut chunk, inner.len() as u64);
        crc_offset = data.len() + 9 + chunk.len();
        put_u32(&mut chunk, xv_format::crc::extend_payload(0, &inner));
        put_str(&mut chunk, "zstd");
        put_u64(&mut chunk, frame.len() as u64);
        chunk.extend(frame);
        record(&mut data, OP_CHUNK, &chunk);
    }
    record(&mut data, OP_DATA_END, &[0; 4]);
    let mut footer = vec![0; 20];
    footer[..8].copy_from_slice(&(data.len() as u64).to_le_bytes());
    record(&mut data, OP_CHANNEL, &channel);
    record(&mut data, OP_FOOTER, &footer);
    data.extend(MCAP_MAGIC);

    let dir = temp_dir("single_message_planning");
    let src = dir.join("source.mcap");
    let out = dir.join("lossless");
    let opts = ConvertOptions::default();
    std::fs::write(&src, &data).unwrap();
    let stats = convert_mcap_to_xvp(&src, &out, &opts).unwrap();
    let (full, expected) = convert_mcap_bytes_to_shell(&data, &opts).unwrap();
    assert_eq!(stats, expected);
    for (path, bytes) in full.files {
        assert_eq!(std::fs::read(out.join(path)).unwrap(), bytes);
    }

    // The header of the last record is intact. The encoding pass must still
    // reject a bad chunk CRC and leave no published directory behind.
    let broken = dir.join("broken.mcap");
    let rejected = dir.join("rejected");
    data[crc_offset] ^= 1;
    std::fs::write(&broken, &data).unwrap();
    let error = convert_mcap_to_xvp(&broken, &rejected, &opts).unwrap_err();
    assert!(error.to_string().contains("CRC"), "{error}");
    assert!(!rejected.exists());
    std::fs::remove_dir_all(dir).unwrap();
}
