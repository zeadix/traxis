//! Python SDK. Local files and directory packages use the same range reader
//! as the CLI. Python orchestrates segments, Rust processes one block at a time.
use std::collections::HashMap;
use std::path::PathBuf;

use pyo3::exceptions::{PyIOError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyBytes, PyDict};
use xv_bundle::LocalPackage;
use xv_format::{BlockHeader, ChannelRecord, MessageRecord, PackageIndex, TrackKind};

#[pyclass]
struct Package {
    index: PackageIndex,
    source: LocalPackage,
    gop_offsets: Vec<usize>,
}

type Packet<'py> = (u64, u64, bool, Bound<'py, PyBytes>);

impl Package {
    fn video_track(&self, channel: u16) -> PyResult<&xv_format::TrackRecord> {
        let id = self.channel(channel)?.track_id;
        self.index
            .tracks
            .iter()
            .find(|t| t.track_id == id && t.kind == TrackKind::Video && t.channel_ids == [channel])
            .ok_or_else(|| PyValueError::new_err("expected a single-channel video track"))
    }

    fn channel(&self, id: u16) -> PyResult<&ChannelRecord> {
        self.index
            .channels
            .iter()
            .find(|c| c.channel_id == id)
            .ok_or_else(|| PyValueError::new_err(format!("unknown channel {id}")))
    }

    fn visit(
        &self,
        channel: u16,
        block: usize,
        t0: u64,
        t1: u64,
        mut visitor: impl FnMut(MessageRecord),
    ) -> PyResult<()> {
        let b = self
            .index
            .blocks
            .get(block)
            .ok_or_else(|| PyValueError::new_err("block out of bounds"))?;
        if self.channel(channel)?.track_id != b.track_id {
            return Err(PyValueError::new_err("channel and block track mismatch"));
        }
        let name = self
            .index
            .file_paths
            .get(b.pack_path_id as usize)
            .ok_or_else(|| PyValueError::new_err("unknown block pack"))?;
        let bytes = self
            .source
            .read(name, Some((b.pack_offset, b.block_length)))
            .map_err(PyIOError::new_err)?;
        let header = BlockHeader::decode(&bytes).map_err(|e| PyIOError::new_err(e.to_string()))?;
        if header.track_id != b.track_id
            || header.start_time_ns != b.start_time_ns
            || header.end_time_ns != b.end_time_ns
            || header.payload_crc32 != b.crc32
            || header.compression != b.compression
            || header.message_count as u64 != b.message_count
        {
            return Err(PyIOError::new_err("inconsistent block header and index"));
        }
        xv_query::walk::visit_block(
            &bytes,
            |id| id == channel,
            t0,
            t1,
            |message| {
                visitor(message);
                Ok(true)
            },
        )
        .map_err(|e| PyIOError::new_err(format!("{name}, block {block}: {e}")))?;
        Ok(())
    }
}

type RawMessage<'py> = (u64, u64, u32, Bound<'py, PyBytes>);

#[pymethods]
impl Package {
    #[staticmethod]
    fn open(path: &str) -> PyResult<Package> {
        let source = LocalPackage::open(std::path::Path::new(path)).map_err(PyIOError::new_err)?;
        let index = source
            .index("")
            .map_err(|error| PyIOError::new_err(format!("{path}: {error}")))?;
        if index.end_time_ns < index.start_time_ns {
            return Err(PyValueError::new_err("inverted recording range"));
        }
        for track in &index.tracks {
            if matches!(track.kind, TrackKind::Video | TrackKind::Image) {
                continue;
            }
            let blocks = index.track_blocks(track);
            if blocks.iter().any(|b| b.end_time_ns < b.start_time_ns)
                || blocks
                    .windows(2)
                    .any(|pair| pair[1].start_time_ns < pair[0].end_time_ns)
            {
                return Err(PyValueError::new_err("invalid block order"));
            }
        }
        // Precompute once so sequential iteration never rescans preceding GOPs.
        let mut gop_offsets = Vec::with_capacity(index.gops.len());
        let mut offset = 0;
        for gop in &index.gops {
            if gop.frame_count > (index.frames.len() - offset) as u64 {
                return Err(PyValueError::new_err("invalid GOP frame count"));
            }
            gop_offsets.push(offset);
            offset += gop.frame_count as usize;
        }
        if offset != index.frames.len() {
            return Err(PyValueError::new_err("incomplete GOP frame table"));
        }
        for track in index
            .tracks
            .iter()
            .filter(|t| t.kind == TrackKind::Video && t.gop_count > 0)
        {
            let start = track.gop_first as usize;
            let end = start + track.gop_count as usize;
            let limit = gop_offsets.get(end).copied().unwrap_or(offset);
            if gop_offsets[start] as u64 != track.frame_first
                || (limit - gop_offsets[start]) as u64 != track.frame_count
                || index.gops[start..end]
                    .windows(2)
                    .any(|pair| pair[0].start_pts_ns > pair[1].start_pts_ns)
            {
                return Err(PyValueError::new_err("invalid video track range"));
            }
        }
        Ok(Package {
            index,
            source,
            gop_offsets,
        })
    }

