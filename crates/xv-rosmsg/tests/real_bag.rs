//! 真实 bag/db3 集成测试（依赖 tests/ros/fixtures，缺失时跳过）。
//! 生成：python3 tests/ros/scripts/gen_data.py

use std::collections::BTreeMap;
use std::io::BufReader;
use std::path::Path;

fn fixture(name: &str) -> Option<std::path::PathBuf> {
    let p = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/ros/fixtures")
        .join(name);
    p.exists().then_some(p)
}

/// 读 bag 全部记录，返回 (去重后的 connections, 消息数)。
/// 顶层 conn 记录只有 id/topic（索引），类型定义在 chunk 内 → 有类型者优先。
fn read_bag(path: &Path) -> (Vec<xv_rosmsg::BagConnection>, usize) {
    let f = std::fs::File::open(path).unwrap();
    let mut r = xv_rosmsg::BagReader::new(BufReader::new(f)).unwrap();
    let mut conns: BTreeMap<u32, xv_rosmsg::BagConnection> = BTreeMap::new();
    let mut msgs = 0usize;

    fn merge(c: xv_rosmsg::BagConnection, m: &mut BTreeMap<u32, xv_rosmsg::BagConnection>) {
        match m.get(&c.id) {
            Some(e) if !e.msg_type.is_empty() => {}
            _ => {
                m.insert(c.id, c);
            }
        }
    }

    while let Some(rec) = r.next_merged_record().unwrap() {
        match rec.op().as_str() {
            "conn" => {
                if let Some(c) = rec.as_connection() {
                    merge(c, &mut conns);
                }
            }
            "msg" => msgs += 1,
            "chunk" => {
                let (comp, records) = xv_rosmsg::parse_chunk(&rec).expect("chunk 应可解压");
                assert_ne!(
                    comp,
                    xv_rosmsg::Compression::Unsupported,
                    "不支持的压缩格式"
                );
                for rr in records {
                    match rr.op().as_str() {
                        "conn" => {
                            if let Some(c) = rr.as_connection() {
                                merge(c, &mut conns);
                            }
                        }
                        "msg" => msgs += 1,
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    (conns.into_values().collect(), msgs)
}

#[test]
fn read_simple_bag() {
    let Some(path) = fixture("simple.bag") else {
        eprintln!("跳过：fixtures/simple.bag 不存在（先跑 gen_data.py）");
        return;
    };
    let (conns, msgs) = read_bag(&path);
    assert_eq!(conns.len(), 3, "应有 3 个 connection");
    let topics: Vec<&str> = conns.iter().map(|c| c.topic.as_str()).collect();
    for want in ["/test/int", "/test/str", "/test/pose"] {
        assert!(topics.contains(&want), "缺少 {want}，实际 {topics:?}");
    }
    assert_eq!(msgs, 300, "应有 300 条消息（100×3）");
    for c in &conns {
        assert!(!c.msg_type.is_empty(), "类型不应为空：{c:?}");
        assert!(!c.msg_def.is_empty(), "定义不应为空：{c:?}");
        assert!(!c.md5sum.is_empty(), "md5 不应为空：{c:?}");
    }
    eprintln!("✓ simple.bag：{} 连接 / {} 消息", conns.len(), msgs);
}

#[test]
fn read_compressed_bags() {
    for name in ["simple_lz4.bag", "simple_bz2.bag"] {
        let Some(path) = fixture(name) else {
            eprintln!("跳过 {name}");
            continue;
        };
        let (conns, msgs) = read_bag(&path);
        assert_eq!(conns.len(), 3, "{name} 应有 3 个 connection");
        assert_eq!(msgs, 300, "{name} 应有 300 条消息");
        eprintln!("✓ {name}：{} 连接 / {} 消息", conns.len(), msgs);
    }
}

#[test]
fn read_pointcloud_db3() {
    let Some(path) = fixture("pointcloud.db3") else {
        eprintln!("跳过：pointcloud.db3 不存在");
        return;
    };
    let r = xv_rosmsg::Db3Reader::open(&path).unwrap();
    let topics = r.topics().unwrap();
    assert_eq!(topics.len(), 1);
    assert_eq!(topics[0].name, "/lidar/points");
    assert!(
        topics[0].msg_type.contains("PointCloud2"),
        "{:?}",
        topics[0]
    );
    assert_eq!(topics[0].serialization_format, "cdr");

    assert_eq!(r.message_count().unwrap(), 100, "应有 100 帧");
    let (a, b) = r.time_range().unwrap().expect("应有时间范围");
    assert!(b > a);

    let msgs = r.messages(Some(topics[0].id), 5).unwrap();
    assert_eq!(msgs.len(), 5);
    assert!(msgs[0].data.len() > 1000, "CDR 数据应有内容");
    eprintln!("✓ pointcloud.db3：100 条，范围 ({a}, {b})");
}

#[test]
fn read_markers_db3() {
    let Some(path) = fixture("markers.db3") else {
        eprintln!("跳过：markers.db3 不存在");
        return;
    };
    let r = xv_rosmsg::Db3Reader::open(&path).unwrap();
    let topics = r.topics().unwrap();
    assert_eq!(topics[0].name, "/markers");
    assert!(topics[0].msg_type.contains("MarkerArray"));
    let msgs = r.messages(None, 10).unwrap();
    assert_eq!(msgs.len(), 1);
    assert!(!msgs[0].data.is_empty());
    eprintln!("✓ markers.db3：{} 字节", msgs[0].data.len());
}

#[test]
fn read_misc_db3() {
    let Some(path) = fixture("misc.db3") else {
        eprintln!("跳过：misc.db3 不存在");
        return;
    };
    let r = xv_rosmsg::Db3Reader::open(&path).unwrap();
    let topics = r.topics().unwrap();
    let names: Vec<&str> = topics.iter().map(|t| t.name.as_str()).collect();
    // 与 tests/ros/scripts/gen_data.py 的 gen_misc_db3 一致：每个话题一条
    for want in ["/scan", "/path", "/map", "/tf", "/tf_static"] {
        assert!(names.contains(&want), "缺少 {want}，实际 {names:?}");
    }
    assert_eq!(r.message_count().unwrap(), 5);
    eprintln!("✓ misc.db3：{:?}", names);
}

#[test]
fn read_images_db3() {
    let Some(path) = fixture("images.db3") else {
        eprintln!("跳过：images.db3 不存在");
        return;
    };
    let r = xv_rosmsg::Db3Reader::open(&path).unwrap();
    let topics = r.topics().unwrap();
    let names: Vec<&str> = topics.iter().map(|t| t.name.as_str()).collect();
    // 与 tests/ros/scripts/gen_data.py 的 gen_images_db3 一致：每个话题一条
    for want in [
        "/cam/rgb",
        "/cam/bgr",
        "/cam/mono",
        "/cam/depth",
        "/cam/compressed",
    ] {
        assert!(names.contains(&want), "缺少 {want}，实际 {names:?}");
    }
    for t in &topics {
        let want = if t.name == "/cam/compressed" {
            "CompressedImage"
        } else {
            "sensor_msgs/msg/Image"
        };
        assert!(
            t.msg_type.contains(want),
            "{} 的类型是 {}",
            t.name,
            t.msg_type
        );
    }
    assert_eq!(r.message_count().unwrap(), 5);
    eprintln!("✓ images.db3：{:?}", names);
}
