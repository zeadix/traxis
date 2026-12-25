//! ROS1 .bag v2.0 读取（索引 + chunk 解压）。
//!
//! 文件结构：`#ROSBAG V2.0\n` → 记录序列（bag header / chunk / connection / message data）
//! 每条记录：u32 头部长度 + 头部字段 + u32 数据长度 + 数据。
//! 本实现只做**顺序读取**（不做索引预读），转换管线按顺序消费即可。

use std::io::Read;

pub const BAG_MAGIC: &[u8] = b"#ROSBAG V2.0\n";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BagConnection {
    pub id: u32,
    pub topic: String,
    /// 消息类型（如 sensor_msgs/PointCloud2）
    pub msg_type: String,
    /// 消息定义文本（可能是拼接的多段 `=====` 分隔）
    pub msg_def: String,
    pub md5sum: String,
}

#[derive(Clone, Debug)]
pub struct BagMessage {
    pub conn: u32,
    pub time_ns: u64,
    pub data: Vec<u8>,
}

#[derive(Debug)]
pub struct BagReader<R: Read> {
    inner: R,
    pub version: String,
    /// 预读的下一条记录（合并延续记录用）。
    pending: Option<BagRecord>,
}

impl<R: Read> BagReader<R> {
    /// 打开并校验魔数，返回 (reader, 记录流起始偏移=13)。
    pub fn new(mut inner: R) -> Result<Self, String> {
        let mut magic = [0u8; 13];
        inner
            .read_exact(&mut magic)
            .map_err(|e| format!("读取 bag 魔数失败：{e}"))?;
        if magic != BAG_MAGIC {
            return Err("不是 ROS1 bag v2.0 文件（魔数不符）".into());
        }
        Ok(Self {
            inner,
            version: "2.0".into(),
            pending: None,
        })
    }

    /// 不校验魔数（chunk 解压后的记录序列直接用）。
    pub fn new_raw(inner: R) -> Result<Self, String> {
        Ok(Self {
            inner,
            version: "2.0".into(),
            pending: None,
        })
    }

    /// 读取下一条**逻辑**记录：把不带 `op` 的延续记录合并到前一条。
    ///
    /// rosbag1 允许把 connection 等记录拆成多条，后续记录只含剩余字段
    /// （无 op）。逐条读取会把它们误当成独立记录丢弃。
    pub fn next_merged_record(&mut self) -> Result<Option<BagRecord>, String> {
        let mut rec = match self.pending.take() {
            Some(r) => r,
            None => match self.next_record()? {
                Some(r) => r,
                None => return Ok(None),
            },
        };
        loop {
            match self.next_record()? {
                Some(next) if !next.has_op() => rec.merge_fields(&next),
                other => {
                    self.pending = other;
                    return Ok(Some(rec));
                }
            }
        }
    }

    /// 逐条读取记录；返回 None 表示 EOF。
    pub fn next_record(&mut self) -> Result<Option<BagRecord>, String> {
        let mut len_buf = [0u8; 4];
        match self.inner.read_exact(&mut len_buf) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
            Err(e) => return Err(format!("读取记录头失败：{e}")),
        }
        let header_len = u32::from_le_bytes(len_buf) as usize;
        if header_len > 1 << 24 {
            return Err(format!("记录头过长：{header_len}"));
        }
        let mut header = vec![0u8; header_len];
        self.inner
            .read_exact(&mut header)
            .map_err(|e| format!("读取记录头内容失败：{e}"))?;
        let mut dlen_buf = [0u8; 4];
        self.inner
            .read_exact(&mut dlen_buf)
            .map_err(|e| format!("读取数据长度失败：{e}"))?;
        let data_len = u32::from_le_bytes(dlen_buf) as usize;
        if data_len > 1 << 30 {
            return Err(format!("记录数据过长：{data_len}"));
        }
        let mut data = vec![0u8; data_len];
        self.inner
            .read_exact(&mut data)
            .map_err(|e| format!("读取记录数据失败：{e}"))?;
        Ok(Some(BagRecord { header, data }))
    }
}

#[derive(Clone, Debug)]
pub struct BagRecord {
    pub header: Vec<u8>,
    pub data: Vec<u8>,
}

/// 解析 `(u32 len)(name=value)` 字段序列。
fn parse_field_list(buf: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos + 4 <= buf.len() {
        let flen = match buf.get(pos..pos + 4) {
            Some(b) => u32::from_le_bytes(b.try_into().unwrap()) as usize,
            None => break,
        };
        pos += 4;
        if flen == 0 || pos + flen > buf.len() {
            break;
        }
        let f = &buf[pos..pos + flen];
        pos += flen;
        if let Some(eq) = f.iter().position(|b| *b == b'=') {
            let name = String::from_utf8_lossy(&f[..eq]).into_owned();
            out.push((name, f[eq + 1..].to_vec()));
        }
    }
    out
}

impl BagRecord {
    /// 解析头部字段（name=value 序列，每个字段：u32 长度 + "name=" + value）。
    pub fn fields(&self) -> Vec<(String, Vec<u8>)> {
        parse_field_list(&self.header)
    }

    /// 全部字段 = 头部 + **数据段**。
    ///
    /// 部分写入器（rosbags）把 connection 的扩展字段（type/md5sum/
    /// message_definition）放在记录的数据段里，而不是头部——只解析头部会得到
    /// 空类型。数据段也按同一 `(u32 len)(name=value)` 格式解析。
    pub fn all_fields(&self) -> Vec<(String, Vec<u8>)> {
        let mut out = self.fields();
        if !self.data.is_empty() {
            out.extend(parse_field_list(&self.data));
        }
        out
    }