    fn compatible(&self, other: &Package) -> bool {
        let a = &self.index;
        let b = &other.index;
        a.channels.len() == b.channels.len()
            && a.channels.iter().all(|c| b.channels.contains(c))
            && a.schemas.len() == b.schemas.len()
            && a.schemas.iter().all(|s| b.schemas.contains(s))
            && a.tracks.len() == b.tracks.len()
            && a.tracks.iter().all(|track| {
                b.tracks.iter().any(|candidate| {
                    candidate.track_id == track.track_id && candidate.kind == track.kind
                })
            })
    }

    fn info<'py>(&self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        let d = PyDict::new(py);
        d.set_item("channels", self.index.channels.len())?;
        d.set_item("tracks", self.index.tracks.len())?;
        d.set_item("start_ns", self.index.start_time_ns)?;
        d.set_item("end_ns", self.index.end_time_ns)?;
        Ok(d)
    }

    fn channels<'py>(&self, py: Python<'py>) -> PyResult<Vec<Bound<'py, PyDict>>> {
        let mut out = Vec::new();
        for ch in &self.index.channels {
            let d = PyDict::new(py);
            let schema = self
                .index
                .schemas
                .iter()
                .find(|s| s.schema_id == ch.schema_id)
                .map(|s| &s.name);
            d.set_item("id", ch.channel_id)?;
            d.set_item("topic", &ch.topic)?;
            d.set_item("encoding", &ch.message_encoding)?;
            d.set_item("schema", schema)?;
            d.set_item("track_id", ch.track_id)?;
            if let Ok(track) = self.video_track(ch.channel_id) {
                d.set_item("video_codec", &track.codec)?;
            }
            out.push(d);
        }
        Ok(out)
    }

    fn video_range(&self, channel: u16, t0: u64, t1: u64) -> PyResult<(usize, usize)> {
        let track = self.video_track(channel)?;
        let base = track.gop_first as usize;
        let gops = &self.index.gops[base..base + track.gop_count as usize];
        let first = gops
            .partition_point(|g| g.start_pts_ns < t0)
            .saturating_sub(1);
        let end = gops.partition_point(|g| g.start_pts_ns <= t1);
        Ok((base + first, base + end))
    }

    fn video_config<'py>(
        &self,
        py: Python<'py>,
        channel: u16,
    ) -> PyResult<(&str, &str, Bound<'py, PyBytes>)> {
        let track = self.video_track(channel)?;
        Ok((
            &track.codec,
            &track.codec_config,
            PyBytes::new(py, &track.extradata),
        ))
    }

    fn video_packets<'py>(
        &self,
        py: Python<'py>,
        channel: u16,
        g: usize,
        t0: u64,
        t1: u64,
        preroll: bool,
    ) -> PyResult<Vec<Packet<'py>>> {
        let track = self.video_track(channel)?;
        let base = track.gop_first as usize;
        if !(base..base + track.gop_count as usize).contains(&g) {
            return Err(PyValueError::new_err("GOP and channel mismatch"));
        }
        let entry = &self.index.gops[g];
        let start = self.gop_offsets[g];
        let frames = &self.index.frames[start..start + entry.frame_count as usize];
        if !frames.iter().any(|f| (t0..=t1).contains(&f.pts_ns)) {
            return Ok(Vec::new());
        }
        if entry.byte_length > 128 << 20 || frames.len() > 65536 {
            return Err(PyValueError::new_err("video GOP exceeds SDK budget"));
        }
        let name = self
            .index
            .file_paths
            .get(entry.pack_path_id as usize)
            .ok_or_else(|| PyValueError::new_err("unknown video pack"))?;
        let bytes = self
            .source
            .read(name, Some((entry.pack_offset, entry.byte_length)))
            .map_err(PyIOError::new_err)?;
        let mut out = Vec::new();
        let mut previous_end = 0;
        for frame in frames {
            if frame.pts_ns > t1 || (!preroll && frame.pts_ns < t0) {
                continue;
            }
            let end = frame
                .byte_offset
                .checked_add(frame.byte_length)
                .filter(|end| {
                    *end <= entry.byte_length
                        && frame.byte_length > 0
                        && frame.byte_offset >= previous_end
                })
                .ok_or_else(|| PyValueError::new_err("invalid video packet span"))?;
            previous_end = end;
            let data = &bytes[frame.byte_offset as usize..end as usize];
            out.push((
                frame.pts_ns,
                frame.dts_ns,
                frame.is_keyframe(),
                PyBytes::new(py, data),
            ));
        }
        Ok(out)
    }

    fn block_range(&self, channel: u16, t0: u64, t1: u64) -> PyResult<(usize, usize)> {
        let track_id = self.channel(channel)?.track_id;
        let track = self
            .index
            .tracks
            .iter()
            .find(|track| track.track_id == track_id)
            .ok_or_else(|| PyValueError::new_err("channel not assigned to a track"))?;
        if matches!(track.kind, TrackKind::Video | TrackKind::Image) {
            return Err(PyValueError::new_err(
                "media tracks require a frame decoder",
            ));
        }
        let blocks = self.index.track_blocks(track);
        let start = blocks.partition_point(|block| block.end_time_ns < t0);
        let end = blocks.partition_point(|block| block.start_time_ns <= t1);
        let base = track.block_first as usize;
        Ok((base + start, base + end))
    }

    fn messages<'py>(
        &self,
        py: Python<'py>,
        channel: u16,
        block: usize,
        t0: u64,
        t1: u64,
    ) -> PyResult<Vec<RawMessage<'py>>> {
        let mut out = Vec::new();
        self.visit(channel, block, t0, t1, |m| {
            out.push((
                m.log_time_ns,
                m.publish_time_ns,
                m.sequence,
                PyBytes::new(py, &m.data),
            ));
        })?;
        out.sort_by_key(|row| row.0);
        Ok(out)
    }
}

