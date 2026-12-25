//! xv-bundle 集成测试：zip-store 读写、确定性、ZIP64、损坏容错，
//! 以及「xv-format 完整包经 bundle 外壳寻址回读」的端到端验证
//! （同一套索引/块结构，外壳只是寻址适配层）。

use xv_bundle::{BundleReader, BundleResolver, BundleWriter};
use xv_format::*;

// ---------------------------------------------------------------- 基础容器

fn sample_entries() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        (
            "index.bin",
            (0u32..512).flat_map(|v| v.to_le_bytes()).collect(),
        ),
        (
            "tracks/track-000-pack-00000.bin",
            (0u8..200).collect::<Vec<u8>>(),
        ),
        ("dicts/dict-001.zdict", vec![0x11; 64]),
        ("manifest.json", br#"{"format_version":2}"#.to_vec()),
    ]
}

fn write(entries: &[(&str, Vec<u8>)], force_zip64: bool) -> Vec<u8> {
    let mut w = BundleWriter::with_options(force_zip64);
    for (name, data) in entries {
        w.add(name, data).unwrap();
    }
    w.finish().unwrap()
}

#[test]
fn round_trip() {
    let entries = sample_entries();
    let bytes = write(&entries, false);
    let r = BundleReader::parse(&bytes).unwrap();
    assert_eq!(r.entries().len(), 4);
    for (name, data) in &entries {
        assert_eq!(r.entry_data(name).unwrap(), data.as_slice(), "entry {name}");
    }
    // 条目顺序与写入顺序一致（确定性布局）
    let names: Vec<&str> = r.entries().iter().map(|e| e.name.as_str()).collect();
    assert_eq!(
        names,
        vec![
            "index.bin",
            "tracks/track-000-pack-00000.bin",
            "dicts/dict-001.zdict",
            "manifest.json"
        ]
    );
    // CRC 全校验通过
    assert_eq!(r.verify_all().unwrap(), 4);
}

#[test]
fn determinism() {
    let entries = sample_entries();
    assert_eq!(write(&entries, false), write(&entries, false));
}

#[test]
fn forced_zip64() {
    let entries = sample_entries();
    let bytes = write(&entries, true);
    // 必须出现 EOCD64 记录（0x50 0x4b 0x06 0x06）与 locator
    let sig64: [u8; 4] = [0x50, 0x4b, 0x06, 0x06];
    let sig_locator: [u8; 4] = [0x50, 0x4b, 0x06, 0x07];
    assert!(bytes.windows(4).any(|w| w == sig64));
    assert!(bytes.windows(4).any(|w| w == sig_locator));
    let r = BundleReader::parse(&bytes).unwrap();
    for (name, data) in &entries {
        assert_eq!(r.entry_data(name).unwrap(), data.as_slice());
    }
    assert_eq!(r.verify_all().unwrap(), 4);
}

#[test]
fn corrupted_tail_rejected() {
    let bytes = write(&sample_entries(), false);
    // 尾部截断：任何截断位置都必须失败（EOCD 找不到或边界破坏）
    for cut in 0..bytes.len() {
        assert!(
            BundleReader::parse(&bytes[..cut]).is_err(),
            "truncated bundle at {cut} must not parse"
        );
    }
}

#[test]
fn corrupted_entry_crc_detected() {
    let bytes = write(&sample_entries(), false);
    // 篡改 manifest 数据区的一个字节（位于文件中部）
    let mut bad = bytes.clone();
    let r = BundleReader::parse(&bad).unwrap();
    let e = r.entry("manifest.json").unwrap().clone();
    bad[e.data_offset as usize] ^= 0xff;
    let r2 = BundleReader::parse(&bad).unwrap();
    assert!(r2.verify_all().is_err()); // CRC 必须检出
}

#[test]
fn entry_boundary_enforced() {
    let bytes = write(&sample_entries(), false);
    let r = BundleReader::parse(&bytes).unwrap();
    // 读穿条目边界 -> Err
    let e = r.entry("index.bin").unwrap();
    let size = e.size;
    assert!(r.entry_slice(e, 0, size).is_ok());
    assert!(r.entry_slice(e, 0, size + 1).is_err());
    assert!(r.entry_slice(e, size, 1).is_err());
}

