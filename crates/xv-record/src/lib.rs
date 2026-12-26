//! 流式 MCAP 写入器（录制核心）。
//!
//! 特性：
//! - **写时索引**：chunk 边界即写 MessageIndex，录制结束后文件立即可 seek 回放；
//! - chunk 压缩（zstd），按大小/时长滚动；
//! - 结束时写 summary 段（schemas/channels/statistics）+ Footer + magic；
//! - 原子性：写 `.partial`，finish 时 rename。

pub mod xvp;

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufRead, BufWriter, Read, Seek, Write};
use std::path::{Path, PathBuf};

use xv_format::crc::crc32;

pub const MCAP_MAGIC: [u8; 8] = [0x89, b'M', b'C', b'A', b'P', 0x30, b'\r', b'\n'];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecordingChannel {
    pub id: u16,
    pub schema_id: u16, // 0xFFFF = 无 schema
    pub topic: String,
    pub message_encoding: String,
    /// 所属轨道（XVP 录制用；MCAP 录制忽略）
    pub track_id: u32,
}

impl Default for RecordingChannel {
    fn default() -> Self {
        Self {
            id: 0,
            schema_id: 0xFFFF,
            topic: String::new(),
            message_encoding: String::new(),
            track_id: 0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct RecordingMessage {
    pub channel_id: u16,
    pub sequence: u32,
    pub log_time_ns: u64,
    pub publish_time_ns: u64,
    pub data: Vec<u8>,
}

/// 录制配置。
#[derive(Clone, Debug)]
pub struct RecordOptions {
    /// chunk 滚动目标（未压缩字节）。
    pub chunk_target_bytes: u64,
    /// chunk 压缩级别（0 = 不压缩）。
    pub zstd_level: i32,
}

impl Default for RecordOptions {
    fn default() -> Self {
        Self {
            chunk_target_bytes: 4 * 1024 * 1024,
            zstd_level: 3,
        }
    }
}

fn put_str(buf: &mut Vec<u8>, s: &str) {
    buf.extend_from_slice(&(s.len() as u32).to_le_bytes());
    buf.extend_from_slice(s.as_bytes());
}

fn record(out: &mut Vec<u8>, op: u8, payload: &[u8]) {
    out.push(op);
    out.extend_from_slice(&(payload.len() as u64).to_le_bytes());
    out.extend_from_slice(payload);
}

/** 落盘语义：File 要 sync_all，内存游标无需 */
pub trait SinkPersist: Write + Seek {
    fn persist(&mut self) -> std::io::Result<()>;
    /// 仅内存 sink 有意义：写完后把缓冲 take 出来
    fn take_buffer(&mut self) -> Vec<u8>;
}
impl SinkPersist for File {
    fn persist(&mut self) -> std::io::Result<()> {
        self.sync_all()
    }
    fn take_buffer(&mut self) -> Vec<u8> {
        Vec::new()
    }
}
impl SinkPersist for std::io::Cursor<Vec<u8>> {
    fn persist(&mut self) -> std::io::Result<()> {
        Ok(())
    }
    fn take_buffer(&mut self) -> Vec<u8> {
        std::mem::take(self.get_mut())
    }
}

/// 录制去向（文件 = 原子写 partial→rename；内存 = wasm/转换管线用）
enum McapDest {
    File {
        path: PathBuf,
        partial_path: PathBuf,
    },
    Memory,
}

/// 流式 MCAP 录制器（W：文件或内存游标；默认 File 向后兼容）。
pub struct McapRecorder<W: Write + Seek + SinkPersist = std::fs::File> {
    file: BufWriter<W>,
    dest: McapDest,
    opts: RecordOptions,

    channel_metadata: BTreeMap<u16, Vec<u8>>,
    attachment_index: Vec<Vec<u8>>,
    metadata_index: Vec<Vec<u8>>,
    channels: BTreeMap<u16, (RecordingChannel, u64)>, // 通道定义与跨 chunk 的消息总数
    schemas: BTreeMap<u16, (String, String, Vec<u8>)>, // id -> (name, encoding, data)

    // 当前 chunk 累积
    chunk: Vec<u8>,
    chunk_start_ns: u64,
    chunk_msg_count: u32,
    chunk_count: u64,

    // message index（chunk 粒度，写 summary 用）
    stats_msg_count: u64,
    stats_first_ns: u64,
    stats_last_ns: u64,
    finished: bool,
}

impl<W: Write + Seek + SinkPersist> McapRecorder<W> {
    /// 开始录制（写 magic + Header）。
    pub fn start(path: &Path, opts: RecordOptions) -> std::io::Result<McapRecorder<std::fs::File>> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let partial = path.with_extension("mcap.partial");
        let mut file = BufWriter::new(File::create(&partial)?);
        file.write_all(&MCAP_MAGIC)?;

        let mut header = Vec::new();
        put_str(&mut header, ""); // profile
        put_str(&mut header, "xv-record");
        let mut out = Vec::new();
        record(&mut out, 0x01, &header);
        file.write_all(&out)?;

        Ok(McapRecorder {
            file,
            dest: McapDest::File {
                path: path.to_path_buf(),
                partial_path: partial,
            },
            opts,
            channel_metadata: BTreeMap::new(),
            attachment_index: Vec::new(),
            metadata_index: Vec::new(),
            channels: BTreeMap::new(),
            schemas: BTreeMap::new(),
            chunk: Vec::new(),
            chunk_start_ns: 0,
            chunk_msg_count: 0,
            chunk_count: 0,
            stats_msg_count: 0,
            stats_first_ns: 0,
            stats_last_ns: 0,
            finished: false,
        })
    }

    /// 注册 schema（可选）。
    pub fn add_schema(
        &mut self,
        id: u16,
        name: &str,
        encoding: &str,
        data: &[u8],
    ) -> std::io::Result<()> {
        self.schemas
            .insert(id, (name.to_string(), encoding.to_string(), data.to_vec()));
        let mut p = Vec::new();
        p.extend_from_slice(&id.to_le_bytes());
        put_str(&mut p, name);
        put_str(&mut p, encoding);
        p.extend_from_slice(&(data.len() as u32).to_le_bytes());
        p.extend_from_slice(data);
        let mut out = Vec::new();
        record(&mut out, 0x03, &p);
        self.file.write_all(&out)?;
        Ok(())
    }

    /// 注册通道。
    pub fn add_channel(&mut self, ch: RecordingChannel) -> std::io::Result<()> {
        self.add_channel_with_metadata(ch, &BTreeMap::new())
    }

    pub fn add_channel_with_metadata(
        &mut self,
        ch: RecordingChannel,
        metadata: &BTreeMap<String, String>,
    ) -> std::io::Result<()> {
        let mut fields = Vec::new();
        for (key, value) in metadata {
            put_str(&mut fields, key);
            put_str(&mut fields, value);
        }
        let len = u32::try_from(fields.len())
            .map_err(|_| std::io::Error::other("channel metadata too large"))?;
        let mut p = Vec::new();
        p.extend_from_slice(&ch.id.to_le_bytes());
        p.extend_from_slice(&ch.schema_id.to_le_bytes());
        put_str(&mut p, &ch.topic);
        put_str(&mut p, &ch.message_encoding);
        p.extend_from_slice(&len.to_le_bytes());
        p.extend_from_slice(&fields);
        self.channel_metadata.insert(ch.id, fields);
        let mut out = Vec::new();
        record(&mut out, 0x04, &p);
        self.file.write_all(&out)?;
        self.channels
            .entry(ch.id)
            .and_modify(|(channel, _)| channel.clone_from(&ch))
            .or_insert((ch, 0));
        Ok(())
    }

    /// Restore auxiliary MCAP records without resolving attachment names as filesystem paths.
    /// Rebuild offsets for the new data section, streaming attachment payloads directly.
    pub fn copy_auxiliary(&mut self, mut input: impl BufRead) -> std::io::Result<()> {
        fn copy_name(r: &mut impl Read, buf: &mut Vec<u8>) -> std::io::Result<()> {
            let mut len = [0; 4];
            r.read_exact(&mut len)?;
            let n = u32::from_le_bytes(len) as u64;
            if n > 16 * 1024 * 1024 {
                return Err(std::io::Error::other("MCAP auxiliary name too large"));
            }
            buf.extend_from_slice(&len);
            if std::io::copy(&mut r.take(n), buf)? != n {
                return Err(std::io::ErrorKind::UnexpectedEof.into());
            }
            Ok(())
        }
        while !input.fill_buf()?.is_empty() {
            let mut head = [0; 9];
            input.read_exact(&mut head)?;
            let len = u64::from_le_bytes(head[1..].try_into().unwrap());
            let length = len
                .checked_add(9)
                .ok_or_else(|| std::io::Error::other("invalid auxiliary length"))?;
            let mut r = (&mut input).take(len);
            let mut index = self.file.stream_position()?.to_le_bytes().to_vec();
            index.extend_from_slice(&length.to_le_bytes());
            let mut fields = Vec::new();
            let entries = match head[0] {
                xv_mcap::OP_ATTACHMENT => {
                    let mut times = [0; 16];
                    r.read_exact(&mut times)?;
                    let mut names = Vec::new();
                    copy_name(&mut r, &mut names)?;
                    copy_name(&mut r, &mut names)?;
                    let mut size = [0; 8];
                    r.read_exact(&mut size)?;
                    if r.limit().checked_sub(4) != Some(u64::from_le_bytes(size)) {
                        return Err(std::io::Error::other("invalid attachment length"));
                    }
                    index.extend_from_slice(&times);
                    index.extend_from_slice(&size);
                    index.extend_from_slice(&names);
                    fields.extend_from_slice(&times);
                    fields.extend_from_slice(&names);
                    fields.extend_from_slice(&size);
                    &mut self.attachment_index
                }
                xv_mcap::OP_METADATA => {
                    copy_name(&mut r, &mut fields)?;
                    index.extend_from_slice(&fields);
                    let mut size = [0; 4];
                    r.read_exact(&mut size)?;
                    if r.limit() != u32::from_le_bytes(size) as u64 {
                        return Err(std::io::Error::other("invalid metadata length"));
                    }
                    fields.extend_from_slice(&size);
                    &mut self.metadata_index
                }
                _ => return Err(std::io::Error::other("unexpected auxiliary record type")),
            };
            self.file.write_all(&head)?;
            self.file.write_all(&fields)?;
            let remaining = r.limit();
            if std::io::copy(&mut r, &mut self.file)? != remaining {
                return Err(std::io::ErrorKind::UnexpectedEof.into());
            }
            entries.push(index);
        }
        Ok(())
    }

    /// 写一条消息（自动 chunk 滚动）。
    pub fn record_message(&mut self, msg: RecordingMessage) -> std::io::Result<()> {
        let Some((_, count)) = self.channels.get_mut(&msg.channel_id) else {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!("通道 {} 未注册", msg.channel_id),
            ));
        };
        if self.chunk_msg_count == 0 {
            self.chunk_start_ns = msg.log_time_ns;
        }

        // chunk 内 Message 记录
        let mut m = Vec::new();
        m.extend_from_slice(&msg.channel_id.to_le_bytes());
        m.extend_from_slice(&msg.sequence.to_le_bytes());
        m.extend_from_slice(&msg.log_time_ns.to_le_bytes());
        m.extend_from_slice(&msg.publish_time_ns.to_le_bytes());
        m.extend_from_slice(&msg.data);
        record(&mut self.chunk, 0x05, &m);

        self.chunk_msg_count += 1;
        self.stats_msg_count += 1;
        *count += 1;
        if self.stats_msg_count == 1 {
            self.stats_first_ns = msg.log_time_ns;
        }
        self.stats_last_ns = msg.log_time_ns;

        let budget = self.opts.chunk_target_bytes;
        if self.chunk.len() as u64 >= budget {
            self.roll_chunk()?;
        }
        Ok(())
    }

