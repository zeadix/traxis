//! 测试用最小 MCAP 写入器（也为未来 xv-record 录制打基础）。
//! 布局对齐 xv-mcap 读取器已验证的真实文件结构：
//! magic + Header + Schema* + Channel* + Chunk(内含 Message*) + DataEnd
//! + summary(Schema* + Channel* + Statistics) + Footer + magic。

use std::io::Write;
use std::path::Path;

pub struct TestChannel {
    pub id: u16,
    pub schema_id: u16,
    pub topic: String,
    pub message_encoding: String,
}

pub struct TestSchema {
    pub id: u16,
    pub name: String,
    pub encoding: String,
    pub data: Vec<u8>,
}

pub struct TestMessage {
    pub channel_id: u16,
    pub sequence: u32,
    pub log_time_ns: u64,
    pub publish_time_ns: u64,
    pub data: Vec<u8>,
}

pub fn write_test_mcap(
    path: &Path,
    schemas: &[TestSchema],
    channels: &[TestChannel],
    messages: &[TestMessage],
) -> std::io::Result<()> {
    let mut f = std::fs::File::create(path)?;
    let mut buf: Vec<u8> = Vec::new();

    fn put_str(buf: &mut Vec<u8>, s: &str) {
        buf.extend_from_slice(&(s.len() as u32).to_le_bytes());
        buf.extend_from_slice(s.as_bytes());
    }
    fn record(buf: &mut Vec<u8>, op: u8, payload: &[u8]) {
        buf.push(op);
        buf.extend_from_slice(&(payload.len() as u64).to_le_bytes());
        buf.extend_from_slice(payload);
    }

    buf.extend_from_slice(&[0x89, b'M', b'C', b'A', b'P', 0x30, b'\r', b'\n']);
    // Header
    let mut h = Vec::new();
    put_str(&mut h, ""); // profile
    put_str(&mut h, "xv-test-writer");
    record(&mut buf, 0x01, &h);
    // Schema / Channel（数据段注册）
    for s in schemas {
        let mut p = Vec::new();
        p.extend_from_slice(&s.id.to_le_bytes());
        put_str(&mut p, &s.name);
        put_str(&mut p, &s.encoding);
        p.extend_from_slice(&(s.data.len() as u32).to_le_bytes());
        p.extend_from_slice(&s.data);
        record(&mut buf, 0x03, &p);
    }
    for c in channels {
        let mut p = Vec::new();
        p.extend_from_slice(&c.id.to_le_bytes());
        p.extend_from_slice(&c.schema_id.to_le_bytes());
        put_str(&mut p, &c.topic);
        put_str(&mut p, &c.message_encoding);
        p.extend_from_slice(&0u32.to_le_bytes()); // metadata 数量
        record(&mut buf, 0x04, &p);
    }
    // Chunk（不压缩）：start/end/uncompressed_size/crc/compression/records
    let mut inner: Vec<u8> = Vec::new();
    for m in messages {
        let mut p = Vec::new();
        p.extend_from_slice(&m.channel_id.to_le_bytes());
        p.extend_from_slice(&m.sequence.to_le_bytes());
        p.extend_from_slice(&m.log_time_ns.to_le_bytes());
        p.extend_from_slice(&m.publish_time_ns.to_le_bytes());
        p.extend_from_slice(&m.data);
        record(&mut inner, 0x05, &p);
    }
    let start = messages.first().map(|m| m.log_time_ns).unwrap_or(0);
    let end = messages.last().map(|m| m.log_time_ns).unwrap_or(0);
    let mut ck = Vec::new();
    ck.extend_from_slice(&start.to_le_bytes());
    ck.extend_from_slice(&end.to_le_bytes());
    ck.extend_from_slice(&(inner.len() as u64).to_le_bytes());
    ck.extend_from_slice(&0u32.to_le_bytes()); // crc（读取器不校验）
    put_str(&mut ck, ""); // compression = none
    ck.extend_from_slice(&(inner.len() as u64).to_le_bytes());
    ck.extend_from_slice(&inner);
    record(&mut buf, 0x06, &ck);
    // DataEnd
    record(&mut buf, 0x0F, &0u32.to_le_bytes());

    // ---- summary 段 ----
    let summary_start = buf.len() as u64;
    for s in schemas {
        let mut p = Vec::new();
        p.extend_from_slice(&s.id.to_le_bytes());
        put_str(&mut p, &s.name);
        put_str(&mut p, &s.encoding);
        p.extend_from_slice(&(s.data.len() as u32).to_le_bytes());
        p.extend_from_slice(&s.data);
        record(&mut buf, 0x03, &p);
    }
    for c in channels {
        let mut p = Vec::new();
        p.extend_from_slice(&c.id.to_le_bytes());
        p.extend_from_slice(&c.schema_id.to_le_bytes());
        put_str(&mut p, &c.topic);
        put_str(&mut p, &c.message_encoding);
        p.extend_from_slice(&0u32.to_le_bytes());
        record(&mut buf, 0x04, &p);
    }
    // Statistics
    let mut st = Vec::new();
    st.extend_from_slice(&(messages.len() as u64).to_le_bytes());
    st.extend_from_slice(&(schemas.len() as u16).to_le_bytes());
    st.extend_from_slice(&(channels.len() as u32).to_le_bytes());
    st.extend_from_slice(&0u32.to_le_bytes()); // attachments
    st.extend_from_slice(&0u32.to_le_bytes()); // metadata
    st.extend_from_slice(&1u32.to_le_bytes()); // chunks
    st.extend_from_slice(&start.to_le_bytes());
    st.extend_from_slice(&end.to_le_bytes());
    record(&mut buf, 0x0B, &st);
    let summary_offset_start = buf.len() as u64;

    // Footer
    let mut ft = Vec::new();
    ft.extend_from_slice(&summary_start.to_le_bytes());
    ft.extend_from_slice(&summary_offset_start.to_le_bytes());
    ft.extend_from_slice(&0u32.to_le_bytes()); // crc（读取器不校验）
    record(&mut buf, 0x02, &ft);
    buf.extend_from_slice(&[0x89, b'M', b'C', b'A', b'P', 0x30, b'\r', b'\n']);

    f.write_all(&buf)?;
    Ok(())
}
