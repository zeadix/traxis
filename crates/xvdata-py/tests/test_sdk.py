"""xvdata Python SDK 的验收测试（X3.1）：转换 → 打开 → 通道 → 序列 → 录制。

跑法：仓库根目录
  maturin build -m crates/xvdata-py/Cargo.toml && pip install target/wheels/*.whl
  python -m pytest crates/xvdata-py/tests/test_sdk.py
"""
import json
import struct
from pathlib import Path

import pytest

import xvdata

REPO = Path(__file__).resolve().parents[3]


@pytest.fixture(scope="module")
def pkg_dir(tmp_path_factory):
    out = tmp_path_factory.mktemp("sdk") / "pkg"
    xvdata.convert(str(REPO / "apps/web/public/convert-fixture.mcap"), str(out))
    assert (out / "index.bin").is_file()
    return out


def test_open_and_channels(pkg_dir):
    pkg = xvdata.open(str(pkg_dir))
    chs = pkg.channels()
    assert len(chs) >= 1
    assert chs[0]["topic"]
    assert chs[0]["encoding"]


def test_series_size_and_filter(pkg_dir):
    pkg = xvdata.open(str(pkg_dir))
    ch = pkg.channels()[0]["id"]
    t, v = pkg.series(ch)
    assert len(t) == len(v) and len(t) == 50
    assert t == sorted(t)
    # 尺寸曲线：全为正
    assert all(x > 0 for x in v)
    # 过滤表达式（json 通道的元数据字段）
    t2, v2 = pkg.series(ch, filter="size == 1")
    assert len(t2) <= len(t)


def test_series_arrow_table(pkg_dir):
    pa = pytest.importorskip("pyarrow")
    pkg = xvdata.open(str(pkg_dir))
    ch = pkg.channels()[0]["id"]
    table = xvdata.series(pkg, ch)
    assert isinstance(table, pa.Table)
    assert table.column_names == ["time_ns", "value"]
    assert table.num_rows == 50


def test_record_mcap(tmp_path):
    rec = xvdata.McapRecorder.open(str(tmp_path / "out.mcap"))
    rec.add_channel(1, "/py/test")
    for i in range(10):
        rec.write(1, json.dumps({"i": i}).encode(), log_time_ns=1_000_000 * (i + 1))
    out = rec.finish()
    assert Path(out).is_file()
    data = Path(out).read_bytes()
    assert data[:8] == b"\x89MCAP0\r\n"
    assert data[-8:] == b"\x89MCAP0\r\n"
    # 收尾后再写要报错
    with pytest.raises(Exception):
        rec.write(1, b"x", log_time_ns=1)


def test_convert_rejects_overwrite_without_force(pkg_dir):
    with pytest.raises(Exception):
        xvdata.convert(str(REPO / "apps/web/public/convert-fixture.mcap"), str(pkg_dir))
