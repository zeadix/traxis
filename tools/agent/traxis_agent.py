#!/usr/bin/env python3
"""Linux recorder supervisor. ROS imports live in sources.py, outside the Rust writer."""
import argparse
import collections
import datetime
import json
import os
from pathlib import Path
import queue
import re
import shutil
import signal
import subprocess
import threading
import time
import uuid

from sources import SOURCES


def quantity(value):
    match = re.fullmatch(r"(\d+)([smh]|[KMG]B)?", str(value))
    if not match:
        raise ValueError("expected 30s, 10m, 1h, 500MB, 4GB or an integer")
    return int(match[1]) * {None: 1, "s": 1, "m": 60, "h": 3600,
                            "KB": 1024, "MB": 1024**2, "GB": 1024**3}[match[2]]


def writer():
    local = Path(__file__).resolve().parent / "xvp-agent"
    return os.environ.get("TRAXIS_WRITER", str(local) if local.exists() else "xvp-agent")


def line(obj):
    return (json.dumps(obj, separators=(",", ":")) + "\n").encode()


class Segment:
    def __init__(self, cfg, label=""):
        self.start = time.monotonic()
        self.size = 0
        self.last = None
        self.ids = {}
        name = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        self.path = cfg.output / (name + "-" + uuid.uuid4().hex[:12] + ".xvp")
        args = [writer(), "--stdin", "--record", str(self.path)]
        if cfg.serve and not label:
            args.extend(["--serve", cfg.serve])
        env = {k:v for k,v in os.environ.items() if k not in ("TRAXIS_AGENT_TOKEN","TRAXIS_READ_TOKEN")}
        env["TRAXIS_PREVIEW_ORIGINS"] = "\n".join(cfg.origin)
        self.proc = subprocess.Popen(args, stdin=subprocess.PIPE, env=env)
        self.metadata = dict(device=cfg.device, source=cfg.source, event=label,
                             clock="bridge" if cfg.source == "foxglove" else "system",
                             missingPublishTime="record time substituted when unavailable",
                             sequence="per adapter session")
        self.flushed = self.start

    def push(self, item):
        _, desc, data, stamp, publish, seq = item
        topic = desc["topic"]
        pipe = self.proc.stdin
        if topic not in self.ids:
            ident = len(self.ids) + 1
            self.ids[topic] = (ident, desc)
            pipe.write(line(dict(desc, op="channel", id=ident)))
        ident, original = self.ids[topic]
        if desc != original:
            raise ValueError(f"schema changed for {topic}")
        pipe.write(line(dict(id=ident, size=len(data), time=str(stamp), seq=seq,
                             publish=str(publish) if publish is not None else None)))
        pipe.write(data)
        self.size += len(data) + 24
        self.last = stamp

    def flush(self):
        self.proc.stdin.write(line({"op": "flush"}))
        self.proc.stdin.flush()
        self.flushed = time.monotonic()

    def close(self):
        try:
            self.proc.stdin.close()
        finally:
            if self.proc.wait() != 0:
                raise RuntimeError("XVP writer failed, inspect journal before recovery")
        temp = self.path / "recording.partial"
        temp.write_bytes(line(self.metadata))
        temp.rename(self.path / "recording.json")


