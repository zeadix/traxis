//! bag / db3 → MCAP 归一化（P1b）。
//!
//! 策略：把 ROS 数据源转成标准 MCAP 临时文件，再复用现有 MCAP → XVP 管线
//! （自动获得视频转码、cell 压缩、索引、预计算摘要等全部能力）。

use std::path::{Path, PathBuf};

use xv_record::{McapRecorder, RecordOptions, RecordingChannel, RecordingMessage};

/// 数据源类型。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RosSourceKind {
    Bag,
    Db3,
}

/// 按扩展名识别（`.bag` / `.db3` / `.mcap`）。
pub fn detect(path: &Path) -> Option<RosSourceKind> {
    match path
        .extension()
        .and_then(|e| e.to_str())?
        .to_ascii_lowercase()
        .as_str()
    {
        "bag" => Some(RosSourceKind::Bag),
        "db3" => Some(RosSourceKind::Db3),
        _ => None,
    }
}

#[derive(Debug, Default)]
pub struct NormalizeStats {
    pub topics: usize,
    pub messages: u64,
    pub bytes: u64,
    /// 找不到消息定义的消息类型。这些通道转出来无法解码，调用方应提示用户。
    pub schemas_without_definition: Vec<String>,
}

/// F3：把 bag/db3 规范化成 MCAP 字节（内存流，无临时文件——wasm/桌面通用）。
pub fn to_mcap_bytes(src: &Path, kind: RosSourceKind) -> Result<(Vec<u8>, NormalizeStats), String> {
    let mut rec = McapRecorder::start_in_memory(RecordOptions::default())
        .map_err(|e| format!("创建内存 MCAP 失败：{e}"))?;
    let mut stats = NormalizeStats::default();
    match kind {
        RosSourceKind::Bag => import_bag(src, &mut rec, &mut stats)?,
        #[cfg(feature = "ros-native")]
        RosSourceKind::Db3 => import_db3(src, &mut rec, &mut stats)?,
        #[cfg(not(feature = "ros-native"))]
        RosSourceKind::Db3 => {
            return Err(
                "db3 导入需要原生构建（sqlite 为 C 依赖；wasm 用 --no-default-features 时不可用）"
                    .into(),
            )
        }
    }
    let bytes = rec
        .finish_into_vec()
        .map_err(|e| format!("写入 MCAP 失败：{e}"))?;
    Ok((bytes, stats))
}

/// F3：从内存字节规范化 bag（wasm 用；db3 需 sqlite 仅原生）。
pub fn to_mcap_bytes_from_bytes(
    bytes: Vec<u8>,
    kind: RosSourceKind,
) -> Result<(Vec<u8>, NormalizeStats), String> {
    match kind {
        RosSourceKind::Bag => {
            let mut rec = McapRecorder::start_in_memory(RecordOptions::default())
                .map_err(|e| format!("创建内存 MCAP 失败：{e}"))?;
            let mut stats = NormalizeStats::default();
            import_bag_from_reader(std::io::Cursor::new(bytes), &mut rec, &mut stats)?;
            let out = rec
                .finish_into_vec()
                .map_err(|e| format!("写入 MCAP 失败：{e}"))?;
            Ok((out, stats))
        }
        RosSourceKind::Db3 => Err("db3 导入需要原生构建（sqlite 为 C 依赖）".into()),
    }
}

