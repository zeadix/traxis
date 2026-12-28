# traxis Python SDK · xvdata

用 Python 按记录时间读取本地 XVP 目录、单文件和分段录制，提取 JSON 数值曲线或原始消息。目录包与 ZIP64 单文件共用 CLI 的范围读取器。

## 开发安装

在仓库根目录激活 Python 虚拟环境，使用 Rust 和 maturin 构建本地扩展。

```bash
python -m pip install 'maturin>=1.5,<2' pytest
maturin develop --locked -m crates/xvdata-py/Cargo.toml
python -m pytest crates/xvdata-py/tests/test_sdk.py
```

可选安装 `pyarrow` 或 `numpy`。所有测试在临时目录生成合成录制。

## 打开和读取

```python
import xvdata

pkg = xvdata.open("run.xvp")
print(pkg.info())
for channel in pkg.channels():
    print(channel["id"], channel["topic"], channel["encoding"], channel["schema"])

vehicle = next(c for c in pkg.channels() if c["topic"] == "/vehicle/state")
ch = vehicle["id"]
start = pkg.info()["start_ns"]
end = start + 2_000_000_000

for msg in pkg.iter_messages(ch, t0=start, t1=end):
    print(msg.channel_id, msg.log_time_ns, msg.publish_time_ns, msg.sequence, len(msg.data))

for ns, value in pkg.iter_series(ch, "speed_kph", start, end, filter="speed_kph > 20"):
    print(ns, value)

times, values = pkg.series(ch, "__size", start, end)
table = xvdata.series(pkg, ch, "speed_kph", start, end)
```

- `t0`、`t1` 使用整数纳秒表示记录时间，包含区间两端。省略时读取对应方向的全部时间。消息另带原始发布时间。
- `iter_messages` 和 `iter_series` 二分定位命中的块，逐块读取和解码。打开时保留各分段索引，读取后释放文件句柄。大区间建议直接消费迭代器。
- `__size` 返回消息体字节数。JSON 数值路径可写成 `wheels.0.rpm`，缺字段或非有限值会跳过。其他消息编码可读取原始字节和尺寸。视频轨、图像轨需要独立帧解码器。
- `pkg.series` 将结果收集为两列列表。`xvdata.series` 优先返回 PyArrow 表，列类型为 `time_ns: uint64` 和 `value: float64`。缺少 PyArrow 时返回同名列的字典，使用 NumPy 数组或 Python 列表。

## 分段录制

```python
run = xvdata.open("session.xvseq")
# 也可显式传入本地单文件和目录，顺序不限
run = xvdata.open_sequence(["second.xvp", "first/"])
print(run.info()["segments"])
```

清单遵循 `traxis-sequence/1`。可用仓库中的 `python scripts/xvp-sequence.py <目录>` 生成，也可以手写。

```json
{"format":"traxis-sequence/1","segments":["first/","second.xvp"]}
```

清单上限 128 KiB，包含 1 至 256 段。清单内使用相对路径，目录以 `/` 结束，文件名中的空格可编码成 `%20`。远程链接、越界路径、重复分段、时间重叠或通道与 schema 不一致会被拒绝。各段按记录时间排序，间隙不补值。

参数或分段定义有误会抛出 `ValueError`，时间类型不正确会抛出 `TypeError`。文件缺失、块截断、索引损坏或块解码失败会抛出 `OSError`。迭代器在消费时执行查询，应在遍历处捕获异常。读取期间保持源文件不变。此接口不连接实时流或 HTTP 远端。

## 录制与转换

```python
import xvdata

rec = xvdata.McapRecorder.open("recording.mcap")
rec.add_channel(1, "/vehicle/state")
rec.write(1, b'{"speed_kph": 42}', log_time_ns=1_000_000_000)
rec.finish()
xvdata.convert("recording.mcap", "out_dir")
pkg = xvdata.open("out_dir")
```

## 按时间读取视频包

`iter_video` 支持单通道视频轨，时间范围使用整数纳秒 PTS，包含区间两端。按分段顺序读取，跨分段时读取各段独立的编码配置。每次最多读取一个 GOP，上限为 128 MiB 和 65,536 帧。返回原编码字节，像素解码由调用方完成。

```python
camera = next(ch for ch in pkg.channels() if ch.get("video_codec"))
for packet in pkg.iter_video(camera["id"], t0=start, t1=end, preroll=True):
    print(packet.codec, packet.pts_ns, packet.dts_ns, packet.keyframe,
          packet.preroll, len(packet.data))
```

默认仅返回窗口内的帧。中途开始解码时设置 `preroll=True`，将标记为 `packet.preroll` 的前置帧送入解码器，但在目标时间前不展示。编码标识、配置和解码器额外数据分别见 `codec`、`codec_config`、`extradata`。视频与消息的时间原点可能不同，使用前请核对。普通 JPEG 消息通过 `iter_messages` 读取。