class Recorder:
    def __init__(self, cfg):
        self.cfg = cfg
        cfg.output.mkdir(parents=True, exist_ok=True)
        cfg.reconnects = 0
        cfg.accept = lambda topic: not cfg.topics or topic in cfg.topics
        self.lock = threading.Lock()
        self.done = threading.Event()
        self.items = queue.Queue(maxsize=4096)
        self.ring = collections.deque()
        self.queued = self.ring_bytes = self.total = self.count = self.dropped = 0
        self.topics = {}
        self.error = ""
        self.active = cfg.mode == "record"
        self.selected = []
        self.session = self.event = None
        self.until = 0
        self.last_trigger = float("-inf")
        self.started = time.monotonic()
        self.last_data = 0
        self.checked = 0
        self.split_size = cfg.split_size
        self.split_duration = cfg.split_duration
        self.source = threading.Thread(target=self.listen, daemon=True)

    def listen(self):
        try:
            SOURCES[self.cfg.source](self.cfg, self.emit, self.done)
        except Exception as exc:
            self.error = type(exc).__name__ + ": " + str(exc)
        finally:
            self.done.set()

    def emit(self, desc, data=None, stamp=None, publish=None):
        with self.lock:
            now = time.monotonic()
            info = self.topics.setdefault(desc["topic"], dict(name=desc["topic"], type=desc.get("schemaName"),
                                                              count=0, hz=0, last=now, samples=0))
            if data is None or self.done.is_set():
                return
            info["samples"] += 1
            if now - info["last"] >= 1:
                info.update(hz=round(info["samples"] / (now-info["last"]), 1), last=now, samples=0)
            self.last_data = now
            info["count"] += 1
            self.total += len(data)
            self.count += 1
            if self.queued + len(data) > self.cfg.queue_bytes or self.items.full():
                self.dropped += 1
                self.error = "ingest queue full; stopped to prevent silent loss"
                self.done.set()
                return
            self.queued += len(data)
            try:
                self.items.put_nowait((now, desc, data, stamp, publish, info["count"] % (2**32)))
            except queue.Full:
                self.queued -= len(data)
                self.dropped += 1
                self.error = "ingest queue full"
                self.done.set()

    def status(self):
        with self.lock:
            disk = shutil.disk_usage(self.cfg.output)
            return dict(device=self.cfg.device, source=self.cfg.source, active=self.active, event=bool(self.event),
                        error=self.error, reconnects=self.cfg.reconnects, dropped=self.dropped,
                        bytes=self.total, messages=self.count, queued=self.queued, free=disk.free,
                        capacity=disk.total, rate=round(self.total/max(.01,time.monotonic()-self.started)),
                        age=round(time.monotonic()-self.last_data,1) if self.last_data else None,
                        topics=[dict(t, hz=0 if time.monotonic()-t["last"]>3 else t["hz"]) for t in self.topics.values()])

    def close(self, field):
        segment = getattr(self, field)
        setattr(self, field, None)
        if segment:
            segment.close()

    def trigger(self, label, now):
        while self.ring and now - self.ring[0][0] > self.cfg.pre:
            self.ring_bytes -= len(self.ring.popleft()[2])
        if not self.event and self.ring:
            self.event = Segment(self.cfg, label)
            for item in self.ring:
                self.event.push(item)
        if self.event:
            self.until = now + self.cfg.post
            self.last_trigger = now

    def control(self, cmd):
        action = cmd["action"]
        if action == "start":
            if self.active:
                raise ValueError("already recording")
            selection = cmd.get("topics", [])
            if any(topic not in self.topics for topic in selection):
                raise ValueError("unknown topic")
            self.ring.clear()
            self.ring_bytes = 0
            self.selected = selection
            self.split_size = cmd.get("size", self.cfg.split_size)
            self.split_duration = cmd.get("duration", self.cfg.split_duration)
            self.active = True
        elif action == "stop":
            self.close("session")
            self.close("event")
            self.active = False
            self.selected = []
            self.ring.clear()
            self.ring_bytes = 0
        elif action == "split":
            self.close("session")
        elif action == "trigger":
            if not self.ring:
                raise ValueError("no buffered data")
            self.trigger(cmd.get("label") or "manual", time.monotonic())
            if not self.event:
                raise ValueError("buffer expired")
        else:
            raise ValueError("unknown action")

    def consume(self, item):
        now, desc, data, stamp, _, _ = item
        with self.lock:
            self.queued -= len(data)
        if self.selected and desc["topic"] not in self.selected:
            return
        if now - self.checked >= .5:
            self.checked = now
            if shutil.disk_usage(self.cfg.output).free < self.cfg.min_free:
                raise OSError("disk reserve reached")
        if self.active:
            s = self.session
            if s and (s.size+len(data)+24 > self.split_size or now-s.start >= self.split_duration or stamp < s.last):
                self.close("session")
            if not self.session:
                self.session = Segment(self.cfg)
            self.session.push(item)
        if self.event:
            if now > self.until or stamp < self.event.last:
                self.close("event")
            else:
                self.event.push(item)
        if self.ring and stamp < self.ring[-1][3]:
            self.ring.clear()
            self.ring_bytes = 0
        self.ring.append(item)
        self.ring_bytes += len(data)
        while self.ring and (now - self.ring[0][0] > self.cfg.pre or self.ring_bytes > self.cfg.buffer_bytes or len(self.ring)>100000):
            self.ring_bytes -= len(self.ring.popleft()[2])
        if self.cfg.trigger_topic == desc["topic"] and now-self.last_trigger >= self.cfg.post:
            if not self.cfg.trigger_field or json.loads(data).get(self.cfg.trigger_field) == self.cfg.trigger_value:
                self.trigger(desc["topic"], now)

    def run(self):
        self.source.start()
        try:
            while not self.done.is_set() or not self.items.empty():
                now = time.monotonic()
                if self.cfg.seconds and now >= self.started+self.cfg.seconds:
                    self.done.set()
                if self.event and now>self.until and self.items.empty():
                    self.close("event")
                for segment in (self.session, self.event):
                    if segment and now - segment.flushed > 1:
                        segment.flush()
                try:
                    item = self.items.get(timeout=.1)
                except queue.Empty:
                    continue
                if isinstance(item, dict):
                    try:
                        self.control(item)
                    except ValueError as exc:
                        item["error"] = str(exc)
                    finally:
                        item["reply"].set()
                else:
                    self.consume(item)
        finally:
            self.done.set()
            self.active = False
            try:
                self.close("session")
            finally:
                self.close("event")
                self.source.join(timeout=6)
        if self.error:
            raise RuntimeError(self.error)
        if self.cfg.mode == "record" and not self.count:
            raise RuntimeError("no messages recorded")