/// 把 bag/db3 转成 MCAP 临时文件，返回 (路径, 统计)。
/// 调用方负责删除临时文件。
pub fn to_mcap(src: &Path, kind: RosSourceKind) -> Result<(PathBuf, NormalizeStats), String> {
    let out_path = std::env::temp_dir().join(format!(
        "xv_rosimport_{}_{}.mcap",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let mut rec = McapRecorder::<std::fs::File>::start(&out_path, RecordOptions::default())
        .map_err(|e| format!("创建临时 MCAP 失败：{e}"))?;
    let mut stats = NormalizeStats::default();

    let result = match kind {
        RosSourceKind::Bag => import_bag(src, &mut rec, &mut stats),
        #[cfg(feature = "ros-native")]
        RosSourceKind::Db3 => import_db3(src, &mut rec, &mut stats),
        #[cfg(not(feature = "ros-native"))]
        RosSourceKind::Db3 => Err(
            "db3 导入需要原生构建（sqlite 为 C 依赖；wasm 用 --no-default-features 时不可用）"
                .into(),
        ),
    };
    if let Err(error) =
        result.and_then(|_| rec.finish().map_err(|e| format!("写入 MCAP 失败：{e}")))
    {
        // An abandoned normalization has no resumable journal. Remove only
        // this invocation's temporary recorder file, never the input.
        let _ = std::fs::remove_file(out_path.with_extension("mcap.partial"));
        return Err(error);
    }
    Ok((out_path, stats))
}

fn import_bag<W: std::io::Write + std::io::Seek + xv_record::SinkPersist>(
    src: &Path,
    rec: &mut McapRecorder<W>,
    stats: &mut NormalizeStats,
) -> Result<(), String> {
    let f = std::fs::File::open(src).map_err(|e| format!("打开 bag 失败：{e}"))?;
    import_bag_from_reader(std::io::BufReader::new(f), rec, stats)
}

fn import_bag_from_reader<
    R: std::io::Read,
    W: std::io::Write + std::io::Seek + xv_record::SinkPersist,
>(
    reader: R,
    rec: &mut McapRecorder<W>,
    stats: &mut NormalizeStats,
) -> Result<(), String> {
    use std::collections::HashMap;
    use std::io::BufReader;
    use xv_rosmsg::{parse_chunk, BagReader};

    let mut r = BagReader::new(BufReader::new(reader))?;

    // 先收集 connection（bag 中 connection 记录通常在最前）
    let mut conns: HashMap<u32, (u16, String, String, String)> = HashMap::new(); // id -> (chan_id, topic, type, def)
    let mut next_chan = 0u16;
    let mut next_schema = 0u16;
    let mut seq: HashMap<u16, u32> = HashMap::new();
    let mut pending: Vec<(u32, u64, Vec<u8>)> = Vec::new();

    while let Some(rec_ord) = r.next_merged_record()? {
        match rec_ord.op().as_str() {
            "conn" => {
                if let Some(c) = rec_ord.as_connection() {
                    // 顶层 conn 记录只有 id/topic（索引），类型定义在 chunk 内的 conn 记录里
                    if c.msg_type.is_empty() && conns.contains_key(&c.id) {
                        continue;
                    }
                    if conns.contains_key(&c.id) {
                        continue;
                    }
                    let chan = next_chan;
                    next_chan += 1;
                    let schema = next_schema;
                    next_schema += 1;
                    rec.add_schema(schema, &c.msg_type, "ros1msg", c.msg_def.as_bytes())
                        .map_err(|e| format!("写 schema 失败：{e}"))?;
                    rec.add_channel(RecordingChannel {
                        id: chan,
                        schema_id: schema,
                        topic: c.topic.clone(),
                        message_encoding: "ros1".into(),
                        track_id: 0,
                    })
                    .map_err(|e| format!("写 channel 失败：{e}"))?;
                    conns.insert(c.id, (chan, c.topic, c.msg_type, c.msg_def));
                    stats.topics += 1;
                }
            }
            "chunk" => {
                let (_comp, records) = parse_chunk(&rec_ord)?;
                for rr in records {
                    if rr.op() == "conn" {
                        if let Some(c) = rr.as_connection() {
                            if !c.msg_type.is_empty() && !conns.contains_key(&c.id) {
                                let chan = next_chan;
                                next_chan += 1;
                                let schema = next_schema;
                                next_schema += 1;
                                rec.add_schema(
                                    schema,
                                    &c.msg_type,
                                    "ros1msg",
                                    c.msg_def.as_bytes(),
                                )
                                .map_err(|e| format!("写 schema 失败：{e}"))?;
                                rec.add_channel(RecordingChannel {
                                    id: chan,
                                    schema_id: schema,
                                    topic: c.topic.clone(),
                                    message_encoding: "ros1".into(),
                                    track_id: 0,
                                })
                                .map_err(|e| format!("写 channel 失败：{e}"))?;
                                conns.insert(c.id, (chan, c.topic, c.msg_type, c.msg_def));
                                stats.topics += 1;
                            }
                        }
                    } else if let Some((cid, t, data)) = rr.as_message() {
                        pending.push((cid, t, data));
                    }
                }
            }
            "msg" => {
                if let Some((cid, t, data)) = rec_ord.as_message() {
                    pending.push((cid, t, data));
                }
            }
            _ => {}
        }
    }

    // 写消息（connection 全部就绪后）
    for (cid, t, data) in pending {
        let Some((chan, _, _, _)) = conns.get(&cid) else {
            continue;
        };
        let s = seq.entry(*chan).or_insert(0);
        rec.record_message(RecordingMessage {
            channel_id: *chan,
            sequence: *s,
            log_time_ns: t,
            publish_time_ns: t,
            data,
        })
        .map_err(|e| format!("写消息失败：{e}"))?;
        *s += 1;
        stats.messages += 1;
    }
    Ok(())
}

#[cfg(feature = "ros-native")]
fn import_db3<W: std::io::Write + std::io::Seek + xv_record::SinkPersist>(
    src: &Path,
    rec: &mut McapRecorder<W>,
    stats: &mut NormalizeStats,
) -> Result<(), String> {
    use std::collections::HashMap;
    use xv_rosmsg::Db3Reader;

    let r = Db3Reader::open(src)?;
    let topics = r.topics()?;
    let defs = r.message_definitions()?;
    let mut map: HashMap<i64, u16> = HashMap::new();
    let mut seq: HashMap<u16, u32> = HashMap::new();
    for (i, t) in topics.iter().enumerate() {
        let chan = i as u16;
        // db3 的 type 形如 sensor_msgs/msg/LaserScan；schema 名保留原样
        let definition = defs
            .iter()
            .find(|d| d.topic_type == t.msg_type)
            .filter(|d| !d.data.is_empty());
        let (encoding, data): (&str, &[u8]) = match definition {
            Some(d) => (
                if d.encoding.is_empty() {
                    "ros2msg"
                } else {
                    d.encoding.as_str()
                },
                d.data.as_slice(),
            ),
            None => {
                // 没有定义就解不了码；仍然建一个空 schema，让通道存在且问题可见
                stats.schemas_without_definition.push(t.msg_type.clone());
                ("ros2msg", &[])
            }
        };
        rec.add_schema(chan, &t.msg_type, encoding, data)
            .map_err(|e| format!("写 schema 失败：{e}"))?;
        rec.add_channel(RecordingChannel {
            id: chan,
            schema_id: chan,
            topic: t.name.clone(),
            message_encoding: t.serialization_format.clone(),
            track_id: 0,
        })
        .map_err(|e| format!("写 channel 失败：{e}"))?;
        map.insert(t.id, chan);
        stats.topics += 1;
    }

    // 逐条读、逐条写：内存里只有当前这条消息（原先整份读进内存再分批走，大体积 .db3 的内存没有上界）
    r.stream_messages(None, None, |m| {
        let Some(chan) = map.get(&m.topic_id) else {
            return Ok(());
        };
        let s = seq.entry(*chan).or_insert(0);
        rec.record_message(RecordingMessage {
            channel_id: *chan,
            sequence: *s,
            log_time_ns: m.time_ns,
            publish_time_ns: m.time_ns,
            data: m.data,
        })
        .map_err(|e| format!("写消息失败：{e}"))?;
        *s += 1;
        stats.messages += 1;
        Ok(())
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bag_record(op: &str, extra: &[(&str, &[u8])], data: &[u8]) -> Vec<u8> {
        let mut hdr = Vec::new();
        let mut push = |k: &str, v: &[u8]| {
            let mut f = format!("{k}=").into_bytes();
            f.extend_from_slice(v);
            hdr.extend((f.len() as u32).to_le_bytes());
            hdr.extend(f);
        };
        let opcode: u8 = match op {
            "conn" => 0x07,
            "msg" => 0x02,
            "chunk" => 0x05,
            "chunk_info" => 0x06,
            "bag_header" => 0x03,
            "index_data" => 0x04,
            other => panic!("未知 op：{other}"),
        };
        push("op", &[opcode]);
        for (k, v) in extra {
            push(k, v);
        }
        let mut out = Vec::new();
        out.extend((hdr.len() as u32).to_le_bytes());
        out.extend(hdr);
        out.extend((data.len() as u32).to_le_bytes());
        out.extend(data);
        out
    }

    /// 构造最小 bag：1 个 connection + 2 条消息。
    fn make_bag() -> Vec<u8> {
        let mut buf = Vec::new();
        buf.extend(b"#ROSBAG V2.0\n");
        let conn_id = 3u32.to_le_bytes();
        buf.extend(bag_record(
            "conn",
            &[
                ("conn", &conn_id),
                ("topic", b"/scan"),
                ("type", b"sensor_msgs/LaserScan"),
                ("message_definition", b"float32 range\n"),
            ],
            b"",
        ));
        for i in 0..2u32 {
            let mut t = Vec::new();
            t.extend((100u32 + i).to_le_bytes());
            t.extend(0u32.to_le_bytes());
            buf.extend(bag_record(
                "msg",
                &[("conn", &conn_id), ("time", &t)],
                &i.to_le_bytes(),
            ));
        }
        buf
    }

    #[test]
    fn bag_to_mcap_normalize() {
        let path = std::env::temp_dir().join(format!("xv_imp_test_{}.bag", std::process::id()));
        std::fs::write(&path, make_bag()).unwrap();
        let (out, stats) = to_mcap(&path, RosSourceKind::Bag).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(stats.topics, 1);
        assert_eq!(stats.messages, 2);
        // 产出的 MCAP 可被现有读取器解析
        let summary = xv_mcap::read_summary(&out).expect("归一化 MCAP 应可读");
        assert_eq!(summary.channels.len(), 1);
        assert_eq!(summary.channels[0].topic, "/scan");
        assert_eq!(summary.schemas.len(), 1);
        assert_eq!(summary.schemas[0].name, "sensor_msgs/LaserScan");
        let _ = std::fs::remove_file(&out);
    }

    #[test]
    fn detect_kind() {
        assert_eq!(detect(Path::new("a.bag")), Some(RosSourceKind::Bag));
        assert_eq!(detect(Path::new("a.db3")), Some(RosSourceKind::Db3));
        assert_eq!(detect(Path::new("a.mcap")), None);
    }

    #[cfg(not(feature = "ros-native"))]
    #[test]
    fn db3_without_sqlite_returns_an_explicit_error() {
        let source = temp_db3("unsupported");
        write_db3(&source, true);
        let before = std::fs::read(&source).unwrap();
        let err = to_mcap(&source, RosSourceKind::Db3).unwrap_err();
        assert!(err.contains("sqlite"));
        assert_eq!(std::fs::read(&source).unwrap(), before);
        std::fs::remove_file(source).unwrap();
    }

    fn temp_db3(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!("xv_imp_{tag}_{}.db3", std::process::id()))
    }

    /// 造一个最小 db3（表结构同 rosbag2）：1 个 Int32 topic、1 条消息。
    /// `with_definitions` 对应较新的录制（消息定义在 message_definitions 表）。
    fn write_db3(path: &Path, with_definitions: bool) {
        use rusqlite::Connection;
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE topics(id INTEGER PRIMARY KEY, name TEXT, type TEXT, serialization_format TEXT, offered_qos_profiles TEXT);
             CREATE TABLE messages(id INTEGER PRIMARY KEY, topic_id INTEGER, timestamp INTEGER, data BLOB);
             INSERT INTO topics VALUES (1, '/int', 'std_msgs/msg/Int32', 'cdr', '');
             INSERT INTO messages VALUES (1, 1, 1000000000, x'00010000');",
        )
        .unwrap();
        if with_definitions {
            conn.execute_batch(
                "CREATE TABLE message_definitions(id INTEGER PRIMARY KEY, topic_type TEXT, encoding TEXT, encoded_message_definition TEXT, type_description_hash TEXT);
                 INSERT INTO message_definitions VALUES (1, 'std_msgs/msg/Int32', 'ros2msg', 'int32 data', NULL);",
            )
            .unwrap();
        }
    }

    #[cfg(feature = "ros-native")]
    #[test]
    fn db3_to_mcap_carries_message_definitions() {
        let src = temp_db3("defs");
        write_db3(&src, true);
        let (out, stats) = to_mcap(&src, RosSourceKind::Db3).unwrap();
        let _ = std::fs::remove_file(&src);
        assert_eq!(stats.messages, 1);
        assert!(
            stats.schemas_without_definition.is_empty(),
            "{:?}",
            stats.schemas_without_definition
        );

        let summary = xv_mcap::read_summary(&out).expect("归一化 MCAP 应可读");
        let schema = summary
            .schemas
            .iter()
            .find(|s| s.name == "std_msgs/msg/Int32")
            .expect("应有 Int32 的 schema");
        assert_eq!(schema.encoding, "ros2msg");
        assert_eq!(schema.data, b"int32 data".to_vec());
        let _ = std::fs::remove_file(&out);
    }

    /// R10-5：两万条的 db3 全部转进去、按时间排好——转换逐条读、逐条写，不把整份录制读进内存。
    #[cfg(feature = "ros-native")]
    #[test]
    fn db3_import_streams_every_message_in_time_order() {
        let src = temp_db3("many");
        write_db3(&src, true);
        {
            let conn = rusqlite::Connection::open(&src).unwrap();
            conn.execute_batch(
                "INSERT INTO messages(id, topic_id, timestamp, data)
                   WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19999)
                   SELECT i + 2, 1, 2000000000 + CASE WHEN i % 2 = 0 THEN i ELSE 40000 - i END, x'000100000500000000' FROM n;",
            )
            .unwrap();
        }
        let (out, stats) = to_mcap(&src, RosSourceKind::Db3).unwrap();
        let _ = std::fs::remove_file(&src);
        assert_eq!(stats.messages, 20_001);

        let (mut n, mut last) = (0usize, 0u64);
        for m in xv_mcap::MessageStream::open(&out).unwrap() {
            let m = m.unwrap();
            assert!(m.log_time_ns >= last, "消息应按时间写入");
            last = m.log_time_ns;
            n += 1;
        }
        assert_eq!(n, 20_001);
        let _ = std::fs::remove_file(&out);
    }

    #[cfg(feature = "ros-native")]
    #[test]
    fn db3_without_definitions_is_reported() {
        let src = temp_db3("nodefs");
        write_db3(&src, false);
        let (out, stats) = to_mcap(&src, RosSourceKind::Db3).unwrap();
        let _ = std::fs::remove_file(&src);
        // 缺定义要被如实报告；通道与消息照常保留
        assert_eq!(
            stats.schemas_without_definition,
            vec!["std_msgs/msg/Int32".to_string()]
        );
        assert_eq!((stats.topics, stats.messages), (1, 1));

        let summary = xv_mcap::read_summary(&out).expect("归一化 MCAP 应可读");
        assert!(summary
            .schemas
            .iter()
            .any(|s| s.name == "std_msgs/msg/Int32" && s.data.is_empty()));
        let _ = std::fs::remove_file(&out);
    }
}