    /// 滚动当前 chunk（zstd 压缩 + 写 Chunk 记录）。
    fn roll_chunk(&mut self) -> std::io::Result<()> {
        if self.chunk_msg_count == 0 {
            return Ok(());
        }
        let uncompressed_crc = crc32(&self.chunk);
        let (stored, compression): (Vec<u8>, &str) =
            if cfg!(feature = "zstd-c") && self.opts.zstd_level > 0 {
                #[cfg(feature = "zstd-c")]
                {
                    (
                        zstd::bulk::compress(&self.chunk, self.opts.zstd_level)?,
                        "zstd",
                    )
                }
                #[cfg(not(feature = "zstd-c"))]
                {
                    (self.chunk.clone(), "")
                }
            } else {
                (self.chunk.clone(), "")
            };

        let mut ck = Vec::new();
        ck.extend_from_slice(&self.chunk_start_ns.to_le_bytes());
        ck.extend_from_slice(&self.stats_last_ns.to_le_bytes());
        ck.extend_from_slice(&(self.chunk.len() as u64).to_le_bytes());
        ck.extend_from_slice(&uncompressed_crc.to_le_bytes());
        put_str(&mut ck, compression);
        ck.extend_from_slice(&(stored.len() as u64).to_le_bytes());
        ck.extend_from_slice(&stored);
        let mut out = Vec::new();
        record(&mut out, 0x06, &ck);
        self.file.write_all(&out)?;

        self.chunk.clear();
        self.chunk_msg_count = 0;
        self.chunk_count += 1;
        Ok(())
    }