// ---------------------------------------------------------------- 尾部切片解析（远程打开只取文件末尾）

use xv_bundle::{parse_central_dir, parse_central_dir_tail};

/// 条目数据比首个尾部窗口（64KiB）大得多的 bundle：远程打开时尾部切片里只有中央目录。
fn big_bundle(force_zip64: bool) -> Vec<u8> {
    let entries = vec![
        (
            "index.bin",
            (0u32..512).flat_map(|v| v.to_le_bytes()).collect(),
        ),
        ("tracks/track-000-pack-00000.bin", vec![0x5a; 300 * 1024]),
        ("manifest.json", br#"{"format_version":2}"#.to_vec()),
    ];
    write(&entries, force_zip64)
}

#[test]
fn tail_slice_matches_whole_file() {
    for force_zip64 in [false, true] {
        let bytes = big_bundle(force_zip64);
        let whole = parse_central_dir(&bytes).unwrap();
        // 尾部切片装得下整个中央目录：解析结果与整文件逐项相同（偏移仍是文件内的绝对值）
        for window in [64 * 1024, 4096, 400] {
            let tail = &bytes[bytes.len() - window..];
            assert_eq!(
                parse_central_dir_tail(tail).unwrap(),
                whole,
                "zip64={force_zip64} window={window}"
            );
        }
        // 数据起点是文件内的绝对偏移：index 的本地头 + 数据，再加本条目自己的本地头与名字
        let index_len = 30 + "index.bin".len() as u64 + 2048;
        assert_eq!(
            whole[1].data_offset,
            index_len + 30 + "tracks/track-000-pack-00000.bin".len() as u64
        );
        assert_eq!(whole[1].size, 300 * 1024);

        // 恰好装下（最后一个条目的数据之后就是中央目录）能解；再少一个字节就装不下
        let cd_start = (whole[2].data_offset + whole[2].size) as usize;
        let exact = &bytes[cd_start..];
        assert_eq!(
            parse_central_dir_tail(exact).unwrap(),
            whole,
            "zip64={force_zip64} 恰好装下"
        );
        let e = parse_central_dir_tail(&bytes[cd_start + 1..]).unwrap_err();
        assert!(
            e.to_string().contains("not in tail"),
            "zip64={force_zip64}：{e}"
        );

        // 装不下：明确报错（调用方据此加大窗口），不会解出半截目录
        for window in [64, 200] {
            let e = parse_central_dir_tail(&bytes[bytes.len() - window..]).unwrap_err();
            assert!(
                e.to_string().contains("not in tail"),
                "zip64={force_zip64} window={window}：{e}"
            );
        }
    }
}

#[test]
fn whole_file_is_its_own_tail() {
    // 切片就是整个文件（小包）：两种解析等价
    let bytes = write(&sample_entries(), false);
    assert_eq!(
        parse_central_dir_tail(&bytes).unwrap(),
        parse_central_dir(&bytes).unwrap()
    );
    // 整文件解析对尾部切片仍然拒绝：偏移字段越界（旧口径不变）
    let tail = &bytes[bytes.len() - 100..];
    assert!(parse_central_dir(tail).is_err());
}

// ---------------------------------------------------------------- 端到端：xv-format 包经 bundle 外壳回读

/// 构建一个微型 XVP 包（1 视频轨 + 1 state 轨），返回 (index, 文件内容表)。
fn build_mini_package() -> (PackageIndex, Vec<(String, Vec<u8>)>) {
    // 视频轨：1 GOP 2 帧
    let mut video = VideoBlockBuilder::new(0);
    let idr = vec![0x26u8, 0x01, 0xaf, 0x10, 0x20];
    let pframe = vec![0x02u8, 0x01, 0xd0];
    video.push_frame(10_000_000_000, 10_000_000_000, true, &[&idr]);
    video.push_frame(10_100_000_000, 10_100_000_000, false, &[&pframe]);
    let (video_block, video_frames) = video.finish();

    // state 轨：3 条消息，2 个通道
    let mut state = BlockBuilder::new(1);
    let state_msgs: [(u16, u64); 3] = [
        (7, 10_000_000_000),
        (7, 10_050_000_000),
        (9, 10_100_000_000),
    ];
    for (i, (ch, t)) in state_msgs.into_iter().enumerate() {
        state
            .push(MessageRecord {
                channel_id: ch,
                sequence: i as u32,
                log_time_ns: t,
                publish_time_ns: t,
                data: vec![0xa5; 32],
            })
            .unwrap();
    }
    let state_block = state.finish(Compression::None, |_| None).unwrap();

    // 各轨一个 pack
    let mut pack0 = PackWriter::new();
    let video_off = pack0.append_block(&video_block);
    let mut pack1 = PackWriter::new();
    let state_off = pack1.append_block(&state_block);

    // 索引
    let mut idx = PackageIndex {
        start_time_ns: 10_000_000_000,
        end_time_ns: 10_100_000_000,
        ..Default::default()
    };
    idx.schemas.push(SchemaRecord {
        schema_id: 1,
        name: "sensor_msgs/msg/Image".into(),
        encoding: "ros2msg".into(),
        data: b"uint32 height".to_vec(),
    });
    idx.channels.push(ChannelRecord {
        channel_id: 7,
        topic: "/camera/front".into(),
        schema_id: 1,
        message_encoding: "cdr".into(),
        track_id: 0,
    });
    idx.channels.push(ChannelRecord {
        channel_id: 9,
        topic: "/diag".into(),
        schema_id: 1,
        message_encoding: "cdr".into(),
        track_id: 1,
    });

    let mut t0 = TrackRecord::new(0, TrackKind::Video);
    t0.channel_ids = vec![7];
    t0.codec = "hevc".into();
    t0.block_first = 0;
    t0.block_count = 1;
    t0.gop_first = 0;
    t0.gop_count = 1;
    t0.frame_first = 0;
    t0.frame_count = video_frames.len() as u64;
    let mut t1 = TrackRecord::new(1, TrackKind::State);
    t1.channel_ids = vec![9];
    t1.block_first = 1;
    t1.block_count = 1;
    idx.tracks = vec![t0, t1];

    idx.blocks.push(BlockRecord {
        track_id: 0,
        pack_path_id: 0,
        pack_offset: video_off,
        block_length: video_block.len() as u64,
        start_time_ns: 10_000_000_000,
        end_time_ns: 10_100_000_000,
        message_count: 2,
        uncompressed_size: video_block.len() as u64 - BLOCK_HEADER_LENGTH as u64,
        stored_size: video_block.len() as u64 - BLOCK_HEADER_LENGTH as u64,
        compression: Compression::None,
        flags: FLAG_KEYFRAME_START,
        crc32: 0, // 由播放器按块头 CRC 校验；索引不重复存
    });
    idx.blocks.push(BlockRecord {
        track_id: 1,
        pack_path_id: 1,
        pack_offset: state_off,
        block_length: state_block.len() as u64,
        start_time_ns: 10_000_000_000,
        end_time_ns: 10_100_000_000,
        message_count: 3,
        uncompressed_size: 3 * (MESSAGE_PREFIX_LENGTH as u64 + 32),
        stored_size: state_block.len() as u64 - BLOCK_HEADER_LENGTH as u64,
        compression: Compression::None,
        flags: FLAG_HAS_CELL_TABLE,
        crc32: 0,
    });

    idx.gops.push(GopRecord {
        start_pts_ns: 10_000_000_000,
        frame_count: 2,
        pack_path_id: 0,
        pack_offset: video_off + BLOCK_HEADER_LENGTH as u64,
        byte_length: video_frames.iter().map(|f| f.byte_length).sum(),
    });
    for f in video_frames {
        idx.frames.push(f);
    }

    idx.file_paths = vec![
        "tracks/track-000-pack-00000.bin".into(),
        "tracks/track-001-pack-00000.bin".into(),
    ];
    idx.validate().unwrap();

    let files = vec![
        ("index.bin".to_string(), idx.encode().unwrap()),
        (
            "tracks/track-000-pack-00000.bin".to_string(),
            pack0.into_bytes(),
        ),
        (
            "tracks/track-001-pack-00000.bin".to_string(),
            pack1.into_bytes(),
        ),
    ];
    (idx, files)
}

#[test]
fn end_to_end_bundle_shell() {
    let (idx, files) = build_mini_package();

    // 发布为 bundle（确定性顺序：index 先写，manifest 最后）
    let mut w = BundleWriter::new();
    let mut entries: Vec<(String, Vec<u8>)> = files.clone();
    entries.push((
        "manifest.json".to_string(),
        br#"{"format_version":2}"#.to_vec(),
    ));
    for (name, data) in &entries {
        w.add(name, data).unwrap();
    }
    let bundle = w.finish().unwrap();

    // 解析 bundle -> 读 index.bin -> 解码索引
    let reader = BundleReader::parse(&bundle).unwrap();
    assert_eq!(reader.verify_all().unwrap(), 4);
    let index_bytes = reader.entry_data("index.bin").unwrap().to_vec();
    let idx2 = PackageIndex::decode(&index_bytes).unwrap();
    assert_eq!(idx2, idx); // 双外壳 index.bin 逐字节等价（encode 确定性）

    // BundleResolver（PackResolver 适配）读回块并解码
    let mut resolver = BundleResolver::new(reader, &idx2);
    let block0 = idx2.blocks[0].clone();
    let bytes = resolver
        .read_at(block0.pack_path_id, block0.pack_offset, block0.block_length)
        .unwrap();
    let header = BlockHeader::decode(&bytes).unwrap();
    assert_eq!(header.track_id, 0);
    assert_eq!(header.compression, Compression::None);
    let payload = &bytes[BLOCK_HEADER_LENGTH as usize..];
    let frames = &idx2.frames[0..2];
    assert!(frames[0].is_keyframe());
    let frame_bytes = &payload[frames[0].byte_offset as usize..][..frames[0].byte_length as usize];
    let nals = parse_nals(frame_bytes).unwrap();
    assert_eq!(nals.len(), 1);
    assert_eq!(nals[0], &[0x26u8, 0x01, 0xaf, 0x10, 0x20]);

    // state 轨块：cell 表 -> 二级索引 -> 消息
    let block1 = idx2.blocks[1].clone();
    let bytes = resolver
        .read_at(block1.pack_path_id, block1.pack_offset, block1.block_length)
        .unwrap();
    let header = BlockHeader::decode(&bytes).unwrap();
    assert_eq!(header.track_id, 1);
    let cells = decode_cell_table(
        &bytes[header.cell_table_offset as usize..][..header.cell_table_length as usize],
        header.start_time_ns,
    )
    .unwrap();
    assert_eq!(cells.len(), 2);
    let payload_start = (header.cell_table_offset + header.cell_table_length) as usize;
    let payload = &bytes[payload_start..payload_start + header.stored_size as usize];
    let messages = decode_messages(
        &payload[cells[0].payload_offset as usize
            ..cells[0].payload_offset as usize + cells[0].uncompressed_size as usize],
    )
    .unwrap();
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0].channel_id, 7);

    // 同一份数据经目录外壳（MemoryResolver）读取，结果必须一致（双外壳等价性）
    // MemoryResolver 按下标寻址：与 index.file_paths 顺序一致（track-000, track-001）
    let pack_files: Vec<Vec<u8>> = files
        .iter()
        .filter(|(name, _)| name.starts_with("tracks/"))
        .map(|(_, d)| d.clone())
        .collect();
    let mut dir_resolver = MemoryResolver::new(pack_files);
    let bytes_via_dir = dir_resolver
        .read_at(block1.pack_path_id, block1.pack_offset, block1.block_length)
        .unwrap();
    let bytes_via_bundle = resolver
        .read_at(block1.pack_path_id, block1.pack_offset, block1.block_length)
        .unwrap();
    assert_eq!(bytes_via_dir, bytes_via_bundle);

    // seek 模拟：GOP 表定位 + 单次区间读取（正是远程播放的请求模式）
    let gop = &idx2.gops[0];
    let gop_bytes = resolver
        .read_at(gop.pack_path_id, gop.pack_offset, gop.byte_length)
        .unwrap();
    assert_eq!(gop_bytes.len() as u64, gop.byte_length);
}

