"""xvdata Python SDK 的验收测试（X3.1）：转换 → 打开 → 通道 → 序列 → 录制。

跑法：仓库根目录
  maturin build -m crates/xvdata-py/Cargo.toml && pip install target/wheels/*.whl
  python -m pytest crates/xvdata-py/tests/test_sdk.py
"""
import json
from zipfile import ZipFile
from urllib.parse import quote
from pathlib import Path

import pytest

import xvdata

EPOCH = 1_700_000_000_000_000_001


def make_recording(root, name, start, count=4, topic="/py/test"):
    rec = xvdata.McapRecorder.open(str(root / (name + ".mcap")))
    rec.add_channel(1, topic)
    for i in range(count):
        rec.write(1, json.dumps({"i": i}).encode(), log_time_ns=start + i)
    rec.finish()
    out = root / name
    xvdata.convert(root / (name + ".mcap"), out)
    return out


def bundle(directory):
    path = directory.with_suffix(".single.xvp") if directory.suffix == ".xvp" else directory.with_suffix(".xvp")
    with ZipFile(path, "w") as archive:
        for child in directory.rglob("*"):
            if child.is_file():
                archive.write(child, child.relative_to(directory).as_posix())
    return path


@pytest.fixture(scope="module")
def pkg_dir(tmp_path_factory):
    return make_recording(tmp_path_factory.mktemp("sdk"), "pkg", EPOCH, count=50)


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
    assert table["time_ns"].type == pa.uint64()
    assert table["time_ns"][0].as_py() == EPOCH
    empty = xvdata.series(pkg, ch, t1=EPOCH-1)
    assert empty.num_rows == 0 and empty.schema == table.schema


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
        xvdata.convert(pkg_dir.with_suffix(".mcap"), pkg_dir)


def test_bundle_and_directory_preserve_exact_times_and_bytes(pkg_dir):
    directory = xvdata.open(pkg_dir)
    single = xvdata.open(bundle(pkg_dir))
    ch = directory.channels()[0]["id"]
    assert single.channels() == directory.channels()
    assert single.info()["end_ns"] == EPOCH + 49
    assert list(single.iter_messages(ch)) == list(directory.iter_messages(ch))
    messages = list(single.iter_messages(ch, EPOCH + 7, EPOCH + 8))
    assert [m.log_time_ns for m in messages] == [EPOCH + 7, EPOCH + 8]
    assert messages[0].publish_time_ns == EPOCH + 7
    assert json.loads(messages[0].data) == {"i": 7}
    assert messages[0].sequence + 1 == messages[1].sequence
    assert list(single.iter_series(ch, "i", EPOCH + 7, EPOCH + 9, "i >= 8")) == [
        (EPOCH + 8, 8.0), (EPOCH + 9, 9.0)]


def test_mixed_sequence_sorted_gaps_manifest_and_lazy_reads(tmp_path):
    first = make_recording(tmp_path, "first", EPOCH)
    last = make_recording(tmp_path, "last part", EPOCH + 9)
    single = bundle(last)
    manifest = tmp_path / "session.xvseq"
    manifest.write_text(json.dumps({"format":"traxis-sequence/1","segments":[quote(single.name),"first/"]}))
    implicit = xvdata.open(manifest)
    direct = xvdata.open_sequence([single, first])
    ch = implicit.channels()[0]["id"]
    assert implicit.info()["segments"] == 2
    assert implicit.info()["start_ns"] == EPOCH
    assert implicit.info()["end_ns"] == EPOCH + 12
    assert implicit.series(ch) == direct.series(ch)
    assert implicit.series(ch, "i", EPOCH + 2, EPOCH + 10) == (
        [EPOCH + 2, EPOCH + 3, EPOCH + 9, EPOCH + 10], [2,3,0,1])
    assert list(implicit.iter_messages(ch, EPOCH + 4, EPOCH + 8)) == []
    # No retained reader handle or eager data copy. Removing a later segment
    # does not prevent a bounded query of the first one.
    single.unlink()
    assert len(list(implicit.iter_messages(ch, t1=EPOCH + 3))) == 4
    iterator = direct.iter_messages(ch)
    assert next(iterator).log_time_ns == EPOCH
    with pytest.raises(OSError):
        list(iterator)


def test_incompatible_or_overlapping_sequence(tmp_path):
    first = make_recording(tmp_path, "first", EPOCH)
    peer = make_recording(tmp_path, "other", EPOCH + 10, topic="/py/other")
    overlap = make_recording(tmp_path, "overlap", EPOCH + 3)
    for paths in ([peer, first], [first, first], [first, overlap], [], [first] * 257):
        with pytest.raises(ValueError):
            xvdata.open_sequence(paths)


@pytest.mark.parametrize("path", ["../a.xvp", "%2E%2E/a.xvp", "/absolute.xvp",
                                  "http://invalid.test/a.xvp", "some%2Ffile.xvp",
                                  "a%5cb.xvp", "deep//nested.xvp", "bad.xvseq", None])
def test_reject_invalid_manifest_segment(tmp_path, path):
    manifest = tmp_path / "session.xvseq"
    manifest.write_text(json.dumps({"format":"traxis-sequence/1","segments":[path]}))
    with pytest.raises(ValueError):
        xvdata.open(manifest)