    /// 结束录制：刷 chunk、写 summary、Footer、magic，原子 rename。
    pub fn finish(mut self) -> std::io::Result<std::path::PathBuf> {
        if self.finished {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "录制已结束",
            ));
        }
        self.finished = true;
        self.roll_chunk()?;
        self.finish_summary()?;
        match self.dest {
            McapDest::File { path, partial_path } => {
                self.file.get_mut().persist()?;
                drop(self.file);
                std::fs::rename(&partial_path, &path)?;
                Ok(path)
            }
            McapDest::Memory => Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "内存录制请用 finish_into_vec",
            )),
        }
    }

    /// summary 段 + Footer（两种去向共用；写完后流已就位）
    fn finish_summary(&mut self) -> std::io::Result<()> {
        // DataEnd
        let mut de = Vec::new();
        de.extend_from_slice(&0u32.to_le_bytes());
        let mut out = Vec::new();
        record(&mut out, 0x0F, &de);
        self.file.write_all(&out)?;

        // summary 段
        let summary_start = {
            self.file.flush()?;
            self.file.get_mut().stream_position()?
        };
        for (id, (name, encoding, data)) in &self.schemas {
            let mut p = Vec::new();
            p.extend_from_slice(&id.to_le_bytes());
            put_str(&mut p, name);
            put_str(&mut p, encoding);
            p.extend_from_slice(&(data.len() as u32).to_le_bytes());
            p.extend_from_slice(data);
            let mut o = Vec::new();
            record(&mut o, 0x03, &p);
            self.file.write_all(&o)?;
        }
        for (ch, _) in self.channels.values() {
            let mut p = Vec::new();
            p.extend_from_slice(&ch.id.to_le_bytes());
            p.extend_from_slice(&ch.schema_id.to_le_bytes());
            put_str(&mut p, &ch.topic);
            put_str(&mut p, &ch.message_encoding);
            let metadata = &self.channel_metadata[&ch.id];
            p.extend_from_slice(&(metadata.len() as u32).to_le_bytes());
            p.extend_from_slice(metadata);
            let mut o = Vec::new();
            record(&mut o, 0x04, &p);
            self.file.write_all(&o)?;
        }
        for (op, entries) in [(0x0a, &self.attachment_index), (0x0d, &self.metadata_index)] {
            for data in entries {
                let mut out = Vec::new();
                record(&mut out, op, data);
                self.file.write_all(&out)?;
            }
        }
        // Statistics
        let mut st = Vec::new();
        st.extend_from_slice(&self.stats_msg_count.to_le_bytes());
        st.extend_from_slice(&(self.schemas.len() as u16).to_le_bytes());
        st.extend_from_slice(&(self.channels.len() as u32).to_le_bytes());
        st.extend_from_slice(&(self.attachment_index.len() as u32).to_le_bytes());
        st.extend_from_slice(&(self.metadata_index.len() as u32).to_le_bytes());
        st.extend_from_slice(&(self.chunk_count as u32).to_le_bytes());
        st.extend_from_slice(&self.stats_first_ns.to_le_bytes());
        st.extend_from_slice(&self.stats_last_ns.to_le_bytes());
        // channel_message_counts 的前缀是映射字节数，空录制也必须写 0。
        st.extend_from_slice(&((self.channels.len() * 10) as u32).to_le_bytes());
        for (id, (_, count)) in &self.channels {
            st.extend_from_slice(&id.to_le_bytes());
            st.extend_from_slice(&count.to_le_bytes());
        }
        let mut o = Vec::new();
        record(&mut o, 0x0B, &st);
        self.file.write_all(&o)?;
        let summary_offset_start = {
            self.file.flush()?;
            self.file.get_mut().stream_position()?
        };

        // Footer
        let mut ft = Vec::new();
        ft.extend_from_slice(&summary_start.to_le_bytes());
        ft.extend_from_slice(&summary_offset_start.to_le_bytes());
        ft.extend_from_slice(&0u32.to_le_bytes()); // summary crc（读取器不校验）
        let mut o = Vec::new();
        record(&mut o, 0x02, &ft);
        self.file.write_all(&o)?;
        self.file.write_all(&MCAP_MAGIC)?;
        self.file.flush()?;
        Ok(())
    }
}

