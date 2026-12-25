//! xvdata 的 Python SDK（X3.1）：`xvdata` 包的 Rust 扩展模块 `_native`。
//!
//! Python 侧的 `xvdata/__init__.py` 在这上面包装：`open()` 返回包对象，`series()` 出
//! Arrow 表（有 pyarrow 就用 pyarrow.Table，没有就退回 dict），`convert()` 复用
//! xv-convert 的转换管线，`McapRecorder` 复用 xv-record。
//!
//! 接口面刻意小：打开目录包、列通道、按路径取序列、转换、录制。单文件包（.xvp bundle）
//! 与流式实时源不在这里（网页查看器与 xvdata-agent 各管各的）。
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use pyo3::exceptions::{PyIOError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::PyDict;

/// 目录包的字节读取（带整包缓存——pack 是只读的，缓存到进程退出都安全）。
struct DirPacks {
    root: PathBuf,
    cache: Mutex<HashMap<String, Vec<u8>>>,
}

impl xv_query::PackBytes for DirPacks {
    fn pack_bytes(&self, pack_path: &str) -> Result<Vec<u8>, String> {
        let mut cache = self.cache.lock().unwrap();
        if let Some(b) = cache.get(pack_path) {
            return Ok(b.clone());
        }
        let bytes = std::fs::read(self.root.join(pack_path))
            .map_err(|e| format!("读取 {pack_path} 失败：{e}"))?;
        cache.insert(pack_path.to_string(), bytes.clone());
        Ok(bytes)
    }
}

/// 打开的数据包：目录包（index.bin 所在目录）。
#[pyclass]
struct Package {
    index: xv_format::PackageIndex,
    packs: DirPacks,
}

#[pymethods]
impl Package {
    #[staticmethod]
    fn open(path: &str) -> PyResult<Package> {
        let root = PathBuf::from(path);
        if !root.join("index.bin").is_file() {
            return Err(PyIOError::new_err(format!(
                "不是 XVP 目录包：{path}（缺 index.bin；单文件包与实时流不在这个接口里）"
            )));
        }
        let bytes = std::fs::read(root.join("index.bin"))
            .map_err(|e| PyIOError::new_err(format!("读 index.bin 失败：{e}")))?;
        let index = xv_format::PackageIndex::decode(&bytes)
            .map_err(|e| PyValueError::new_err(format!("索引解码失败：{e}")))?;
        Ok(Package {
            index,
            packs: DirPacks {
                root,
                cache: Mutex::new(HashMap::new()),
            },
        })
    }

    /// 包元信息：起点、通道数与轨道数。
    fn info<'py>(&self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        let start_ns = self
            .index
            .blocks
            .iter()
            .map(|b| b.start_time_ns)
            .min()
            .unwrap_or(0);
        let d = PyDict::new(py);
        d.set_item("channels", self.index.channels.len())?;
        d.set_item("tracks", self.index.tracks.len())?;
        d.set_item("start_ns", start_ns)?;
        d.set_item("dir", self.packs.root.display().to_string())?;
        Ok(d)
    }

    /// 通道清单：id / topic / encoding / schema 名 / 所属轨。
    fn channels<'py>(&self, py: Python<'py>) -> PyResult<Vec<Bound<'py, PyDict>>> {
        let mut out = Vec::new();
        for ch in &self.index.channels {
            let d = PyDict::new(py);
            let schema = self
                .index
                .schemas
                .iter()
                .find(|s| s.schema_id == ch.schema_id)
                .map(|s| s.name.clone());
            d.set_item("id", ch.channel_id)?;
            d.set_item("topic", &ch.topic)?;
            d.set_item("encoding", &ch.message_encoding)?;
            d.set_item("schema", schema)?;
            d.set_item("track_id", ch.track_id)?;
            out.push(d);
        }
        Ok(out)
    }

    /// 一条数值序列：(时间戳列表, 数值列表)。缺失值（表达式不匹配 / 非有限数）不出现。
    #[pyo3(signature = (channel, path = "__size", t0 = None, t1 = None, filter = None))]
    fn series(
        &self,
        channel: u16,
        path: &str,
        t0: Option<u64>,
        t1: Option<u64>,
        filter: Option<&str>,
    ) -> PyResult<(Vec<f64>, Vec<f64>)> {
        let expr = match filter {
            None | Some("") => None,
            Some(text) => Some(
                xv_query::parse(text)
                    .map_err(|e| PyValueError::new_err(format!("过滤表达式错误：{e}")))?,
            ),
        };
        let ch = self.index.channels.iter().find(|c| c.channel_id == channel);
        let is_json = ch
            .map(|c| c.message_encoding.eq_ignore_ascii_case("json"))
            .unwrap_or(false);
        let path_is_size = path == "__size";
        if !path_is_size && !is_json {
            // 非 JSON 通道没有字段路径（ROS 消息的解码不在 SDK 里，那是查看器的事）
            return Err(PyValueError::new_err(format!(
                "通道 {channel} 非 json 编码：path 只能是 __size"
            )));
        }
        let mut times: Vec<f64> = Vec::new();
        let mut values: Vec<f64> = Vec::new();
        xv_query::channel_messages(
            &self.index,
            &self.packs,
            channel,
            t0.unwrap_or(0),
            t1.unwrap_or(u64::MAX),
            |t, data| {
                let v = if path_is_size {
                    Some(data.len() as f64)
                } else {
                    xv_query::json_path_value(data, path)
                };
                if let Some(v) = v {
                    let pass = match &expr {
                        Some(e) => {
                            // json 通道把消息解析出来给表达式；其余通道只有 size 可用
                            let msg: Option<serde_json::Value> = if is_json {
                                serde_json::from_slice(data).ok()
                            } else {
                                None
                            };
                            xv_query::eval(e, msg.as_ref(), data.len()).truthy()
                        }
                        None => true,
                    };
                    if pass {
                        times.push(t as f64);
                        values.push(v);
                    }
                }
                Ok(true)
            },
        )
        .map_err(|e| PyIOError::new_err(format!("遍历失败：{e}")))?;
        Ok((times, values))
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
    m.add_class::<McapRecorder>()?;
    m.add_function(wrap_pyfunction!(convert, m)?)?;
    Ok(())
}
