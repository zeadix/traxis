#!/usr/bin/env python3
"""Linux recorder supervisor. ROS imports live in sources.py, outside the Rust writer."""
import argparse
import collections
import datetime
import hashlib
import heapq
import json
import os
from pathlib import Path
import queue
import re
import shutil
import select
import signal
import struct
import subprocess
import threading
import time
import uuid

from camera_calibration import calibration, derived, is_calibration
from camera_input import inspect_image, static_key
from camera_policy import estimate, probe_encoders, validate
from camera_stream import CameraStream
from sources import SOURCES, topic_qos, qos_for
from recording_store import (Archiver, Retention, archive_segment, directory_lock, interrupted,
                             publish_metadata, recover_all)

# Only enable a mode once its streaming writer is available.
WRITABLE = ('raw', 'jpeg', 'h264', 'hevc')
# XVP message prefix: channel, sequence, log and publish times, payload length.
MESSAGE_PREFIX_LENGTH = struct.calcsize('<HIQQI')


def static_topic(desc):
    return (desc["topic"].rsplit("/",1)[-1] in ("tf_static","camera_info","robot_description")
            or is_calibration(desc))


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
        compression = getattr(cfg, "compression", "none")
        if compression != "none":
            args.extend(["--compression", compression])
        if cfg.serve and not label:
            args.extend(["--serve", cfg.serve])
        env = {k:v for k,v in os.environ.items() if k not in ("TRAXIS_AGENT_TOKEN","TRAXIS_READ_TOKEN")}
        env["TRAXIS_PREVIEW_ORIGINS"] = "\n".join(cfg.origin)
        self.proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)
        self.pending = collections.Counter()
        self.input_counts = collections.Counter()
        self.input_bytes = collections.Counter()
        self.committed_counts = collections.Counter()
        self.streams = {}
        self.jobs = collections.deque()
        self.backlog = 0
        self.backlog_limit = getattr(cfg,"queue_bytes",128 << 20)
        self.input_formats = {}
        self.calibrations = {}
        self.derived_sources = {}
        self.last_input = None
        self.error = None
        self.waits = 0
        self.pending_bytes = 0
        self.on_commit = None
        self.on_persist = None
        self.persisted = 0
        self.metadata = dict(device=cfg.device, source=cfg.source, event=label, compression=compression,
                             clock="bridge" if cfg.source == "foxglove" else "system",
                             missingPublishTime="record time substituted when unavailable",
                             sequence="per adapter session", snapshots=[], missingPublishCount=0)
        self.flushed = self.start

    def video(self, name, stream, completed):
        if not completed:
            return
        header, payload = completed
        topic = stream.output_topic
        if topic not in self.ids:
            self.ids[topic] = (len(self.ids)+1, None)
        ident, desc = self.ids[topic]
        if desc is not None:
            raise RuntimeError("video track collides with an existing channel")
        pipe = self.proc.stdin
        pipe.write(line(dict(header, id=ident)))
        pipe.write(payload)
        self.size += len(payload)+96
        if not stream.policy.get("keepOriginal"):
            self.pending[name] += len(header["timestamps"])
        self.pending_bytes += len(payload)

    def record(self, item, policy, info, image):
        name = item[1]["topic"]
        self.last_input = item[3]
        size = len(item[2])
        self.input_counts[name] += 1
        self.input_bytes[name] += size
        while self.jobs and (len(self.jobs) >= 512 or self.backlog+size > self.backlog_limit):
            self.waits += 1
            self.drain(one=True)
        if policy:
            stream = self.streams.get(name)
            if stream is None:
                self.input_formats[name] = image
                stream = self.streams[name] = CameraStream(policy,name,info["hz"])
                self.metadata.setdefault("cameras", {})[name] = dict(policy, source=image,
                    output=stream.output_topic, encoderFps=stream.fps)
            task = stream.submit(item)
        else:
            task = None
        self.backlog += size
        self.jobs.append((task, item, info))
        self.drain()

    def drain(self, one=False, wait=False):
        while self.jobs and not self.error:
            task, item, info = self.jobs[0]
            if not wait and not one and task and not task.done():
                break
            self.jobs.popleft()
            self.backlog -= len(item[2])
            try:
                if task is None:
                    self.push(item)
                else:
                    self.camera_result(task.result(),item,info)
            except Exception as exc:
                self.error = "recording failed on " + item[1]["topic"] + ": " + str(exc)
                info["dropped"] += 1
                raise RuntimeError(self.error) from exc
            if one:
                break

    def calibrate(self, stream, item):
        name = item[1]["topic"]
        meta = self.metadata["cameras"][name]
        source = meta["source"]
        width, height = stream.dimensions
        meta.update(width=width, height=height)
        shape = stream.frame_id, source["width"], source["height"]
        matches = [(topic, c) for topic,c in self.calibrations.items()
                   if c and (c.frame_id,c.width,c.height) == shape]
        if len(matches) != 1:
            meta["calibration"] = "missing" if not matches else "ambiguous"
            return
        topic, c = matches[0]
        output = stream.output_topic + "/traxis_camera_info"
        if self.derived_sources.get(name) == (topic,c):
            return
        desc,data = derived(output,c,width,height)
        meta.update(calibration=output, calibrationSource=topic)
        self.push((item[0],desc,data,item[3],None,item[5]), duplicate=True, generated=True)
        self.derived_sources[name] = (topic,c)

    def camera_result(self, result, item, info):
        name = item[1]["topic"]
        stream = self.streams[name]
        policy = stream.policy
        output, delta, encoded, skipped, output_bytes = result
        if delta:
            self.calibrate(stream,item)
        if policy.get("keepOriginal"):
            self.push(item)
        if policy["codec"] != "jpeg":
            self.video(name,stream,output)
        elif output:
            self.push(output, duplicate=bool(policy.get("keepOriginal")))
        if delta:
            info["encoded"] += 1
            info["outputBytes"] += delta
        else:
            info["skipped"] += 1
        self.metadata["cameras"][name].update(encoded=encoded, skipped=skipped,
                                              outputBytes=output_bytes)

    def push(self, item, snapshot=False, duplicate=False, generated=False):
        _, desc, data, stamp, publish, seq = item
        topic = desc["topic"]
        if is_calibration(desc) and not generated:
            if topic in (s.output_topic+"/traxis_camera_info" for s in self.streams.values()):
                raise RuntimeError("source topic conflicts with derived camera calibration")
            self.calibrations[topic] = calibration(desc, data)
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
        if publish is None:
            self.metadata['missingPublishCount'] += 1
        if not snapshot:
            if not duplicate:
                self.pending[topic] += 1
            self.pending_bytes += len(data)
        self.size += len(data) + MESSAGE_PREFIX_LENGTH
        self.last = stamp

    def acknowledge(self):
        if self.on_commit:
            self.on_commit(self.pending, self.pending_bytes)
            self.committed_counts.update(self.pending)
        self.pending.clear()
        self.pending_bytes = 0

    def measure(self):
        if self.on_persist:
            # Sample only once per acknowledged flush and once on seal. Include
            # the journal, block overhead and index, not just input payloads.
            try:
                size = sum(p.stat().st_size for p in self.path.iterdir() if p.is_file())
                size += sum(p.stat().st_size for p in (self.path / "tracks").glob("*.bin"))
            except OSError:
                return  # A failed metric must not end a recording.
            self.on_persist(size-self.persisted)
            self.persisted = size

    def flush(self):
        self.drain()
        self.proc.stdin.write(line({"op": "flush", "ack": True}))
        self.proc.stdin.flush()
        if (not select.select([self.proc.stdout], [], [], 15)[0] or
                self.proc.stdout.readline() != b"committed\n"):
            raise RuntimeError("XVP writer did not confirm durable flush")
        self.acknowledge()
        self.measure()
        self.flushed = time.monotonic()

    def close(self):
        error = None
        try:
            self.drain(wait=True)
        except Exception as exc:
            error = exc
        for task, _, _ in self.jobs:
            if task:
                task.cancel()
        # Issue all shutdowns before waiting. Commit final GOPs in the
        # original deterministic order only after that lane has drained.
        for stream in self.streams.values():
            stream.begin_close()
        for name, stream in self.streams.items():
            try:
                stream.close()
                self.video(name, stream, stream.take_gop())
            except Exception as exc:
                error = exc
        try:
            self.proc.stdin.close()
        finally:
            self.proc.stdout.close()
            if self.proc.wait() != 0:
                raise RuntimeError("XVP writer failed, inspect journal before recovery")
        self.acknowledge()
        if error:
            raise error
        if self.error:
            raise RuntimeError(self.error)
        if self.on_commit:
            self.metadata["topics"] = {
                name: dict(selected=n, inputBytes=self.input_bytes[name],
                           committed=self.committed_counts[name])
                for name, n in self.input_counts.items()
            }
        publish_metadata(self.path, self.metadata)
        self.measure()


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
        self.committed = self.committed_bytes = self.snapshots = self.reordered = 0
        self.waits = 0
        self.camera_policies = {}
        self.pending_rules = dict(getattr(cfg, "camera_rules", {}))
        self.encoders = probe_encoders() if cfg.mode == 'manage' or getattr(cfg, 'camera_rules', {}) else ()
        self.static = {}
        self.ring_context = {}
        self.static_bytes = 0
        self.heap = []
        self.arrival = 0
        self.latest_stamp = None
        self.buffer_span = 0.0
        self.error = ""
        self.space_warning = ""
        self.active = cfg.mode == "record"
        self.paused = False
        self.running_since = time.monotonic() if self.active else None
        self.elapsed = 0.0
        self.retention = Retention(getattr(cfg, "keep_segments", 0))
        self.archiver = (Archiver(cfg.archive, cfg.min_free, self.retention, getattr(cfg, "keep_archives", 0))
                         if getattr(cfg, "archive", None) else None)
        self.recovery_candidates = sum(1 for _ in interrupted(cfg.output))
        self.peak_queued = self.segment_count = 0
        self.selected = []
        cfg.wants = self.wants
        self.task_reserve = 0
        self.reserve_paused = False
        self.session = self.event = None
        self.event_selection = []
        self.event_started = 0.0
        self.until = 0
        self.last_trigger = float("-inf")
        self.started = time.monotonic()
        self.write_samples = collections.deque([(self.started, 0)])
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

    def wants(self, topic):
        if not self.cfg.accept(topic):
            return False
        if not getattr(self.cfg, "dynamic_subscriptions", False):
            return True
        selected = self.selected
        return not self.active or not selected or topic in selected

    @property
    def floor(self):
        return max(self.cfg.min_free, self.task_reserve if self.active else 0)

    def capture_topics(self):
        if not self.active and self.event:
            return self.event_selection
        return self.selected

    def emit(self, desc, data=None, stamp=None, publish=None):
        topic = desc["topic"]
        image = inspect_image(desc, data) if data is not None else None
        with self.lock:
            now = time.monotonic()
            info = self.topics.setdefault(topic, dict(name=topic, type=desc.get("schemaName"),
                count=0, hz=0, last=now, samples=0, sampleBytes=0, rate=0,
                selected=0, committed=0, dropped=0, filtered=0, encoded=0, skipped=0, outputBytes=0))
            if data is None or self.done.is_set():
                return
            if image:
                info["image"] = image
            info["samples"] += 1
            info["sampleBytes"] += len(data)
            elapsed = now - info["last"]
            if elapsed >= 1:
                info.update(hz=round(info["samples"]/elapsed, 1), last=now, samples=0,
                            rate=round(info["sampleBytes"]/elapsed), sampleBytes=0)
            self.last_data = now
            info["count"] += 1
            self.total += len(data)
            self.count += 1
            scope = self.capture_topics()
            if self.paused or (scope and topic not in scope):
                info["filtered"] += 1
                return
            if self.queued + len(data) > self.cfg.queue_bytes or self.items.full():
                info["dropped"] += 1
                self.dropped += 1
                self.error = "ingest queue full; stopped to prevent silent loss"
                self.done.set()
                return
            self.queued += len(data)
            try:
                self.items.put_nowait((now, desc, data, stamp, publish, info["count"] % (2**32)))
                self.peak_queued = max(self.peak_queued, self.queued)
            except queue.Full:
                self.queued -= len(data)
                info["dropped"] += 1
                self.dropped += 1
                self.error = "ingest queue full"
                self.done.set()

    def persisted(self, delta):
        with self.lock:
            now = time.monotonic()
            samples = self.write_samples
            samples.append((now, samples[-1][1] + delta))
            while len(samples) > 2 and samples[1][0] < now - 15:
                samples.popleft()

    def write_rate(self, now):
        if self.paused or not (self.active or self.event):
            return None
        if self.active and (not self.committed or any(
                not self.topics[name]["committed"] for name in self.camera_policies)):
            # A long first GOP may have produced only a journal header so far.
            return None
        (start, base), (stop, size) = self.write_samples[0], self.write_samples[-1]
        if stop-start < 2 or size <= base or now-stop > 2:
            return None
        return max(1, round((size-base)/(stop-start)))

    def sampled_topics(self, now):
        return {k: (dict(v, hz=0, rate=0) if now-v["last"] > 3 else dict(v))
                for k,v in self.topics.items()}

    def service_policy(self):
        # Portable contract, never publish filesystem paths or accept service
        # overrides from HTTP. Send just the revision back on start (64 KiB cap).
        cfg = self.cfg
        rules = getattr(cfg, "topic_qos", {})
        policy = dict(dynamic=bool(getattr(cfg, "dynamic_subscriptions", False)),
                      resumeFree=getattr(cfg, "resume_free", 0), minFree=cfg.min_free,
                      archive=bool(self.archiver), keepSegments=self.retention.keep,
                      keepArchives=self.archiver.keep if self.archiver else 0,
                      compression=getattr(cfg, "compression", "none"),
                      qos=getattr(cfg, "qos", "auto"), depth=getattr(cfg, "depth", 50),
                      topicQos={name:qos_for(cfg, name) for name in rules if cfg.accept(name)})
        policy["id"] = hashlib.sha256(json.dumps(policy, sort_keys=True).encode()).hexdigest()
        return policy

    def capacity(self, rate, spare, reserve):
        if not self.archiver:
            return dict(storageRate=rate, remainingSeconds=spare//rate if rate else None)
        opened = sum(s.persisted for s in (self.session, self.event) if s)
        return self.archiver.capacity(self.cfg.output, spare, reserve, rate, opened)

    def status(self):
        disk = shutil.disk_usage(self.cfg.output)
        now = time.monotonic()
        policy = self.service_policy()
        with self.lock:
            sampled = self.sampled_topics(now)
            topics = list(sampled.values())
            scope = self.capture_topics()
            selected_rate = sum(t["rate"] for t in topics if not scope or t["name"] in scope)
            spare = max(0, disk.free-self.floor)
            predicted = estimate(self.camera_policies if self.active else {}, scope, sampled, spare)
            if self.active and self.event:
                # The event stores another copy, always at the source quality.
                extra = estimate({}, self.event_selection, sampled, spare)["rate"]
                rate = predicted["rate"]
                predicted["rate"] = rate+extra if rate and extra else None
            measured = self.write_rate(now)
            output = measured or predicted["rate"]
            current = self.session
            since = self.running_since
            elapsed = self.elapsed + (max(0, now-since) if since is not None else 0)
            result = dict(device=self.cfg.device, source=self.cfg.source, active=self.active, event=bool(self.event),
                        **(self.archiver.status() if self.archiver else {}),
                        paused=self.paused, recordingSeconds=round(elapsed, 3),
                        queuedPeak=self.peak_queued, queueLimit=self.cfg.queue_bytes, segments=self.segment_count,
                        keepSegments=self.retention.keep, removedSegments=self.retention.removed,
                        protectedSegments=self.retention.protected, interruptedAtStartup=self.recovery_candidates,
                        encoders=self.encoders, cameraCodecs=WRITABLE, cameraPolicies=self.camera_policies,
                        selectedTopics=scope,eventTopics=self.event_selection,estimatedRate=predicted["rate"],
                        writeRate=measured, minFree=self.floor, supportsTasks=True,
                        reservePaused=self.reserve_paused,
                        dynamicSubscriptions=bool(getattr(self.cfg, "dynamic_subscriptions", False)),
                        error=self.error or self.space_warning, reconnects=self.cfg.reconnects, dropped=self.dropped,
                        bytes=self.total, messages=self.count, queued=self.queued, free=disk.free,
                        capacity=disk.total, rate=round(self.total/max(.01,now-self.started)),
                        age=round(now-self.last_data,1) if self.last_data else None, topics=topics,
                        selectedRate=selected_rate, committed=self.committed, committedBytes=self.committed_bytes,
                        snapshots=self.snapshots, reordered=self.reordered,
                        encoderQueued=current.backlog if current else 0,
                        encoderWaits=self.waits+(current.waits if current else 0),
                        supportsCameraRetune=True, servicePolicy=policy,
                        preSeconds=self.cfg.pre, bufferLimit=self.cfg.buffer_bytes,
                        bufferSeconds=round(max(0, self.buffer_span-max(0,now-self.last_data)), 3))
        # Destination may be a slow mounted volume. Keep it outside the ingest lock.
        result.update(self.capacity(output, spare, result["minFree"]))
        return result

    def credit(self, counts, size):
        with self.lock:
            for name, count in counts.items():
                self.topics[name]["committed"] += count
                self.committed += count
            self.committed_bytes += size

    def new_segment(self, first, label="", event_topics=None):
        scope = self.selected if event_topics is None else event_topics
        segment = Segment(self.cfg, label)
        segment.on_persist = self.persisted
        if not label:
            segment.on_commit = self.credit
        try:
            context = self.ring_context if label else self.static
            first_key = static_key(first[1],first[2])
            for key, item in context.items():
                topic = item[1]["topic"]
                # Never pull future calibration into an event's earlier window.
                if (item[3] > first[3] or key == first_key or
                        (scope and topic not in scope)):
                    continue
                _, desc, data, stamp, publish, seq = item
                segment.metadata["snapshots"].append(dict(topic=topic, sequence=seq,
                    originalTime=str(stamp), segmentTime=str(first[3])))
                segment.push((first[0], desc, data, first[3], publish if publish is not None else stamp, seq),
                             snapshot=True)
                if not label:
                    self.snapshots += 1
        except Exception:
            segment.close()
            raise
        return segment

    def close(self, field, reason="recordingEnded"):
        segment = getattr(self, field)
        setattr(self, field, None)
        if segment:
            if field == "event":
                self.event_selection = []
                segment.metadata.update(eventEndReason=reason, lastLogTimeNs=str(segment.last))
            if field == "session":
                segment.metadata.setdefault("endReason", reason)
            if self.cfg.source == "ros2":
                sources = set(segment.input_counts)
                if field == "event":
                    sources.update(segment.ids)
                sources.update(s["topic"] for s in segment.metadata["snapshots"])
                segment.metadata["qos"] = {name: qos_for(self.cfg, name) for name in sorted(sources)}
            segment.close()
            if field == "session":
                self.waits += segment.waits
                self.segment_count += 1
            if self.archiver:
                self.archiver.submit(segment.path, field == "session", self.floor)
            elif field == "session":
                self.retention.sealed_segment(segment.path)

    def pop_ring(self):
        item = self.ring.popleft()
        self.ring_bytes -= len(item[2])
        if static_topic(item[1]):
            key = static_key(item[1],item[2])
            self.ring_context.pop(key,None)
            self.ring_context[key] = item

    def reset_ring(self):
        self.ring.clear()
        self.ring_bytes = 0
        self.buffer_span = 0
        self.ring_context = self.static.copy()

    def check_space(self, required=0, reserve=0):
        available = shutil.disk_usage(self.cfg.output).free - max(self.floor, reserve)
        if available > required:
            return True
        self.space_warning = "disk reserve reached" if available <= 0 else "insufficient space for event pre-buffer"
        if self.cfg.mode == "record":
            raise OSError(self.space_warning)
        return False

    def monitor_space(self):
        now = time.monotonic()
        if (self.paused and not self.reserve_paused) or not (self.active or self.event) or now-self.checked < .5:
            return
        self.checked = now
        margin = getattr(self.cfg, "resume_free", 0)
        if self.reserve_paused:
            if shutil.disk_usage(self.cfg.output).free > self.floor + margin:
                try:
                    self.control(dict(action="resume"))
                except ValueError:
                    # A concurrent write may have consumed the measured headroom.
                    pass
            return
        if self.check_space():
            return
        # Only resume an interrupted continuous task when the operator has
        # explicitly enabled the extra headroom threshold. Never restart events.
        self.reserve_paused = self.paused = bool(margin and self.active)
        if self.session:
            self.session.metadata["endReason"] = "diskReserve"
        self.close("session")
        self.close("event", "diskReserve")
        self.freeze_elapsed()
        if not self.paused:
            self.active = False
            self.selected = []
        self.latest_stamp = None
        self.reset_ring()

    def trigger(self, label, now, requested=None):
        # [] means all subscribed topics for an idle trigger. During a
        # recording, or when extending an event, never widen the active scope.
        scope = list(dict.fromkeys(requested or (self.event_selection if self.event else self.selected)))
        if any(name not in self.topics or (self.selected and name not in self.selected) for name in scope):
            raise ValueError("event topic unavailable or outside the recording selection")
        if self.event and set(scope) != set(self.event_selection):
            raise ValueError("event selection cannot change before the event ends")
        while self.ring and now - self.ring[0][0] > self.cfg.pre:
            self.pop_ring()
        if not self.event:
            buffered = [row for row in self.ring if not scope or row[1]["topic"] in scope]
            if not buffered:
                return "no buffered data for selected event topics"
            if not self.check_space(sum(len(item[2]) + MESSAGE_PREFIX_LENGTH for item in buffered)):
                return self.space_warning
            self.space_warning = ""
            if not self.active:
                with self.lock:
                    self.write_samples = collections.deque([(time.monotonic(), 0)])
            first = buffered[0]
            segment = self.new_segment(first, label, scope)
            self.event_selection = scope
            self.event = segment
            self.event_started = now
            segment.metadata.update(eventMode="original", eventTopics=scope,
                requestedPreSeconds=self.cfg.pre, capturedPreSeconds=round(max(0,now-first[0]),3),
                postSeconds=self.cfg.post, capturedPostSeconds=0, triggerCount=0,
                preMessages=len(buffered), postMessages=0, firstLogTimeNs=str(first[3]),
                bufferLimitBytes=self.cfg.buffer_bytes)
            for item in buffered:
                segment.push(item)
        self.event.metadata["triggerCount"] += 1
        self.until = now + self.cfg.post
        self.last_trigger = now

    def freeze_elapsed(self):
        with self.lock:
            if self.running_since is not None:
                self.elapsed += max(0, time.monotonic()-self.running_since)
                self.running_since = None

    def control(self, cmd):
        action = cmd["action"]
        if self.paused and action in ("split", "trigger", "retune"):
            raise ValueError("resume the recording first")
        if action in ("start", "estimate", "retune") and "policyId" in cmd:
            if cmd["policyId"] != self.service_policy()["id"]:
                raise ValueError("device service policy changed")
        if action in ('start', 'estimate'):
            if action == 'start' and (self.active or self.event):
                raise ValueError("already recording")
            selection = cmd.get("topics", [])
            if any(topic not in self.topics or not self.cfg.accept(topic) for topic in selection):
                raise ValueError("unknown topic")
            with self.lock:
                topics = self.sampled_topics(time.monotonic())
            policies = validate(cmd.get("cameras", {}), selection, topics, self.encoders)
            reserve = cmd.get("reserve", 0)
            if type(reserve) is not int or not 0 <= reserve <= 2**50:
                raise ValueError("invalid disk reserve")
            if action == "estimate":
                spare = max(0, shutil.disk_usage(self.cfg.output).free-max(self.cfg.min_free, reserve))
                cmd["estimate"] = estimate(policies, selection, topics, spare)
                cmd["estimate"].update(self.capacity(cmd["estimate"]["rate"], spare, max(self.cfg.min_free, reserve)))
                return
            if any(p["codec"] not in WRITABLE for p in policies.values()):
                raise ValueError("this agent cannot stream the requested camera codec")
            if not self.check_space(reserve=reserve):
                raise ValueError(self.space_warning)
            self.space_warning = ""
            self.task_reserve = reserve
            self.camera_policies = policies
            self.reset_ring()
            with self.lock:
                self.selected = selection
                self.write_samples = collections.deque([(time.monotonic(), 0)])
                self.committed = self.committed_bytes = self.snapshots = self.reordered = self.waits = 0
                for info in self.topics.values():
                    info.update(committed=0, selected=0, dropped=0, encoded=0, skipped=0, outputBytes=0)
                self.split_size = cmd.get("size", self.cfg.split_size)
                self.split_duration = cmd.get("duration", self.cfg.split_duration)
                self.elapsed = 0.0
                self.segment_count = 0
                self.running_since = time.monotonic()
                self.active = True
        elif action == "retune":
            if not self.active or self.event:
                raise ValueError("topic changes require active recording without a pending event")
            if "topics" not in cmd or any(name not in self.topics or not self.cfg.accept(name)
                                           for name in cmd["topics"]):
                raise ValueError("unknown topic")
            selection = list(dict.fromkeys(cmd["topics"]))
            policies = self.camera_policies
            if "cameras" in cmd:
                with self.lock:
                    topics = self.sampled_topics(time.monotonic())
                policies = validate(cmd["cameras"], selection, topics, self.encoders)
                if any(p["codec"] not in WRITABLE for p in policies.values()):
                    raise ValueError("this agent cannot stream the requested camera codec")
            changed = policies != self.camera_policies
            if not changed and set(selection) == set(self.selected):
                return
            # Commands and samples share the queue. The reorder heap has
            # drained. Switch scope before closing codecs from the old segment.
            with self.lock:
                self.selected = selection
                self.camera_policies = policies
            self.close("session", "cameraPoliciesChanged" if changed else "topicsChanged")
            self.reset_ring()
            self.latest_stamp = None
            self.write_samples = collections.deque([(time.monotonic(), 0)])
        elif action == "pause":
            if not self.active or self.paused or self.event:
                raise ValueError("pause requires continuous recording without a pending event")
            # The command queue is drained through this boundary before sealing.
            self.paused = True
            self.freeze_elapsed()
            self.close("session", "pause")
            self.reset_ring()
            self.latest_stamp = None
        elif action == "resume":
            if not self.active or not self.paused:
                raise ValueError("no paused recording")
            if not self.check_space():
                raise ValueError(self.space_warning)
            self.space_warning = ""
            with self.lock:
                self.running_since = time.monotonic()
                self.write_samples = collections.deque([(self.running_since, 0)])
                self.paused = self.reserve_paused = False
        elif action == "stop":
            self.freeze_elapsed()
            self.close("session", "manualStop")
            self.close("event", "manualStop")
            self.active = self.paused = self.reserve_paused = False
            self.selected = []
            self.reset_ring()
        elif action == "split":
            self.close("session", "manualSplit")
        elif action == "trigger":
            if not self.ring:
                raise ValueError("no buffered data")
            failure = self.trigger(cmd.get("label") or "manual", time.monotonic(), cmd.get("topics"))
            if failure:
                raise ValueError(failure)
        else:
            raise ValueError("unknown action")

    def ingest(self, item):
        """Keep original timestamps. Sort small interleavings; isolate clock resets."""
        stamp = item[3]
        limit = self.cfg.reorder_ms * 1_000_000
        if self.latest_stamp is not None and stamp < self.latest_stamp:
            if stamp < self.latest_stamp - limit:
                self.drain()
                self.latest_stamp = None
            else:
                self.reordered += 1
        self.latest_stamp = max(self.latest_stamp or stamp, stamp)
        self.arrival += 1
        heapq.heappush(self.heap, (stamp, self.arrival, item))
        self.drain(item[0])

    def drain(self, now=None):
        while self.heap:
            stamp, _, item = self.heap[0]
            if (now is not None and len(self.heap) < 4096 and
                    self.latest_stamp-stamp < self.cfg.reorder_ms*1_000_000 and
                    now-item[0] < self.cfg.reorder_ms/1000):
                break
            heapq.heappop(self.heap)
            self.consume(item)

    def consume(self, item):
        now, desc, data, stamp, _, _ = item
        self.monitor_space()
        topic = desc["topic"]
        with self.lock:
            self.queued -= len(data)
            info = self.topics[topic]
            scope = self.capture_topics()
            if self.paused or (scope and topic not in scope):
                info["filtered"] += 1
                return
            if self.active:
                info["selected"] += 1
        if self.active and topic in self.pending_rules:
            # CLI subscriptions discover their wire format on the first sample.
            rule = self.pending_rules.pop(topic)
            found = inspect_image(desc, data)
            policies = validate({topic: rule}, [], {topic: {"image": found or {}}}, self.encoders)
            if any(p["codec"] not in WRITABLE for p in policies.values()):
                raise ValueError("this agent cannot stream the requested camera codec")
            self.camera_policies = dict(self.camera_policies, **policies)
        if self.active:
            s = self.session
            policy = self.camera_policies.get(topic)
            incoming = 0 if policy and not policy.get("keepOriginal") else len(data) + MESSAGE_PREFIX_LENGTH
            image = inspect_image(desc,data) if policy else None
            if s:
                s.drain()
                if s.last_input is not None and stamp < s.last_input:
                    self.close("session", "clockReset")
                elif topic in s.input_formats and s.input_formats[topic] != image:
                    self.close("session", "formatChanged")
                elif s.size+incoming >= self.split_size:
                    self.close("session", "splitSize")
                elif now-s.start >= self.split_duration:
                    self.close("session", "splitDuration")
            if not self.session:
                self.session = self.new_segment(item)
            self.session.record(item, policy, info, image)
        if self.event:
            if now > self.until or stamp < self.event.last:
                self.close("event", "postWindow" if now > self.until else "clockReset")
            elif not self.event_selection or topic in self.event_selection:
                self.event.push(item)
                self.event.metadata["postMessages"] += 1
                self.event.metadata["capturedPostSeconds"] = round(max(0,now-self.event_started),3)
        if static_topic(desc):
            key = static_key(desc,data)
            previous = self.static.pop(key,None)
            self.static_bytes += len(data) - (len(previous[2]) if previous else 0)
            if self.static_bytes > 32 << 20:
                raise RuntimeError("static recording context exceeds 32 MiB")
            self.static[key] = item
        if self.ring and stamp < self.ring[-1][3]:
            self.reset_ring()
        self.ring.append(item)
        self.ring_bytes += len(data)
        while self.ring and (now - self.ring[0][0] > self.cfg.pre or self.ring_bytes > self.cfg.buffer_bytes or len(self.ring)>100000):
            self.pop_ring()
        self.buffer_span = max(0,now-self.ring[0][0]) if self.ring else 0
        if self.cfg.trigger_topic == desc["topic"] and now-self.last_trigger >= self.cfg.post:
            if not self.cfg.trigger_field or json.loads(data).get(self.cfg.trigger_field) == self.cfg.trigger_value:
                self.trigger(desc["topic"], now)

    def run(self):
        self.monitor_space()
        self.source.start()
        try:
            while not self.done.is_set() or not self.items.empty():
                now = time.monotonic()
                self.monitor_space()
                if self.cfg.seconds and now >= self.started+self.cfg.seconds:
                    self.done.set()
                if self.event and now>self.until and self.items.empty() and not self.heap:
                    self.close("event", "postWindow")
                for segment in (self.session, self.event):
                    if segment and now - segment.flushed > 1:
                        segment.flush()
                try:
                    item = self.items.get(timeout=.02)
                except queue.Empty:
                    self.drain(time.monotonic())
                    continue
                if isinstance(item, dict):
                    self.drain()
                    try:
                        self.control(item)
                    except ValueError as exc:
                        item["error"] = str(exc)
                    finally:
                        item["reply"].set()
                else:
                    self.ingest(item)
            self.drain()
        except Exception as exc:
            self.error = str(exc)
            raise
        finally:
            self.done.set()
            self.freeze_elapsed()
            try:
                self.close("session", "error" if self.error else "recordingEnded")
            finally:
                try:
                    self.close("event")
                finally:
                    self.active = self.paused = self.reserve_paused = False
                    self.source.join(timeout=6)
                    if self.archiver:
                        self.archiver.finish()
        if self.archiver and self.archiver.failed:
            raise RuntimeError("unarchived segments, original directories preserved: " + self.archiver.error)
        if self.error:
            raise RuntimeError(self.error)
        if self.pending_rules:
            raise RuntimeError("missing camera topics: " + ", ".join(self.pending_rules))
        if self.cfg.mode == "record" and not self.count:
            raise RuntimeError("no messages recorded")


def main():
    parser = argparse.ArgumentParser(description="traxis Agent · XVP recorder")
    parser.add_argument("mode", choices=["record", "manage", "recover", "recover-all", "archive"])
    parser.add_argument("journal", nargs="?")
    parser.add_argument("-o","--output", required=True, type=Path)
    parser.add_argument("--source", choices=SOURCES, default="ros2")
    parser.add_argument("--archive", type=Path, metavar="DIR",
                        help="also save sealed segments as individual .xvp files in a separate directory")
    parser.add_argument("--keep-archives", type=int, default=0,
                        help="keep N new continuous archives created by this process, 0 keeps all")
    parser.add_argument("--keep-segments", type=int, default=0,
                        help="delete older continuous segments sealed by this process, 0 keeps all (default)")
    parser.add_argument("--topics", type=lambda v:v.split(","))
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--connect", default="")
    parser.add_argument("--compression", choices=["none", "zstd"], default="none",
                        help="lossless message block compression (default: none), independent of video")
    parser.add_argument("--camera-policy", type=Path, help="record mode: JSON object keyed by camera topic")
    parser.add_argument("--device", default=os.uname().nodename)
    parser.add_argument("--qos", choices=["auto","best-effort","reliable"], default="auto")
    parser.add_argument("--depth", type=int, default=50)
    parser.add_argument("--topic-qos", type=Path, help="ROS 2 QoS overrides, JSON keyed by topic")
    parser.add_argument("--dynamic-subscriptions", action="store_true",
                        help="release unselected subscriptions during managed recording")
    parser.add_argument("--resume-free", type=quantity, default=0,
                        help="manage only: resume on disk recovery above this extra margin, 0 disables")
    parser.add_argument("--serve", help="Optional XVP/1 loopback port, e.g. 127.0.0.1:9120")
    parser.add_argument("--listen", default="127.0.0.1:9121")
    parser.add_argument("--origin", action="append", default=[])
    parser.add_argument("--seconds", type=int)
    parser.add_argument("--reorder-ms", type=int, default=20, choices=range(0, 1001), metavar="0..1000")
    parser.add_argument("--trigger-topic")
    parser.add_argument("--trigger-field", help="Top-level JSON field for a conditional trigger")
    parser.add_argument("--trigger-value", type=json.loads)
    for name, default in (("split-duration","10m"),("split-size","4GB"),("queue-bytes","128MB"),
                          ("buffer-bytes","128MB"),("min-free","512MB"),("pre","30s"),("post","30s")):
        parser.add_argument("--"+name, type=quantity, default=default)
    cfg = parser.parse_args()
    if cfg.keep_archives < 0 or (cfg.keep_archives and not cfg.archive):
        parser.error("--keep-archives requires --archive and a nonnegative count")
    if cfg.archive and (cfg.mode not in ("record", "manage") or cfg.archive.is_symlink()
                        or cfg.archive.resolve() == cfg.output.resolve()):
        parser.error("--archive requires a distinct directory for record or manage")
    if cfg.mode == "archive":
        if not cfg.journal:
            parser.error("missing sealed segment directory")
        try:
            print(archive_segment(Path(cfg.journal), cfg.output, cfg.min_free))
        except (OSError, ValueError) as exc:
            parser.error(str(exc))
        return 0
    if cfg.mode in ("recover", "recover-all"):
        if not cfg.journal:
            parser.error("missing journal directory")
        if cfg.mode == "recover-all":
            try:
                return recover_all(Path(cfg.journal), cfg.output, writer())
            except (OSError, RuntimeError, ValueError) as exc:
                parser.error(str(exc))
        return subprocess.call([writer(),"recover",cfg.journal,"-o",str(cfg.output)])
    if cfg.source in ("rosbridge","foxglove") and not cfg.connect.startswith(("ws://","wss://")):
        parser.error("set --connect ws://... or wss://...")
    if cfg.serve and not re.fullmatch(r"127\.0\.0\.1:[0-9]{1,5}",cfg.serve):
        parser.error("use a loopback address for XVP/1; use a tunnel for remote preview")
    if (cfg.all and cfg.topics or cfg.keep_segments < 0
            or min(cfg.depth,cfg.split_size,cfg.split_duration,cfg.post,cfg.queue_bytes) < 1):
        parser.error("invalid selection, depth, retention, queue or segment size")
    if cfg.mode != "manage" and (cfg.resume_free or cfg.dynamic_subscriptions):
        parser.error("--resume-free and --dynamic-subscriptions require manage")
    if cfg.topic_qos:
        if cfg.source != "ros2":
            parser.error("--topic-qos requires --source ros2")
        try:
            cfg.topic_qos = topic_qos(json.loads(cfg.topic_qos.read_bytes()))
        except (ValueError, OSError) as exc:
            parser.error(str(exc))
    else:
        cfg.topic_qos = {}
    cfg.camera_rules = {}
    if cfg.camera_policy:
        if cfg.mode != "record":
            parser.error("--camera-policy requires record mode")
        try:
            cfg.camera_rules = json.loads(cfg.camera_policy.read_bytes())
            if not isinstance(cfg.camera_rules, dict) or len(cfg.camera_rules) > 64:
                parser.error("expected at most 64 camera policies keyed by topic")
            if cfg.topics and set(cfg.camera_rules)-set(cfg.topics):
                parser.error("camera policy refers to an unselected topic")
        except (ValueError, OSError) as exc:
            parser.error(str(exc))
    cfg.output.mkdir(parents=True, exist_ok=True)
    if cfg.archive:
        cfg.archive.mkdir(parents=True, exist_ok=True)
    with directory_lock(cfg.output.resolve()):
        return supervise(cfg)


def supervise(cfg):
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