/// Parse a query once for all blocks and segments.
#[pyclass]
struct SeriesQuery {
    channel: u16,
    path: String,
    is_json: bool,
    expr: Option<xv_query::Expr>,
}

#[pymethods]
impl SeriesQuery {
    #[new]
    #[pyo3(signature = (package, channel, path, filter = None))]
    fn new(package: &Package, channel: u16, path: String, filter: Option<&str>) -> PyResult<Self> {
        let is_json = package
            .channel(channel)?
            .message_encoding
            .eq_ignore_ascii_case("json");
        if path.is_empty() || (!is_json && path != "__size") {
            return Err(PyValueError::new_err(
                "a nonempty JSON path or __size is required",
            ));
        }
        let expr = filter
            .filter(|s| !s.is_empty())
            .map(xv_query::parse)
            .transpose()
            .map_err(|e| PyValueError::new_err(format!("invalid filter: {e}")))?;
        Ok(Self {
            channel,
            path,
            is_json,
            expr,
        })
    }

    fn read(&self, package: &Package, block: usize, t0: u64, t1: u64) -> PyResult<Vec<(u64, f64)>> {
        let mut out = Vec::new();
        package.visit(self.channel, block, t0, t1, |m| {
            let value = if self.path == "__size" {
                Some(m.data.len() as f64)
            } else {
                xv_query::json_path_value(&m.data, &self.path)
            };
            if let Some(v) = value.filter(|v| v.is_finite()) {
                if let Some(expr) = &self.expr {
                    let msg = if self.is_json {
                        serde_json::from_slice(&m.data).ok()
                    } else {
                        None
                    };
                    if !xv_query::eval(expr, msg.as_ref(), m.data.len()).truthy() {
                        return;
                    }
                }
                out.push((m.log_time_ns, v));
            }
        })?;
        out.sort_by_key(|row| row.0);
        Ok(out)
    }
}