def main():
    parser = argparse.ArgumentParser(description="traxis Agent · XVP recorder")
    parser.add_argument("mode", choices=["record", "manage", "recover"])
    parser.add_argument("journal", nargs="?")
    parser.add_argument("-o","--output", required=True, type=Path)
    parser.add_argument("--source", choices=SOURCES, default="ros2")
    parser.add_argument("--topics", type=lambda v:v.split(","))
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--connect", default="")
    parser.add_argument("--device", default=os.uname().nodename)
    parser.add_argument("--qos", choices=["auto","best-effort","reliable"], default="auto")
    parser.add_argument("--depth", type=int, default=50)
    parser.add_argument("--serve", help="Optional XVP/1 loopback port, e.g. 127.0.0.1:9120")
    parser.add_argument("--listen", default="127.0.0.1:9121")
    parser.add_argument("--origin", action="append", default=[])
    parser.add_argument("--seconds", type=int)
    parser.add_argument("--trigger-topic")
    parser.add_argument("--trigger-field", help="Top-level JSON field for a conditional trigger")
    parser.add_argument("--trigger-value", type=json.loads)
    for name, default in (("split-duration","10m"),("split-size","4GB"),("queue-bytes","128MB"),
                          ("buffer-bytes","128MB"),("min-free","512MB"),("pre","30s"),("post","30s")):
        parser.add_argument("--"+name, type=quantity, default=default)
    cfg = parser.parse_args()
    if cfg.mode=="recover":
        if not cfg.journal:
            parser.error("missing journal directory")
        return subprocess.call([writer(),"recover",cfg.journal,"-o",str(cfg.output)])
    if cfg.source in ("rosbridge","foxglove") and not cfg.connect.startswith(("ws://","wss://")):
        parser.error("set --connect ws://... or wss://...")
    if cfg.serve and not re.fullmatch(r"127\.0\.0\.1:[0-9]{1,5}",cfg.serve):
        parser.error("use a loopback address for XVP/1; use a tunnel for remote preview")
    if cfg.all and cfg.topics or min(cfg.depth,cfg.split_size,cfg.split_duration,cfg.post) < 1:
        parser.error("invalid selection, depth, or segment size")
    recorder = Recorder(cfg)
    signal.signal(signal.SIGINT, lambda *_: recorder.done.set())
    signal.signal(signal.SIGTERM, lambda *_: recorder.done.set())
    if cfg.mode == "manage":
        from service import start
        http = start(recorder)
    try:
        recorder.run()
    finally:
        if cfg.mode=="manage":
            http.shutdown()
            http.server_close()
        print(json.dumps({k:v for k,v in recorder.status().items() if k not in ("topics","error")}))
    return 0


if __name__=="__main__":
    raise SystemExit(main())