def test_reject_bad_ranges_unknown_channels_and_filters(pkg_dir):
    pkg = xvdata.open(pkg_dir)
    ch = pkg.channels()[0]["id"]
    for lo, hi in [(1,0), (-1,2), (1,2**64)]:
        with pytest.raises(ValueError):
            list(pkg.iter_messages(ch, lo, hi))
    with pytest.raises(TypeError):
        pkg.series(ch, t0=float(EPOCH))
    with pytest.raises(ValueError, match="unknown channel"):
        list(pkg.iter_messages(60000, 0, 1))
    with pytest.raises(ValueError, match="filter"):
        pkg.series(ch, "i", filter="i >")
    assert pkg.series(ch, "missing") == ([], [])


def test_reject_truncated_pack_and_invalid_bundle(tmp_path):
    directory = make_recording(tmp_path, "bad", EPOCH)
    pkg = xvdata.open(directory)
    for file in directory.rglob("*"):
        if file.is_file() and file.name != "index.bin":
            file.write_bytes(b"")
    with pytest.raises(OSError):
        list(pkg.iter_messages(pkg.channels()[0]["id"]))
    invalid = tmp_path / "invalid.xvp"
    invalid.write_bytes(b"truncated")
    with pytest.raises(OSError):
        xvdata.open(invalid)


def test_dict_fallback_preserves_exact_ns(pkg_dir, monkeypatch):
    import sys
    monkeypatch.setitem(sys.modules, "pyarrow", None)
    pkg = xvdata.open(pkg_dir)
    ch = pkg.channels()[0]["id"]
    result = xvdata.series(pkg, ch, "i", EPOCH, EPOCH + 1)
    assert list(map(int, result["time_ns"])) == [EPOCH, EPOCH + 1]
    monkeypatch.setitem(sys.modules, "numpy", None)
    assert xvdata.series(pkg, ch, "i", EPOCH, EPOCH + 1) == {
        "time_ns": [EPOCH, EPOCH + 1], "value": [0.0, 1.0]
    }


def test_reject_symlink_outside_manifest_root(tmp_path):
    outside = make_recording(tmp_path, "outside", EPOCH)
    root = tmp_path / "archive"
    root.mkdir()
    try:
        (root / "escape").symlink_to(outside, target_is_directory=True)
    except OSError:
        pytest.skip("symlinks unavailable")
    manifest = root / "session.xvseq"
    manifest.write_text(json.dumps({"format":"traxis-sequence/1","segments":["escape/"]}))
    with pytest.raises(ValueError, match="escapes"):
        xvdata.open(manifest)


def test_media_api_rejects_non_video_and_invalid_queries(tmp_path):
    p = xvdata.open(make_recording(tmp_path, "ordinary", EPOCH))
    for channel in (1, True, -1, 65536):
        with pytest.raises(ValueError):
            list(p.iter_video(channel))
    with pytest.raises(ValueError):
        list(p.iter_video(1, 2, 1))
    with pytest.raises(TypeError):
        list(p.iter_video(1, preroll=1))


def test_indexed_video_directory_and_bundle(tmp_path):
    import os
    import subprocess
    import sys
    root = Path(__file__).resolve().parents[3]
    writer = Path(os.environ.get("TRAXIS_WRITER", root / "target/debug/xvp-agent"))
    if not writer.is_file():
        pytest.skip("build xvp-agent to generate synthetic H.264 and HEVC tracks")
    paths = json.loads(subprocess.check_output([
        sys.executable, "-B", str(root/"tests/ros/generate-camera-smoke.py"), str(tmp_path)
    ]))
    for codec, source in paths.items():
        codec = "avc" if codec == "h264" else codec
        directory = Path(source)
        pkg = xvdata.open(directory)
        channel = next(c["id"] for c in pkg.channels() if c.get("video_codec") == codec)
        packets = list(pkg.iter_video(channel))
        assert len(packets) == 60
        assert sum(p.keyframe for p in packets) == 4
        assert all(p.codec == codec and p.data and not p.preroll for p in packets)
        assert all(p.pts_ns == p.dts_ns == EPOCH-1+i*1_000_000_000//15 for i,p in enumerate(packets))
        single = xvdata.open(bundle(directory))
        assert list(single.iter_video(channel)) == packets
        lo, hi = packets[18].pts_ns, packets[31].pts_ns
        assert list(single.iter_video(channel, lo, hi)) == packets[18:32]
        assert list(single.iter_video(channel, lo, lo, preroll=True)) == [
            p._replace(preroll=i<3) for i,p in enumerate(packets[15:19])]
        assert list(single.iter_video(channel, 0, packets[0].pts_ns-1)) == []
        assert list(single.iter_video(channel, hi+1, hi+2, preroll=True)) == []
        with pytest.raises(ValueError):
            list(single.iter_messages(channel))


def test_sparse_zip64_metadata_and_messages_past_100gb(tmp_path):
    """Exercise 64-bit seeking without storing 100 GB of dummy bytes."""
    import sys
    if not sys.platform.startswith("linux"):
        pytest.skip("sparse file test uses Linux filesystem allocation semantics")
    directory = make_recording(tmp_path, "high-offset", EPOCH)
    path = tmp_path / "sparse.xvp"
    with path.open("x+b") as file:
        file.seek(100_000_000_000)
        with ZipFile(file, "w", allowZip64=True) as archive:
            for child in directory.rglob("*"):
                if child.is_file():
                    archive.write(child, child.relative_to(directory).as_posix())
    assert path.stat().st_size > 100_000_000_000
    assert path.stat().st_blocks * 512 < 16 << 20
    pkg = xvdata.open(path)
    assert list(pkg.iter_messages(1, EPOCH + 1, EPOCH + 2)) == list(
        xvdata.open(directory).iter_messages(1, EPOCH + 1, EPOCH + 2))
    path.unlink()