/// E5 fixture 生成器：misc-ros2 样例的单文件 bundle（XV_GEN_MISC_BUNDLE=1 cargo test 时执行）。
#[test]
fn gen_misc_ros2_bundle() {
    if std::env::var("XV_GEN_MISC_BUNDLE").is_err() {
        return;
    }
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/web/public/ros-samples/misc-ros2");
    let out = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/web/public/ros-samples/misc-ros2.xvp");
    fn collect(dir: &std::path::Path, prefix: &str, files: &mut Vec<(String, Vec<u8>)>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let e = e.unwrap();
            let p = e.path();
            if p.is_dir() {
                collect(
                    &p,
                    &format!("{prefix}{}/", e.file_name().to_string_lossy()),
                    files,
                );
            } else {
                files.push((
                    format!("{prefix}{}", e.file_name().to_string_lossy()),
                    std::fs::read(&p).unwrap(),
                ));
            }
        }
    }
    let mut files = Vec::new();
    collect(&src, "", &mut files);
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let mut w = BundleWriter::new();
    for (name, data) in &files {
        w.add(name, data).unwrap();
    }
    let bytes = w.finish().unwrap();
    std::fs::write(out, &bytes).unwrap();
    println!(
        "misc bundle written: {} entries, {} bytes",
        files.len(),
        bytes.len()
    );
}

