//! ROS2 .db3 读取（sqlite3 record 存储）。
//!
//! 表结构（rosbag2 sqlite3 插件）：
//! - `topics(id INTEGER, name TEXT, type TEXT, serialization_format TEXT, ...)`
//! - `messages(id INTEGER, topic_id INTEGER, timestamp INTEGER, data BLOB)`
//! - `metadata` / `schema` 视版本而定
//!
//! 时间戳单位为纳秒（ROS2）。

use rusqlite::{Connection, OpenFlags};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Db3Topic {
    pub id: i64,
    pub name: String,
    pub msg_type: String,
    pub serialization_format: String,
}

#[derive(Clone, Debug)]
pub struct Db3Message {
    pub topic_id: i64,
    pub time_ns: u64,
    pub data: Vec<u8>,
}

/// 一条消息定义。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Db3MessageDefinition {
    /// 形如 `sensor_msgs/msg/LaserScan`。
    pub topic_type: String,
    /// `ros2msg` / `ros2idl` 等。
    pub encoding: String,
    /// 定义文本。
    pub data: Vec<u8>,
}

pub struct Db3Reader {
    conn: Connection,
}

/// 读「定义文本」列。rosbag2 的 C++ 实现写 BLOB，Python 工具（如 rosbags）写 TEXT；
/// rusqlite 的 `Vec<u8>` 只接受 BLOB，所以两种都试。
fn text_or_blob(r: &rusqlite::Row, idx: usize) -> rusqlite::Result<Vec<u8>> {
    match r.get::<_, Option<Vec<u8>>>(idx) {
        Ok(Some(v)) => Ok(v),
        Ok(None) => Ok(Vec::new()),
        Err(_) => Ok(r
            .get::<_, Option<String>>(idx)?
            .map(String::into_bytes)
            .unwrap_or_default()),
    }
}