    /// 是否有 `op` 字段（无 op 的记录是上一条的**延续**：rosbags 等写入器
    /// 会把 connection 拆成多条记录，后续记录只带剩余字段）。
    pub fn has_op(&self) -> bool {
        self.op_code().is_some()
    }

    /// 把另一条记录的字段追加到本条（header 是 (u32 len)(field) 序列，直接拼接）。
    pub fn merge_fields(&mut self, other: &BagRecord) {
        self.header.extend_from_slice(&other.header);
    }

    /// 记录操作码（bag v2.0 的 `op` 字段是 **u8 操作码**，不是字符串）。
    pub fn op_code(&self) -> Option<u8> {
        self.fields()
            .into_iter()
            .find(|(k, _)| k == "op")
            .and_then(|(_, v)| v.first().copied())
    }

    /// 记录操作类型名（按 ROS1 bag v2.0 规范解码）。
    ///
    /// | 码 | 名称 |
    /// |---|---|
    /// | 0x02 | msg（消息数据） |
    /// | 0x03 | bag_header |
    /// | 0x04 | index_data |
    /// | 0x05 | chunk |
    /// | 0x06 | chunk_info |
    /// | 0x07 | conn（连接） |
    pub fn op(&self) -> String {
        match self.op_code() {
            Some(0x02) => "msg".into(),
            Some(0x03) => "bag_header".into(),
            Some(0x04) => "index_data".into(),
            Some(0x05) => "chunk".into(),
            Some(0x06) => "chunk_info".into(),
            Some(0x07) => "conn".into(),
            Some(other) => format!("unknown(0x{other:02x})"),
            None => String::new(),
        }
    }

    /// 解析 connection 记录。
    pub fn as_connection(&self) -> Option<BagConnection> {
        let f = self.all_fields();
        let get = |k: &str| {
            f.iter()
                .find(|(n, _)| n == k)
                .map(|(_, v)| String::from_utf8_lossy(v).into_owned())
                .unwrap_or_default()
        };
        // conn 是 u32 二进制（不是字符串）
        let conn = f
            .iter()
            .find(|(n, _)| n == "conn")
            .and_then(|(_, v)| v.get(..4))
            .map(|b| u32::from_le_bytes(b.try_into().unwrap()))?;
        Some(BagConnection {
            id: conn,
            topic: get("topic"),
            msg_type: get("type"),
            msg_def: get("message_definition"),
            md5sum: get("md5sum"),
        })
    }

    /// 解析 message data 记录 → (conn_id, time_ns, payload)。
    pub fn as_message(&self) -> Option<(u32, u64, Vec<u8>)> {
        let f = self.fields();
        let conn = f
            .iter()
            .find(|(n, _)| n == "conn")
            .and_then(|(_, v)| v.get(..4))
            .map(|b| u32::from_le_bytes(b.try_into().unwrap()))?;
        let time = f
            .iter()
            .find(|(n, _)| n == "time")
            .and_then(|(_, v)| v.get(..8))
            .map(|b| {
                let sec = u32::from_le_bytes(b[..4].try_into().unwrap()) as u64;
                let nsec = u32::from_le_bytes(b[4..8].try_into().unwrap()) as u64;
                sec * 1_000_000_000 + nsec
            })?;
        Some((conn, time, self.data.clone()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(op: &str, extra: &[(&str, &[u8])], data: &[u8]) -> Vec<u8> {
        let mut hdr = Vec::new();
        let mut push = |k: &str, v: &[u8]| {
            let mut f = format!("{k}=").into_bytes();
            f.extend_from_slice(v);
            hdr.extend((f.len() as u32).to_le_bytes());
            hdr.extend(f);
        };
        // 记录 op 字段是 **u8 操作码**（0x07=conn、0x02=msg）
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

    #[test]
    fn parse_connection_and_message() {
        let mut buf = Vec::new();
        buf.extend(BAG_MAGIC);
        // connection
        let mut conn_id = 7u32.to_le_bytes().to_vec();
        conn_id.truncate(4);
        buf.extend(rec(
            "conn",
            &[
                ("conn", &conn_id),
                ("topic", b"/scan"),
                ("type", b"sensor_msgs/LaserScan"),
            ],
            b"",
        ));
        // message
        let mut t = Vec::new();
        t.extend(100u32.to_le_bytes());
        t.extend(500u32.to_le_bytes());
        buf.extend(rec("msg", &[("conn", &conn_id), ("time", &t)], b"payload"));

        let mut r = BagReader::new(std::io::Cursor::new(buf)).unwrap();
        let c = r.next_record().unwrap().unwrap();
        assert_eq!(c.op(), "conn");
        let conn = c.as_connection().unwrap();
        assert_eq!(conn.id, 7);
        assert_eq!(conn.topic, "/scan");
        assert_eq!(conn.msg_type, "sensor_msgs/LaserScan");

        let m = r.next_record().unwrap().unwrap();
        assert_eq!(m.op(), "msg");
        let (cid, tns, payload) = m.as_message().unwrap();
        assert_eq!(cid, 7);
        assert_eq!(tns, 100 * 1_000_000_000 + 500);
        assert_eq!(payload, b"payload");
        assert!(r.next_record().unwrap().is_none());
    }

    #[test]
    fn reject_wrong_magic() {
        assert!(BagReader::new(std::io::Cursor::new(b"nope".to_vec())).is_err());
    }
}