// ---------------------------------------------------------------- sidecar（随包文件）

use std::fs::File;
use xv_bundle::{patch_bundle_file, read_file_entries, read_file_entry, PatchReport};

/// 落在磁盘上的小 bundle（每个测试自己的目录，文件名带 pid 防并发撞名）。
fn bundle_on_disk(tag: &str, force_zip64: bool) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("xv-bundle-sidecar-{}-{tag}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("pkg.xvp");
    std::fs::write(&path, write(&sample_entries(), force_zip64)).unwrap();
    path
}

fn patch(
    path: &std::path::Path,
    add: &[(&str, &[u8])],
    remove: &[&str],
) -> xv_format::Result<PatchReport> {
    patch_bundle_file(path, add, remove)
}

fn names(path: &std::path::Path) -> Vec<String> {
    read_file_entries(&mut File::open(path).unwrap())
        .unwrap()
        .into_iter()
        .map(|e| e.name)
        .collect()
}

fn entry_bytes(path: &std::path::Path, name: &str) -> Vec<u8> {
    let mut f = File::open(path).unwrap();
    let entries = read_file_entries(&mut f).unwrap();
    let e = entries.iter().find(|e| e.name == name).unwrap();
    read_file_entry(&mut f, e).unwrap()
}

#[test]
fn sidecar_set_replace_remove() {
    for force_zip64 in [false, true] {
        let path = bundle_on_disk("round-trip", force_zip64);
        let original = std::fs::read(&path).unwrap();
        let before = parse_central_dir(&original).unwrap();

        // 写入：接在末尾，旧条目（偏移、长度、CRC）一个不变
        let r = patch(&path, &[("annotations.json", br#"[{"id":"a1"}]"#)], &[]).unwrap();
        assert!(!r.rolled_back);
        assert_eq!(
            (r.entries_before, r.entries_after),
            (4, 5),
            "zip64={force_zip64}"
        );
        let patched = std::fs::read(&path).unwrap();
        assert!(
            patched.starts_with(&original),
            "只追加：改动前的字节原样保留"
        );
        let mut f = File::open(&path).unwrap();
        let after = read_file_entries(&mut f).unwrap();
        assert_eq!(&after[..4], before.as_slice(), "zip64={force_zip64}");
        assert_eq!(
            read_file_entry(&mut f, &after[4]).unwrap(),
            br#"[{"id":"a1"}]"#
        );
        // 整文件解析（本地 / mmap 的口径）、尾部解析、全部条目 CRC 三者一致
        let whole = parse_central_dir(&patched).unwrap();
        assert_eq!(whole, after);
        BundleReader::parse(&patched).unwrap().verify_all().unwrap();
        // 写完记号就清掉
        assert!(!path.with_file_name("pkg.xvp.journal").exists());

        // 替换：同名旧条目被换掉，条目数不变，读到的是新内容；旧版本留在文件里（死数据）
        let len_before = patched.len();
        let r = patch(&path, &[("annotations.json", b"[2]")], &[]).unwrap();
        assert_eq!((r.entries_before, r.entries_after), (5, 5));
        assert_eq!(entry_bytes(&path, "annotations.json"), b"[2]");
        assert!(std::fs::metadata(&path).unwrap().len() as usize > len_before);
        // 一次写多个、顺带移除一个
        let r = patch(
            &path,
            &[
                ("layout.json", b"{\"version\":2}"),
                ("robot.urdf", b"<robot/>"),
            ],
            &["manifest.json"],
        )
        .unwrap();
        assert_eq!((r.entries_before, r.entries_after), (5, 6));
        assert_eq!(
            names(&path),
            [
                "index.bin",
                "tracks/track-000-pack-00000.bin",
                "dicts/dict-001.zdict",
                "annotations.json",
                "layout.json",
                "robot.urdf"
            ]
        );
        assert_eq!(entry_bytes(&path, "layout.json"), b"{\"version\":2}");
        assert_eq!(entry_bytes(&path, "robot.urdf"), b"<robot/>");
        // 没有要改的：不写文件
        let len = std::fs::metadata(&path).unwrap().len();
        let r = patch(&path, &[], &["nope.json"]).unwrap();
        assert_eq!(r.entries_after, 6);
        assert_eq!(std::fs::metadata(&path).unwrap().len(), len);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}

#[test]
fn sidecar_write_is_rolled_back_after_an_interruption() {
    let path = bundle_on_disk("append", false);
    patch(&path, &[("layout.json", b"{\"version\":2}")], &[]).unwrap();
    let patched = std::fs::read(&path).unwrap();
    let journal = path.with_file_name("pkg.xvp.journal");
    // 模拟写到一半被打断：记号还在，文件末尾多出半截（新 EOCD 还没落盘）
    std::fs::write(&journal, patched.len().to_string()).unwrap();
    let mut broken = patched.clone();
    broken.extend_from_slice(&[0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]);
    std::fs::write(&path, &broken).unwrap();
    assert_eq!(
        names(&path),
        names_of(&patched),
        "半截结构不影响改动前的目录"
    );
    // 下次再改：先截回改动前的长度，再写新的
    let r = patch(&path, &[("layout.json", b"{\"version\":2,\"n\":1}")], &[]).unwrap();
    assert!(r.rolled_back);
    assert!(!journal.exists());
    assert_eq!(
        entry_bytes(&path, "layout.json"),
        b"{\"version\":2,\"n\":1}"
    );
    let whole = std::fs::read(&path).unwrap();
    assert!(whole.starts_with(&patched));
    BundleReader::parse(&whole).unwrap().verify_all().unwrap();
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

fn names_of(bytes: &[u8]) -> Vec<String> {
    parse_central_dir(bytes)
        .unwrap()
        .into_iter()
        .map(|e| e.name)
        .collect()
}

#[test]
fn sidecar_patch_rejects_bad_input_without_touching_the_file() {
    let path = bundle_on_disk("bad-input", false);
    let original = std::fs::read(&path).unwrap();
    // 一次给两个同名条目
    let e = patch(&path, &[("a.json", b"1"), ("a.json", b"2")], &[]).unwrap_err();
    assert!(e.to_string().contains("duplicate"), "{e}");
    assert_eq!(std::fs::read(&path).unwrap(), original);
    assert!(!path.with_file_name("pkg.xvp.journal").exists());
    // 不是 bundle 的文件
    let junk = path.with_file_name("junk.bin");
    std::fs::write(&junk, b"not a zip at all").unwrap();
    assert!(patch(&junk, &[("a.json", b"1")], &[]).is_err());
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}