impl Db3Reader {
    /// 以只读方式打开（不修改源文件）。
    /// `path` 可以是 .db3 文件，也可以是 rosbag2 目录（自动查找其中唯一的 .db3）。
    pub fn open(path: &std::path::Path) -> Result<Self, String> {
        let file = if path.is_dir() {
            let mut found: Vec<std::path::PathBuf> = std::fs::read_dir(path)
                .map_err(|e| format!("读取目录失败：{e}"))?
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| p.extension().map(|e| e == "db3").unwrap_or(false))
                .collect();
            found.sort();
            found
                .into_iter()
                .next()
                .ok_or_else(|| format!("目录中无 .db3 文件：{}", path.display()))?
        } else {
            path.to_path_buf()
        };
        let conn = Connection::open_with_flags(&file, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| format!("打开 db3 失败（{}）：{e}", file.display()))?;
        Ok(Self { conn })
    }

    /// 从内存字节打开（测试/流式）。
    pub fn open_bytes(bytes: &[u8]) -> Result<Self, String> {
        // 写临时文件（rusqlite 无内存 VFS 的便捷 API）
        let dir = std::env::temp_dir();
        let path = dir.join(format!(
            "xv_rosmsg_{}_{}.db3",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::write(&path, bytes).map_err(|e| format!("写临时 db3 失败：{e}"))?;
        let conn = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| format!("打开 db3 失败：{e}"))?;
        let _ = std::fs::remove_file(&path); // 打开后删除（unix 语义）
        Ok(Self { conn })
    }

    /// topics 表。
    pub fn topics(&self) -> Result<Vec<Db3Topic>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, name, type, serialization_format FROM topics ORDER BY id")
            .map_err(|e| format!("查询 topics 失败：{e}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Db3Topic {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    msg_type: r.get(2)?,
                    serialization_format: r.get(3)?,
                })
            })
            .map_err(|e| format!("读取 topics 失败：{e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| format!("行解析失败：{e}"))?);
        }
        Ok(out)
    }

    /// 消息总数。
    pub fn message_count(&self) -> Result<u64, String> {
        self.conn
            .query_row("SELECT COUNT(*) FROM messages", [], |r| r.get::<_, i64>(0))
            .map(|n| n as u64)
            .map_err(|e| format!("统计消息失败：{e}"))
    }

    /// 时间范围 [min, max]（纳秒）；空表返回 None。
    pub fn time_range(&self) -> Result<Option<(u64, u64)>, String> {
        self.conn
            .query_row(
                "SELECT MIN(timestamp), MAX(timestamp) FROM messages",
                [],
                |r| {
                    let min: Option<i64> = r.get(0)?;
                    let max: Option<i64> = r.get(1)?;
                    Ok((min, max))
                },
            )
            .map(|(a, b)| match (a, b) {
                (Some(a), Some(b)) => Some((a as u64, b as u64)),
                _ => None,
            })
            .map_err(|e| format!("查询时间范围失败：{e}"))
    }

    /// 按时间顺序读消息（可指定 topic 过滤），收进一个数组。
    /// 要把整份录制过一遍的（转换）用 [`Db3Reader::stream_messages`]：那个每次只在内存里留当前这一条。
    pub fn messages(&self, topic_id: Option<i64>, limit: usize) -> Result<Vec<Db3Message>, String> {
        let mut out = Vec::new();
        self.stream_messages(topic_id, Some(limit as u64), |m| {
            out.push(m);
            Ok(())
        })?;
        Ok(out)
    }

    /// 按时间顺序逐条读消息，每读到一条就交给 `visit`：内存里始终只有当前这一条，
    /// 多大的 .db3 都不会整份读进来。`visit` 返回 Err 时停下来，原样返回那个错误。
    /// `limit` 为 None 时不限条数。
    pub fn stream_messages(
        &self,
        topic_id: Option<i64>,
        limit: Option<u64>,
        mut visit: impl FnMut(Db3Message) -> Result<(), String>,
    ) -> Result<(), String> {
        // rosbag2 在 timestamp 上建了索引，ORDER BY 走索引，不用先把整张表排一遍
        let sql = match topic_id {
            Some(_) => "SELECT topic_id, timestamp, data FROM messages WHERE topic_id = ?1 ORDER BY timestamp LIMIT ?2",
            None => "SELECT topic_id, timestamp, data FROM messages ORDER BY timestamp LIMIT ?1",
        };
        let mut stmt = self
            .conn
            .prepare(sql)
            .map_err(|e| format!("准备查询失败：{e}"))?;
        let limit = limit.unwrap_or(i64::MAX as u64).min(i64::MAX as u64) as i64;
        let mut rows = match topic_id {
            Some(t) => stmt
                .query(rusqlite::params![t, limit])
                .map_err(|e| format!("查询消息失败：{e}"))?,
            None => stmt
                .query(rusqlite::params![limit])
                .map_err(|e| format!("查询消息失败：{e}"))?,
        };
        while let Some(r) = rows.next().map_err(|e| format!("读取消息失败：{e}"))? {
            let m = Db3Message {
                topic_id: r.get(0).map_err(|e| format!("行解析失败：{e}"))?,
                time_ns: r.get::<_, i64>(1).map_err(|e| format!("行解析失败：{e}"))? as u64,
                data: r.get(2).map_err(|e| format!("行解析失败：{e}"))?,
            };
            visit(m)?;
        }
        Ok(())
    }

    /// 消息定义（类型名 → 编码与定义文本）。
    ///
    /// rosbag2 有两种存放位置，取决于录制工具与版本：
    /// - `message_definitions(topic_type, encoding, encoded_message_definition)`（较新）
    /// - `types(id, name, encoding, data)`（较旧）
    ///
    /// 新表优先：同一种类型两边都有时取新表的。两张表都没有时返回空——
    /// 这种数据源转出的包无法解码消息，调用方应提示用户。
    pub fn message_definitions(&self) -> Result<Vec<Db3MessageDefinition>, String> {
        let mut out: Vec<Db3MessageDefinition> = Vec::new();
        if self.has_table("message_definitions")? {
            // 定义文本的列名随版本有差异
            let cols = self.columns("message_definitions")?;
            let type_col = Self::pick_column(&cols, &["topic_type", "type"], "topic_type");
            let data_col = Self::pick_column(
                &cols,
                &["encoded_message_definition", "data"],
                "encoded_message_definition",
            );
            // 列名只取自上面的白名单
            let sql = format!("SELECT {type_col}, encoding, {data_col} FROM message_definitions");
            let mut stmt = self
                .conn
                .prepare(&sql)
                .map_err(|e| format!("查询 message_definitions 失败：{e}"))?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(Db3MessageDefinition {
                        topic_type: r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                        encoding: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                        data: text_or_blob(r, 2)?,
                    })
                })
                .map_err(|e| format!("读取 message_definitions 失败：{e}"))?;
            for r in rows {
                out.push(r.map_err(|e| format!("行解析失败：{e}"))?);
            }
        }
        if self.has_table("types")? {
            let mut stmt = self
                .conn
                .prepare("SELECT name, encoding, data FROM types")
                .map_err(|e| format!("查询 types 失败：{e}"))?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(Db3MessageDefinition {
                        topic_type: r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                        encoding: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                        data: text_or_blob(r, 2)?,
                    })
                })
                .map_err(|e| format!("读取 types 失败：{e}"))?;
            for r in rows {
                let d = r.map_err(|e| format!("行解析失败：{e}"))?;
                if out.iter().any(|x| x.topic_type == d.topic_type) {
                    continue;
                }
                out.push(d);
            }
        }
        Ok(out)
    }

    fn has_table(&self, table: &str) -> Result<bool, String> {
        self.conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                [table],
                |r| r.get::<_, i64>(0),
            )
            .map(|n| n > 0)
            .map_err(|e| format!("查询 sqlite_master 失败：{e}"))
    }

    /// 表的列名。
    fn columns(&self, table: &str) -> Result<Vec<String>, String> {
        let mut stmt = self
            .conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .map_err(|e| format!("查询表结构失败：{e}"))?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(1))
            .map_err(|e| format!("读取表结构失败：{e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| format!("行解析失败：{e}"))?);
        }
        Ok(out)
    }

    /// 取候选列名里第一个实际存在的；都不存在时用 `fallback`（让后续查询报出明确的错）。
    fn pick_column(
        cols: &[String],
        candidates: &[&'static str],
        fallback: &'static str,
    ) -> &'static str {
        candidates
            .iter()
            .copied()
            .find(|c| cols.iter().any(|x| x.as_str() == *c))
            .unwrap_or(fallback)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_db3() -> Vec<u8> {
        make_db3_with("")
    }

    /// 在基础表（topics + messages，1 个 LaserScan topic）之上执行额外的 SQL。
    fn make_db3_with(extra_sql: &str) -> Vec<u8> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("xv_db3_src_{}_{}.db3", std::process::id(), n));
        let _ = std::fs::remove_file(&path);
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE topics(id INTEGER PRIMARY KEY, name TEXT, type TEXT, serialization_format TEXT, offered_qos_profiles TEXT);
                 CREATE TABLE messages(id INTEGER PRIMARY KEY, topic_id INTEGER, timestamp INTEGER, data BLOB);",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO topics VALUES (1, '/scan', 'sensor_msgs/msg/LaserScan', 'cdr', '')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO messages VALUES (1, 1, 1000000000, x'0102')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO messages VALUES (2, 1, 2500000000, x'0304')",
                [],
            )
            .unwrap();
            conn.execute_batch(extra_sql).unwrap();
        }
        let bytes = std::fs::read(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        bytes
    }

    #[test]
    fn definitions_from_message_definitions_table() {
        let bytes = make_db3_with(
            "CREATE TABLE message_definitions(id INTEGER PRIMARY KEY, topic_type TEXT, encoding TEXT, encoded_message_definition TEXT, type_description_hash TEXT);
             INSERT INTO message_definitions VALUES (1, 'sensor_msgs/msg/LaserScan', 'ros2msg', 'float32[] ranges\n', NULL);",
        );
        let r = Db3Reader::open_bytes(&bytes).unwrap();
        let defs = r.message_definitions().unwrap();
        assert_eq!(defs.len(), 1);
        assert_eq!(defs[0].topic_type, "sensor_msgs/msg/LaserScan");
        assert_eq!(defs[0].encoding, "ros2msg");
        assert_eq!(defs[0].data, b"float32[] ranges\n".to_vec());
    }

    #[test]
    fn definitions_accept_legacy_data_column() {
        // 较早的 rosbag2 把定义文本列叫 data
        let bytes = make_db3_with(
            "CREATE TABLE message_definitions(topic_type TEXT PRIMARY KEY, encoding TEXT, data TEXT);
             INSERT INTO message_definitions VALUES ('sensor_msgs/msg/LaserScan', 'ros2msg', 'float32[] ranges');",
        );
        let r = Db3Reader::open_bytes(&bytes).unwrap();
        let defs = r.message_definitions().unwrap();
        assert_eq!(defs.len(), 1);
        assert_eq!(defs[0].data, b"float32[] ranges".to_vec());
    }

    #[test]
    fn definitions_accept_blob_column() {
        // rosbag2 的 C++ 实现把定义文本写成 BLOB
        let bytes = make_db3_with(
            "CREATE TABLE message_definitions(topic_type TEXT PRIMARY KEY, encoding TEXT, encoded_message_definition BLOB);
             INSERT INTO message_definitions VALUES ('sensor_msgs/msg/LaserScan', 'ros2msg', CAST('float32[] ranges' AS BLOB));",
        );
        let r = Db3Reader::open_bytes(&bytes).unwrap();
        let defs = r.message_definitions().unwrap();
        assert_eq!(defs.len(), 1);
        assert_eq!(defs[0].data, b"float32[] ranges".to_vec());
    }

    #[test]
    fn definitions_fall_back_to_legacy_types_table() {
        let bytes = make_db3_with(
            "CREATE TABLE types(id INTEGER PRIMARY KEY, name TEXT, encoding TEXT, data TEXT);
             INSERT INTO types VALUES (1, 'sensor_msgs/msg/LaserScan', 'ros2msg', 'float32[] ranges');",
        );
        let r = Db3Reader::open_bytes(&bytes).unwrap();
        let defs = r.message_definitions().unwrap();
        assert_eq!(defs.len(), 1);
        assert_eq!(defs[0].data, b"float32[] ranges".to_vec());
    }

    #[test]
    fn definitions_prefer_new_table_when_both_present() {
        let bytes = make_db3_with(
            "CREATE TABLE message_definitions(topic_type TEXT PRIMARY KEY, encoding TEXT, encoded_message_definition TEXT);
             INSERT INTO message_definitions VALUES ('sensor_msgs/msg/LaserScan', 'ros2msg', 'float32[] new');
             CREATE TABLE types(id INTEGER PRIMARY KEY, name TEXT, encoding TEXT, data TEXT);
             INSERT INTO types VALUES (1, 'sensor_msgs/msg/LaserScan', 'ros2msg', 'float32[] old');
             INSERT INTO types VALUES (2, 'std_msgs/msg/Int32', 'ros2msg', 'int32 data');",
        );
        let r = Db3Reader::open_bytes(&bytes).unwrap();
        let defs = r.message_definitions().unwrap();
        // 新表的 LaserScan + 仅旧表才有的 Int32
        assert_eq!(defs.len(), 2);
        let scan = defs
            .iter()
            .find(|d| d.topic_type == "sensor_msgs/msg/LaserScan")
            .unwrap();
        assert_eq!(scan.data, b"float32[] new".to_vec());
        assert!(defs.iter().any(|d| d.topic_type == "std_msgs/msg/Int32"));
    }

    #[test]
    fn definitions_absent_when_no_table() {
        let r = Db3Reader::open_bytes(&make_db3()).unwrap();
        assert!(r.message_definitions().unwrap().is_empty());
    }

    #[test]
    fn read_topics_and_messages() {
        let bytes = make_db3();
        let r = Db3Reader::open_bytes(&bytes).unwrap();
        let topics = r.topics().unwrap();
        assert_eq!(topics.len(), 1);
        assert_eq!(topics[0].name, "/scan");
        assert_eq!(topics[0].msg_type, "sensor_msgs/msg/LaserScan");
        assert_eq!(topics[0].serialization_format, "cdr");

        assert_eq!(r.message_count().unwrap(), 2);
        assert_eq!(
            r.time_range().unwrap(),
            Some((1_000_000_000, 2_500_000_000))
        );

        let msgs = r.messages(Some(1), 100).unwrap();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].time_ns, 1_000_000_000);
        assert_eq!(msgs[1].data, vec![0x03, 0x04]);
    }

    #[test]
    fn filter_by_topic() {
        let bytes = make_db3();
        let r = Db3Reader::open_bytes(&bytes).unwrap();
        assert_eq!(r.messages(Some(99), 10).unwrap().len(), 0);
    }

    /// R10-5：两万条、时间戳乱序写入的 db3——逐条读要按时间排好、一条不少，
    /// 内存里只有当前这一条（原先转换时整份读进数组再分批走）。
    #[test]
    fn stream_messages_walks_in_time_order_one_at_a_time() {
        let bytes = make_db3_with(
            "DELETE FROM messages;
             INSERT INTO messages(id, topic_id, timestamp, data)
               WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 19999)
               SELECT i + 1, 1, CASE WHEN i % 2 = 0 THEN i ELSE 40000 - i END, x'07' FROM n;",
        );
        let r = Db3Reader::open_bytes(&bytes).unwrap();
        let (mut n, mut last) = (0usize, 0u64);
        r.stream_messages(Some(1), None, |m| {
            assert!(m.time_ns >= last, "时间戳应单调不减");
            last = m.time_ns;
            assert_eq!(m.data, vec![0x07]);
            n += 1;
            Ok(())
        })
        .unwrap();
        assert_eq!(n, 20_000);

        let mut n = 0usize;
        r.stream_messages(None, Some(500), |_| {
            n += 1;
            Ok(())
        })
        .unwrap();
        assert_eq!(n, 500, "limit 仍然管用");

        let mut n = 0usize;
        let err = r
            .stream_messages(None, None, |_| {
                n += 1;
                if n == 3 {
                    Err("停".to_string())
                } else {
                    Ok(())
                }
            })
            .unwrap_err();
        assert_eq!((err, n), ("停".to_string(), 3), "visit 报错就停在那里");

        assert_eq!(r.messages(None, 1000).unwrap().len(), 1000, "数组接口照旧");
    }
}