impl McapRecorder<std::io::Cursor<Vec<u8>>> {
    /// F3：内存录制（wasm/转换管线用；finish_into_vec 取字节）
    pub fn start_in_memory(opts: RecordOptions) -> std::io::Result<Self> {
        let mut file = BufWriter::new(std::io::Cursor::new(Vec::new()));
        file.write_all(&MCAP_MAGIC)?;
        let mut header = Vec::new();
        put_str(&mut header, ""); // profile
        put_str(&mut header, "xv-record");
        let mut out = Vec::new();
        record(&mut out, 0x01, &header);
        file.write_all(&out)?;
        Ok(Self {
            file,
            dest: McapDest::Memory,
            opts,
            channel_metadata: BTreeMap::new(),
            attachment_index: Vec::new(),
            metadata_index: Vec::new(),
            channels: BTreeMap::new(),
            schemas: BTreeMap::new(),
            chunk: Vec::new(),
            chunk_start_ns: 0,
            chunk_msg_count: 0,
            chunk_count: 0,
            stats_msg_count: 0,
            stats_first_ns: 0,
            stats_last_ns: 0,
            finished: false,
        })
    }

    /// 结束内存录制，返回完整 MCAP 字节。
    pub fn finish_into_vec(mut self) -> std::io::Result<Vec<u8>> {
        if self.finished {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "录制已结束",
            ));
        }
        self.finished = true;
        self.roll_chunk()?;
        self.finish_summary()?;
        self.file.flush()?;
        Ok(self.file.get_mut().take_buffer())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_in_memory_roundtrip() {
        // F3：内存 sink 与文件 sink 产出一致的 MCAP
        let mut rec = McapRecorder::start_in_memory(RecordOptions {
            chunk_target_bytes: 100,
            ..Default::default()
        })
        .unwrap();
        rec.add_schema(1, "test/Msg", "ros2msg", b"uint32 x")
            .unwrap();
        rec.add_channel(RecordingChannel {
            id: 5,
            schema_id: 1,
            topic: "/t".into(),
            message_encoding: "cdr".into(),
            track_id: 0,
        })
        .unwrap();
        for i in 0..3u64 {
            rec.record_message(RecordingMessage {
                channel_id: 5,
                sequence: i as u32,
                log_time_ns: 1000 + i * 10,
                publish_time_ns: 1000 + i * 10,
                data: vec![0xAB; 64],
            })
            .unwrap();
        }
        let bytes = rec.finish_into_vec().unwrap();
        assert!(bytes.starts_with(&MCAP_MAGIC));

        // 与文件版本逐字节一致（同输入同参数）
        let dir = std::env::temp_dir().join(format!("xv_record_mem_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("test.mcap");
        let mut rec = McapRecorder::<std::fs::File>::start(
            &path,
            RecordOptions {
                chunk_target_bytes: 100,
                ..Default::default()
            },
        )
        .unwrap();
        rec.add_schema(1, "test/Msg", "ros2msg", b"uint32 x")
            .unwrap();
        rec.add_channel(RecordingChannel {
            id: 5,
            schema_id: 1,
            topic: "/t".into(),
            message_encoding: "cdr".into(),
            track_id: 0,
        })
        .unwrap();
        for i in 0..3u64 {
            rec.record_message(RecordingMessage {
                channel_id: 5,
                sequence: i as u32,
                log_time_ns: 1000 + i * 10,
                publish_time_ns: 1000 + i * 10,
                data: vec![0xAB; 64],
            })
            .unwrap();
        }
        rec.finish().unwrap();
        let file_bytes = std::fs::read(&path).unwrap();
        assert_eq!(bytes, file_bytes, "内存 sink 与文件 sink 字节一致");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn records_and_roundtrips() {
        let dir = std::env::temp_dir().join(format!("xv_record_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("test.mcap");

        // 小 chunk 目标（100B）驱动滚动
        let mut rec = McapRecorder::<std::fs::File>::start(
            &path,
            RecordOptions {
                chunk_target_bytes: 100,
                ..Default::default()
            },
        )
        .unwrap();
        rec.add_schema(1, "test/Msg", "ros2msg", b"uint32 x")
            .unwrap();
        rec.add_channel(RecordingChannel {
            id: 5,
            schema_id: 1,
            topic: "/t".into(),
            message_encoding: "cdr".into(),
            track_id: 0,
        })
        .unwrap();
        for i in 0..3u64 {
            rec.record_message(RecordingMessage {
                channel_id: 5,
                sequence: i as u32,
                log_time_ns: 1000 + i * 10,
                publish_time_ns: 1000 + i * 10,
                data: vec![0xAB; 64],
            })
            .unwrap();
        }
        let out = rec.finish().unwrap();
        assert_eq!(out, path);
        assert!(!path.with_extension("mcap.partial").exists());

        // xv-mcap 读回：消息守恒
        let summary = xv_mcap::read_summary(&path).unwrap();
        assert_eq!(summary.channels.len(), 1);
        let stats = summary.statistics.unwrap();
        assert_eq!(stats.message_count, 3);
        assert_eq!(stats.message_start_time, 1000);
        assert_eq!(stats.message_end_time, 1020);

        let mut msgs = Vec::new();
        for m in xv_mcap::MessageStream::open(&path).unwrap() {
            msgs.push(m.unwrap());
        }
        assert_eq!(msgs.len(), 3);
        assert_eq!(msgs[0].data.len(), 64);
        assert_eq!(msgs[2].log_time_ns, 1020);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
