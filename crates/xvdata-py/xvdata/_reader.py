"""Block-wise local XVP readers. All time bounds are inclusive log nanoseconds."""
from __future__ import annotations

import json
import os
import re
from itertools import islice
from pathlib import Path
from typing import Iterable, Iterator, NamedTuple, Optional, Tuple, Union
from urllib.parse import unquote

from . import _native

PathLike = Union[str, os.PathLike]
_MAX_SEGMENTS = 256
_MAX_MANIFEST = 128 * 1024
_MAX_TIME = (1 << 64) - 1


class Message(NamedTuple):
    channel_id: int
    log_time_ns: int
    publish_time_ns: int
    sequence: int
    data: bytes


class VideoPacket(NamedTuple):
    channel_id: int
    pts_ns: int
    dts_ns: int
    keyframe: bool
    data: bytes
    codec: str
    codec_config: str
    extradata: bytes
    preroll: bool


def _manifest(path: Path):
    with path.open("rb") as source:
        raw = source.read(_MAX_MANIFEST + 1)
    if len(raw) > _MAX_MANIFEST:
        raise ValueError("XVP sequence manifest exceeds 128 KiB")
    doc = json.loads(raw.decode("utf-8"))
    if not isinstance(doc, dict) or doc.get("format") != "traxis-sequence/1":
        raise ValueError("unsupported XVP sequence format")
    parts = doc.get("segments")
    if not isinstance(parts, list) or not 1 <= len(parts) <= _MAX_SEGMENTS:
        raise ValueError("expected 1–256 sequence segments")
    root = path.parent.resolve()
    result = []
    for part in parts:
        if not isinstance(part, str) or not part or re.search(r"%(?![0-9a-f]{2})|%(?:2f|5c|25|2e)", part, re.I):
            raise ValueError("invalid encoded segment path")
        name = unquote(part, errors="strict")
        if (any(c in name for c in ("?", "#", "\\", ":", "\0")) or
                not name.lower().endswith((".xvp", "/")) or
                any(c in ("", ".", "..") for c in (name[:-1] if name.endswith("/") else name).split("/"))):
            raise ValueError("invalid relative segment path")
        resolved = (root / name).resolve()
        if root not in resolved.parents:
            raise ValueError("segment escapes manifest directory")
        if name.endswith("/") and not resolved.is_dir():
            raise ValueError("expected a segment directory")
        result.append(resolved)
    return result


def _bounds(t0: Optional[int], t1: Optional[int]) -> Tuple[int, int]:
    lo = 0 if t0 is None else t0
    hi = _MAX_TIME if t1 is None else t1
    if not all(isinstance(v, int) and not isinstance(v, bool) for v in (lo, hi)):
        raise TypeError("time bounds must be integer nanoseconds")
    if not 0 <= lo <= hi <= _MAX_TIME:
        raise ValueError("expected 0 <= t0 <= t1 <= 2**64 - 1")
    return lo, hi


class Package:
    """One immutable index or a non-overlapping sequence of compatible indexes."""

    def __init__(self, paths: Iterable[PathLike], source=None):
        if isinstance(paths, (str, bytes, os.PathLike)):
            raise TypeError("expected an iterable of segment paths")
        files = [Path(p).resolve() for p in islice(paths, _MAX_SEGMENTS + 1)]
        if not 1 <= len(files) <= _MAX_SEGMENTS:
            raise ValueError("expected 1–256 sequence segments")
        if len(set(files)) != len(files):
            raise ValueError("duplicate segment")
        self._parts = []
        for path in files:
            segment = _native.Package.open(str(path))
            info = segment.info()
            if self._parts and not self._parts[0][2].compatible(segment):
                raise ValueError(f"incompatible channels or schemas in {path.name}")
            self._parts.append((info["start_ns"], info["end_ns"], segment))
        self._parts.sort(key=lambda part: part[0])
        if any(a[1] >= b[0] for a, b in zip(self._parts, self._parts[1:])):
            raise ValueError("overlapping segment time ranges")
        self._primary = self._parts[0][2]
        self._source = str(source) if source is not None else None

    def info(self):
        return dict(self._primary.info(), dir=self._source, segments=len(self._parts),
                    end_ns=self._parts[-1][1])

    def channels(self):
        return self._primary.channels()

    def _blocks(self, channel: int, lo: int, hi: int):
        # Validate even for a window that falls completely between segments.
        if not isinstance(channel, int) or isinstance(channel, bool) or not 0 <= channel <= 65535:
            raise ValueError(f"invalid channel {channel}")
        primary_range = self._primary.block_range(channel, lo, hi)
        for start, end, segment in self._parts:
            if start > hi:
                break
            if end >= lo:
                bounds = primary_range if segment is self._primary else segment.block_range(channel, lo, hi)
                for block in range(*bounds):
                    yield segment, block

    def iter_messages(self, channel: int, t0=None, t1=None) -> Iterator[Message]:
        """Yield original bytes, both timestamps, and sequence, one block at a time."""
        lo, hi = _bounds(t0, t1)
        for part, block in self._blocks(channel, lo, hi):
            for item in part.messages(channel, block, lo, hi):
                yield Message(channel, *item)

    def iter_video(self, channel: int, t0=None, t1=None, *, preroll=False) -> Iterator[VideoPacket]:
        """Read encoded packets by inclusive PTS. Optionally include the decoding prefix.

        Timestamps are media nanoseconds, independent of message log time.
        Codec configuration belongs to the packet's segment. No transcoding.
        """
        lo, hi = _bounds(t0, t1)
        if not isinstance(channel, int) or isinstance(channel, bool) or not 0 <= channel <= 65535:
            raise ValueError(f"invalid channel {channel}")
        if not isinstance(preroll, bool):
            raise TypeError("preroll must be a boolean")
        for _, _, part in self._parts:
            # Do not prune by log time. PTS can use a different origin.
            bounds = part.video_range(channel, lo, hi)
            codec, config, extra = part.video_config(channel)
            for group in range(*bounds):
                for pts, dts, key, data in part.video_packets(channel, group, lo, hi, preroll):
                    yield VideoPacket(channel, pts, dts, key, data, codec, config, extra, pts < lo)

    def iter_series(self, channel: int, path: str = "__size", t0=None, t1=None,
                    filter=None) -> Iterator[Tuple[int, float]]:
        """Yield exact log_time_ns and a finite JSON numeric value or byte count."""
        lo, hi = _bounds(t0, t1)
        query = _native.SeriesQuery(self._primary, channel, path, filter)
        for part, block in self._blocks(channel, lo, hi):
            yield from query.read(part, block, lo, hi)

    def series(self, channel: int, path: str = "__size", t0=None, t1=None, filter=None):
        times, values = [], []
        for ns, value in self.iter_series(channel, path, t0, t1, filter):
            times.append(ns)
            values.append(value)
        return times, values


def open_sequence(paths: Iterable[PathLike]) -> Package:
    """Open up to 256 local directories or bundles, sorted by recording time."""
    return Package(paths)


def open(path: PathLike) -> Package:
    """Open an XVP directory, a single bundle, or a local .xvseq manifest."""
    source = Path(path)
    if source.suffix.lower() == ".xvseq" and not source.is_dir():
        return Package(_manifest(source), source=source)
    return Package([source], source=source)
