"""xvdata 的 Python SDK（X3.1）。

    import xvdata
    pkg = xvdata.open("path/to/pkg")          # XVP 目录包、单文件或 .xvseq
    pkg.channels()                             # 通道清单
    pkg.series(12, "speed_kph")                # (times, values)
    xvdata.series(pkg, 12, "speed_kph")        # pyarrow.Table（没装 pyarrow 退回 dict）
    xvdata.convert("rec.mcap", "out_dir")      # 录制 → XVP 目录包
    rec = xvdata.McapRecorder.open("out.mcap")      # 录制 MCAP

打开包、取数、转换、录制的实现在 Rust 扩展模块 ``xvdata._native`` 里（PyO3）。
"""

from __future__ import annotations

from typing import Any

from . import _native
from ._reader import Message, Package, VideoPacket, open, open_sequence

__version__ = "0.3.0"
__all__ = ["open", "open_sequence", "Package", "Message", "VideoPacket", "convert", "series", "show", "McapRecorder", "__version__"]


def show(path: str, base: str = "https://xvdata.example", height: int = 540):
    """在笔记本里嵌查看器（X5.5）。

    返回一个 IPython HTML 对象（Jupyter/VSCode/Colab 直接显示）。`base` 是查看器的
    部署地址（默认占位，需改成你自己的部署）；`path` 会作为 ?pkg= 深链传过去，
    相对路径表示该包由同一静态服务器提供。

    没有 IPython 时抛 ImportError（脚本场景用 open() 即可）。
    """
    from urllib.parse import quote

    src = f"{base.rstrip('/')}/?pkg={quote(path)}"
    html = f'<iframe src="{src}" width="100%" height="{height}" frameborder="0" allowfullscreen></iframe>'
    try:
        from IPython.display import HTML, display

        display(HTML(html))
        return None
    except ModuleNotFoundError as e:
        raise ImportError("xvdata.show() 需要在笔记本环境里用（缺 IPython）") from e


def convert(input: str, out: str, force: bool = False) -> None:
    """把一段录制（.mcap / .db3 / .bag）转换成 XVP 目录包。"""
    _native.convert(str(input), str(out), force)


def series(pkg: Any, channel: int, path: str = "__size", t0=None, t1=None, filter=None):
    """一条数值序列，出 Arrow 表。

    装了 pyarrow 就是 ``pa.Table``（列：time_ns uint64 / value float64）；
    没装 pyarrow 退回 dict（{"time_ns": [...], "value": [...]}，NumPy 数组或 list）。
    """
    times, values = pkg.series(channel, path, t0, t1, filter)
    try:
        import pyarrow as pa

        return pa.table({"time_ns": pa.array(times, type=pa.uint64()),
                         "value": pa.array(values, type=pa.float64())})
    except ModuleNotFoundError:
        try:
            import numpy as np

            return {"time_ns": np.asarray(times, dtype="uint64"), "value": np.asarray(values, dtype="float64")}
        except ModuleNotFoundError:
            return {"time_ns": times, "value": values}


# PyO3 的 pyclass 不许继承：录制器直接用 _native 的（静态方法 open）。
McapRecorder = _native.McapRecorder