/// 录制 MCAP（复用 xv-record）：add_channel 注册、write 写消息（原始字节；json 通道传 UTF-8 文本）、
/// finish 收尾。收尾后不能再写。
#[pyclass]
struct McapRecorder {
    inner: Option<xv_record::McapRecorder<std::fs::File>>,
    sequences: HashMap<u16, u32>,
}

/// inner 已收尾（take 过）就报错：收尾后不能再写。
fn inner_mut(rec: &mut McapRecorder) -> PyResult<&mut xv_record::McapRecorder<std::fs::File>> {
    rec.inner
        .as_mut()
        .ok_or_else(|| PyValueError::new_err("录制已收尾，不能再写"))
}

#[pymethods]
impl McapRecorder {
    #[staticmethod]
    fn open(path: &str) -> PyResult<McapRecorder> {
        let inner = xv_record::McapRecorder::<std::fs::File>::start(
            PathBuf::from(path).as_path(),
            xv_record::RecordOptions::default(),
        )
        .map_err(|e| PyIOError::new_err(format!("写不出 {path}：{e}")))?;
        Ok(McapRecorder {
            inner: Some(inner),
            sequences: HashMap::new(),
        })
    }

    /// 注册通道。schema 名留空 = 无 schema（json 通道）；给了 schema 名就要给 schema 数据。
    #[pyo3(signature = (channel_id, topic, encoding = "json", schema_name = None, schema_data = None))]
    fn add_channel(
        &mut self,
        channel_id: u16,
        topic: &str,
        encoding: &str,
        schema_name: Option<&str>,
        schema_data: Option<&[u8]>,
    ) -> PyResult<()> {
        let (schema_id, data) = match (schema_name, schema_data) {
            (Some(_), Some(bytes)) => (channel_id, bytes.to_vec()),
            _ => (0xFFFF, Vec::new()),
        };
        if let Some(name) = schema_name.filter(|_| schema_id != 0xFFFF) {
            inner_mut(self)?
                .add_schema(schema_id, name, "ros2msg", &data)
                .map_err(|e| PyIOError::new_err(format!("写 schema 失败：{e}")))?;
        }
        inner_mut(self)?
            .add_channel(xv_record::RecordingChannel {
                id: channel_id,
                schema_id,
                topic: topic.to_string(),
                message_encoding: encoding.to_string(),
                track_id: 0,
            })
            .map_err(|e| PyIOError::new_err(format!("写通道失败：{e}")))?;
        Ok(())
    }

    /// 写一条消息。
    fn write(&mut self, channel_id: u16, data: &[u8], log_time_ns: u64) -> PyResult<()> {
        let seq = match self.sequences.get_mut(&channel_id) {
            Some(s) => {
                *s += 1;
                *s
            }
            None => {
                self.sequences.insert(channel_id, 0);
                0
            }
        };
        inner_mut(self)?
            .record_message(xv_record::RecordingMessage {
                channel_id,
                sequence: seq,
                log_time_ns,
                publish_time_ns: log_time_ns,
                data: data.to_vec(),
            })
            .map_err(|e| PyIOError::new_err(format!("写消息失败：{e}")))?;
        Ok(())
    }

    /// 收尾（写 footer）。
    fn finish(&mut self) -> PyResult<String> {
        match self.inner.take() {
            Some(rec) => match rec.finish() {
                Ok(p) => Ok(p.display().to_string()),
                Err(e) => Err(PyIOError::new_err(format!("收尾失败：{e}"))),
            },
            None => Err(PyValueError::new_err("录制已收尾")),
        }
    }
}

/// 转换：录制（.mcap / .db3 / .bag）→ XVP 目录包。复用 xv-convert 的管线。
#[pyfunction]
#[pyo3(signature = (input, out, force = false))]
fn convert(input: &str, out: &str, force: bool) -> PyResult<()> {
    let opts = xv_convert::ConvertOptions {
        force,
        ..Default::default()
    };
    xv_convert::convert_mcap_to_xvp(
        PathBuf::from(input).as_path(),
        PathBuf::from(out).as_path(),
        &opts,
    )
    .map_err(|e| PyIOError::new_err(format!("转换失败：{e}")))?;
    Ok(())
}

#[pymodule]
fn _native(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<Package>()?;
    m.add_class::<SeriesQuery>()?;
    m.add_class::<McapRecorder>()?;
    m.add_function(wrap_pyfunction!(convert, m)?)?;
    Ok(())
}
