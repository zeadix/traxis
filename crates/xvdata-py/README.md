# traxis 的 Python SDK（`xvdata`）

[XVP 录制包](https://github.com/zeadix/traxis) 的 Python 读取与录制接口（PyO3 扩展，核心是
Rust——读数不经过解释器循环）。

## 安装

```bash
pip install xvdata            # crates.io / PyPI 发布前的本地装法见下
# 开发：仓库根目录
maturin develop --release -m crates/xvdata-py/Cargo.toml
```

## 用法

```python
import xvdata

pkg = xvdata.open("path/to/pkg")            # XVP 目录包
for ch in pkg.channels():
    print(ch["id"], ch["topic"], ch["encoding"], ch["schema"])

table = xvdata.series(pkg, 12, "speed_kph")  # pyarrow.Table（列 time_ns / value）
print(table.num_rows)

# 过滤表达式与查看器同一套语法
t, v = pkg.series(12, "speed_kph", filter="speed_kph > 20")

xvdata.convert("recording.mcap", "out_dir")  # 录制 → XVP 目录包

rec = xvdata.McapRecorder("out.mcap")
rec.add_channel(1, "/vehicle/state")
rec.write(1, b'{"speed_kph": 42}', log_time_ns=1_000_000_000)
print(rec.finish())
```

## 接口

| | |
|---|---|
| `xvdata.open(path)` | 打开目录包 → `Package` |
| `Package.channels()` | 通道清单（id/topic/encoding/schema/track_id） |
| `Package.series(channel, path, t0, t1, filter)` | (times, values)，path = `__size` 按消息尺寸 |
| `xvdata.series(pkg, ...)` | 同上，出 Arrow 表（pyarrow 缺席退回 dict） |
| `xvdata.convert(input, out, force)` | 录制 → XVP 目录包 |
| `xvdata.McapRecorder.open(path)` | 录制 MCAP：`add_channel` / `write` / `finish` |

单文件包（.xvp bundle）与流式实时源不在这个接口里——网页查看器与 xvdata-agent 各管各的。
