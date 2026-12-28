"""Synthetic recorder probes. Run after cargo build -p xvp-agent."""
import io
import json
import zipfile
import os
from pathlib import Path
from types import SimpleNamespace
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/"tools/agent"))
os.environ.setdefault("TRAXIS_WRITER", str(ROOT/"target/debug/xvp-agent"))

from camera_input import inspect_image
from sources import descriptor
from traxis_agent import Recorder
from recording_store import directory_lock, interrupted, Retention


def ros_image(width=32, height=24, fmt="rgb8", cdr=False):
    def u(n):
        return struct.pack("<I", n)
    term = b"\0" if cdr else b""
    header = (b"\0\1\0\0" if cdr else u(7)) + u(1)+u(5)+u(3+len(term))+b"cam"+term
    data = bytes(width * height * 3)
    name = fmt.encode()+term
    prefix = header + u(height)+u(width)+u(len(name))+name+b"\0"
    if cdr:
        prefix += b"\0"*(-len(prefix)%4)
    return prefix+u(width*3)+u(len(data))+data


def camera(cdr=False):
    return descriptor("/cam", "sensor_msgs/msg/Image", "cdr" if cdr else "ros1")


class EncoderDeadlineTests(unittest.TestCase):
    def exchange(self, script):
        from camera_stream import Encoder
        from camera_input import Frame
        frame = Frame(2, 2, "rgb8", 6, memoryview(bytes(12)), b"", 0)
        encoder = Encoder.__new__(Encoder)
        encoder.fmt = "rgb24"
        encoder.source = 2, 2, "rgb8"
        with subprocess.Popen([sys.executable, "-c", "import os,time;os.read(0,12);" + script],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, bufsize=0) as child:
            encoder.proc = child
            os.set_blocking(child.stdin.fileno(), False)
            try:
                return encoder.packet(frame, timeout=.4)
            finally:
                child.kill()

    def test_unterminated_header_never_blocks_rotation(self):
        start = time.monotonic()
        with self.assertRaisesRegex(RuntimeError, "output timeout"):
            self.exchange("os.write(2,b'#incomplete');time.sleep(4)")
        self.assertLess(time.monotonic()-start, 3)

    def test_partial_payload_cannot_extend_frame_deadline(self):
        with self.assertRaisesRegex(RuntimeError, "frame timeout"):
            self.exchange(r"os.write(2,b'0,0,0,1,20,0\n');exec('for i in range(20): os.write(1,bytes(1));time.sleep(.08)')")

    def test_split_metadata_and_binary_payload(self):
        result = self.exchange(r"os.write(2,b'#crc\n0,');time.sleep(.01);os.write(2,b'0,0,1,3,0\n');os.write(1,b'abc')")
        self.assertEqual(result, (b"abc", True))


class RecorderTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.cfg = SimpleNamespace(source="synthetic", output=self.root, mode="manage",
            topics=[], split_size=1 << 25, split_duration=60, serve=None, origin=[],
            device="test", min_free=0, trigger_topic=None, queue_bytes=1 << 24, pre=30,
            post=30, buffer_bytes=1 << 24, reorder_ms=20)
        self.rec = Recorder(self.cfg)
        self.addCleanup(self.rec.control, dict(action="stop"))
        self.odom = descriptor("/odom", "Odom", "json")
        self.static = descriptor("/tf_static", "TF", "json")
        for desc in (self.odom, self.static, camera()):
            self.rec.emit(desc)

    def push(self, desc, stamp, data=b"{}"):
        self.rec.emit(desc, data, stamp)
        self.rec.ingest(self.rec.items.get_nowait())

    def test_segment_drains_camera_contexts_in_parallel_and_waits_for_all(self):
        from camera_stream import CameraStream
        from traxis_agent import Segment
        from threading import Barrier
        rendezvous = Barrier(4,timeout=3)
        finished = []
        def close(n):
            rendezvous.wait()
            finished.append(n)
        segment = Segment(self.cfg)
        segment.push((0,self.odom,b"{}",1,1,1))
        for n in range(4):
            stream = CameraStream({},f"/cam/{n}",15)
            stream.encoder = SimpleNamespace(close=lambda n=n:close(n))
            segment.streams[str(n)] = stream
        segment.close()
        self.assertEqual(sorted(finished),list(range(4)))
        self.assertTrue(all(s.closing.done() for s in segment.streams.values()))

    def test_static_and_commits(self):
        self.push(self.static, 100)
        self.rec.drain()
        self.rec.control(dict(action="start"))
        self.push(self.odom, 1000)
        self.rec.drain()
        self.assertEqual(self.rec.status()["committed"], 0)
        self.rec.session.flush()
        self.assertEqual(self.rec.status()["committed"], 1)
        self.rec.control(dict(action="split"))
        self.push(self.odom, 2000)
        self.rec.drain()
        self.rec.control(dict(action="stop"))
        rows = list(self.root.glob("*/recording.json"))
        self.assertEqual(len(rows), 2)
        for row in rows:
            self.assertEqual(json.loads(row.read_text())["snapshots"][0]["originalTime"], "100")
            self.assertEqual(int(json.loads(row.with_name("manifest.json").read_text())["message_count"]), 2)
        self.assertEqual(self.rec.status()["snapshots"], 2)
        self.assertEqual(self.rec.status()["committed"], 2)

    def test_distinct_static_publishers(self):
        for i, child in enumerate(("left","right","left")):
            self.push(self.static,100+i,json.dumps(dict(transforms=[dict(child_frame_id=child)])).encode())
        self.rec.drain()
        self.rec.control(dict(action="start"))
        self.push(self.odom, 200)
        self.rec.drain()
        self.rec.control(dict(action="stop"))
        row = json.loads(next(self.root.glob("*/recording.json")).read_bytes())
        self.assertEqual([v["originalTime"] for v in row["snapshots"]], ["101","102"])

    def test_filter_precedes_queue(self):
        self.cfg.queue_bytes = 512
        self.rec.control(dict(action="start", topics=["/odom"]))
        self.rec.emit(camera(), ros_image(), 999)
        self.assertFalse(self.rec.done.is_set())
        self.assertEqual(self.rec.status()["queued"], 0)
        self.assertEqual(self.rec.topics["/cam"]["filtered"], 1)
        self.rec.emit(self.odom, bytes(513), 1000)
        self.assertTrue(self.rec.done.is_set())
        self.assertEqual(self.rec.topics["/odom"]["dropped"], 1)

    def test_pause_seals_does_not_buffer_and_resume_preserves_selection(self):
        self.rec.control(dict(action="start",topics=["/odom"]))
        self.push(self.odom,100)
        self.rec.drain()
        self.rec.control(dict(action="pause"))
        paused = self.rec.status()
        self.assertTrue(paused["paused"] and paused["active"])
        self.assertEqual(paused["segments"],1)
        self.assertIsNone(paused["writeRate"])
        self.rec.emit(self.odom,b"ignored",150)
        self.assertTrue(self.rec.items.empty())
        self.assertFalse(self.rec.ring)
        for action in ("split","trigger","pause","start"):
            with self.assertRaises(ValueError):
                self.rec.control(dict(action=action))
        self.cfg.min_free = 1 << 60
        with self.assertRaisesRegex(ValueError,"disk reserve"):
            self.rec.control(dict(action="resume"))
        self.assertEqual(self.rec.status()["recordingSeconds"],paused["recordingSeconds"])
        self.cfg.min_free = 0
        self.rec.control(dict(action="resume"))
        self.rec.emit(self.static,b"{}",160)
        self.assertTrue(self.rec.items.empty())
        self.push(self.odom,200)
        self.rec.drain()
        self.rec.control(dict(action="stop"))
        self.assertEqual(self.rec.status()["committed"],2)
        self.assertGreaterEqual(self.rec.status()["queuedPeak"],2)
        metadata = [json.loads(path.read_bytes()) for path in self.root.glob("*/recording.json")]
        self.assertEqual({v["endReason"] for v in metadata},{"pause","manualStop"})
        for row in metadata:
            self.assertEqual(row["topics"],{"/odom":dict(inputBytes=2,selected=1,committed=1)})

    def test_pause_does_not_interrupt_event_and_stop_clears_pause(self):
        self.rec.control(dict(action="start"))
        self.push(self.odom,100)
        self.rec.drain()
        self.rec.control(dict(action="trigger"))
        with self.assertRaisesRegex(ValueError, "pending event"):
            self.rec.control(dict(action="pause"))
        self.assertTrue(self.rec.event)
        self.rec.control(dict(action="stop"))
        self.rec.control(dict(action="start"))
        self.rec.control(dict(action="pause"))
        self.rec.control(dict(action="stop"))
        self.assertFalse(self.rec.status()["paused"])
        with self.assertRaises(ValueError):
            self.rec.control(dict(action="resume"))

    def seal(self, stamp):
        self.push(self.odom,stamp)
        self.rec.drain()
        path = self.rec.session.path
        self.rec.control(dict(action="split"))
        return path

    def test_archive_worker_matches_ranges_and_keeps_originals(self):
        from recording_store import FILES, Archiver, archive_segment
        from service import Handler
        from virtual_bundle import Bundle
        dest = self.root/"archive"
        self.rec.archiver = Archiver(dest, 0, self.rec.retention)
        self.addCleanup(self.rec.archiver.finish)
        self.rec.control(dict(action="start"))
        path = self.seal(1)
        self.rec.control(dict(action="trigger"))
        self.rec.control(dict(action="stop"))
        self.rec.archiver.finish()
        self.assertEqual(self.rec.status()["archived"],2)
        self.assertEqual(self.rec.status()["archivePending"],0)
        archive = dest/path.name
        self.assertTrue(path.is_dir())
        with zipfile.ZipFile(archive) as z:
            self.assertIsNone(z.testzip())
            self.assertEqual(set(z.namelist()),set(FILES))
            self.assertEqual(json.loads(z.read("manifest.json"))["shell"],"bundle")
            self.assertEqual(z.read("recording.json"),(path/"recording.json").read_bytes())
        body = archive.read_bytes()
        with self.assertRaises(FileExistsError):
            archive_segment(path,dest)
        self.assertEqual(body,archive.read_bytes())
        view = Bundle(path, FILES)
        def fetch(**headers):
            conn = Handler.__new__(Handler)
            conn.command, conn.headers, conn.wfile = "GET", headers, io.BytesIO()
            values = {}
            conn.send_response = lambda code: values.update(code=code)
            conn.send_header = lambda k,v: values.update({k:v})
            conn.end_headers = lambda: None
            conn.stream(view)
            return values, conn.wfile.getvalue()
        h, part = fetch(Range="bytes=20-", **{"If-Range":view.etag})
        self.assertEqual((h["code"], h["ETag"], part), (206,view.etag,body[20:]))
        h, full = fetch(Range="bytes=20-", **{"If-Range":'"old"'})
        self.assertEqual((h["code"],full),(200,body))
        self.assertEqual(fetch(Range="bytes=20-", **{"If-Match":'"old"'})[0]["code"],412)
        h, _ = fetch(Range=f"bytes={len(body)}-")
        self.assertEqual((h["code"],h["Content-Range"]),(416,f"bytes */{len(body)}"))

    def test_archive_retention_is_independent_and_does_not_delete_modified_or_event(self):
        from recording_store import Archiver
        dest = self.root/"copies"
        dest.mkdir()
        original = dest/"existing.xvp"
        original.write_text("existing")
        worker = self.rec.archiver = Archiver(dest, 0, self.rec.retention, keep=1)
        self.addCleanup(worker.finish)
        self.rec.control(dict(action="start"))
        first = self.seal(1)
        self.rec.control(dict(action="trigger"))
        self.rec.control(dict(action="stop"))
        worker.finish()
        event, = set(dest.iterdir())-{original,dest/first.name}
        (dest/first.name).write_text("changed")
        self.rec.control(dict(action="start"))
        second = self.seal(2)
        third = self.seal(3)
        worker.finish()
        self.assertEqual((worker.removed,worker.protected),(1,1))
        self.assertFalse((dest/second.name).exists())
        self.assertTrue(second.is_dir() and first.is_dir() and (dest/third.name).is_file())
        self.assertEqual((dest/first.name).read_text(),"changed")
        self.assertTrue(event.is_file() and original.is_file())

    def test_archive_capacity_shared_volume_separate_and_unavailable(self):
        from recording_store import Archiver
        dest = self.root/"copies"
        dest.mkdir()
        worker = self.rec.archiver = Archiver(dest, 10, self.rec.retention)
        worker.pending_bytes = 100
        with patch("recording_store.shutil.disk_usage",return_value=SimpleNamespace(free=1020)):
            same = worker.capacity(self.root,1000,20,10,200)
            self.assertTrue(same["archiveShared"])
            self.assertEqual((same["storageRate"],same["remainingSeconds"]),(20,35))
            other = SimpleNamespace(stat=lambda:SimpleNamespace(st_dev=-1))
            self.assertEqual(worker.capacity(other,990,20,10,200)["remainingSeconds"],70)
            self.assertEqual(worker.capacity(other,500,20,10,200)["remainingSeconds"],50)
            self.assertEqual(worker.capacity(other,500,20,10,2000)["remainingSeconds"],0)
            self.assertIsNone(worker.capacity(other,990,20,None,200)["remainingSeconds"])
        dest.rmdir()
        dest.write_text("blocked")
        self.assertIsNone(worker.capacity(self.root,1000,20,10,0)["remainingSeconds"])

    def test_service_policy_guards_tasks_without_exporting_device_paths(self):
        from recording_store import Archiver
        self.cfg.qos = "auto"
        self.cfg.depth = 8
        self.cfg.topic_qos = {"/tf_static":{"depth":4}}
        self.cfg.resume_free = 200
        self.cfg.dynamic_subscriptions = True
        self.rec.archiver = Archiver(self.root/"private",0,self.rec.retention,keep=3)
        policy = self.rec.status()["servicePolicy"]
        self.assertNotIn("private",json.dumps(policy))
        self.assertEqual(policy["topicQos"]["/tf_static"]["durability"],"transient-local")
        self.assertEqual(policy["keepArchives"],3)
        self.assertTrue(policy["dynamic"])
        self.rec.control(dict(action="estimate",policyId=policy["id"]))
        self.cfg.resume_free += 1
        with self.assertRaisesRegex(ValueError,"policy"):
            self.rec.control(dict(action="start",policyId=policy["id"]))
        self.assertFalse(self.rec.active)

    def test_camera_retune_checks_before_sealing_and_flushes_old_frames(self):
        if not {"mjpeg","libx264"}.issubset(self.rec.encoders):
            self.skipTest("FFmpeg mjpeg and libx264 required")
        self.push(camera(), 1, ros_image())
        self.rec.drain()
        self.rec.control(dict(action="start", topics=["/cam"], cameras={"/cam":{"codec":"jpeg","width":16}}))
        self.push(camera(), 2, ros_image())
        self.rec.drain()
        first = self.rec.session.path
        def change(**options):
            self.rec.control(dict(action="retune", topics=["/cam"], cameras={"/cam":options}))
        with self.assertRaisesRegex(ValueError,"bitrate"):
            change(codec="h264",bitrate=-1)
        change(codec="jpeg",width=16)
        self.assertEqual(self.rec.session.path,first)
        change(codec="h264",encoder="libx264",width=24,bitrate=250)
        self.assertFalse(self.rec.ring)
        self.push(camera(), 300000000, ros_image())
        self.rec.drain()
        second = self.rec.session.path
        self.rec.control(dict(action="retune",topics=["/cam"],cameras={}))
        self.assertEqual(self.rec.camera_policies,{})
        for path,codec,width in ((first,"jpeg",16),(second,"h264",24)):
            meta = json.loads((path/"recording.json").read_bytes())
            self.assertEqual(meta["endReason"],"cameraPoliciesChanged")
            camera_meta = meta["cameras"]["/cam"]
            self.assertEqual((camera_meta["codec"],camera_meta["width"]),(codec,width))
            if codec == "h264":
                self.assertEqual(camera_meta["bitrate"],250)
        self.assertEqual(self.rec.status()["committed"],2)

    def test_archive_failure_does_not_allow_retirement_and_can_retry(self):
        from recording_store import Archiver, archive_segment
        dest = self.root/"archive"
        self.rec.retention = Retention(1)
        self.rec.archiver = Archiver(dest, 1 << 60, self.rec.retention)
        self.addCleanup(self.rec.archiver.finish)
        self.rec.control(dict(action="start"))
        paths = [self.seal(i) for i in (1,2)]
        self.rec.archiver.finish()
        self.assertFalse(list(dest.iterdir()))
        self.assertEqual(self.rec.status()["archiveFailed"],2)
        self.assertIn("reserve",self.rec.status()["archiveError"])
        self.assertTrue(all(p.is_dir() for p in paths))
        subprocess.run([sys.executable,str(ROOT/"tools/agent/traxis_agent.py"),"archive",
                        str(paths[0]),"-o",str(dest),"--min-free","0"],check=True)
        self.assertTrue((dest/paths[0].name).is_file())
        with self.assertRaises(ValueError):
            archive_segment(self.root/"unknown.xvp",dest)

    def test_retention_is_opt_in_and_ignores_existing_and_event_packages(self):
        self.rec.control(dict(action="start"))
        prior = self.seal(1)
        self.rec.retention = Retention(1)
        first = self.seal(2)
        self.rec.control(dict(action="trigger"))
        event = self.rec.event.path
        second = self.seal(3)
        self.rec.control(dict(action="stop"))
        self.assertFalse(first.exists())
        for path in (prior,event,second):
            self.assertTrue((path/"recording.json").is_file())
        self.assertEqual(self.rec.status()["removedSegments"],1)

    def test_retention_preserves_busy_modified_and_unrecognized_segments(self):
        self.rec.retention = Retention(1)
        self.rec.control(dict(action="start"))
        busy = self.seal(1)
        with self.rec.retention.reading(busy):
            changed = self.seal(2)
        (changed/"recording.json").write_bytes(b"{}")
        extra = self.seal(3)
        (extra/"user-note").write_text("preserve")
        linked = self.seal(4)
        (linked/"index.bin").unlink()
        (linked/"index.bin").symlink_to(busy/"index.bin")
        self.seal(5)
        self.assertEqual((extra/"user-note").read_text(),"preserve")
        self.assertTrue((busy/"index.bin").is_file())
        self.assertTrue((changed/"recording.json").exists())
        self.assertTrue((linked/"index.bin").is_symlink())
        self.assertEqual(self.rec.status()["protectedSegments"],4)
        self.assertEqual(self.rec.status()["removedSegments"],0)

    def test_recover_all_copies_only_interrupted_sealed_blocks(self):
        self.rec.control(dict(action="start"))
        good = self.seal(1)
        self.push(self.odom,2)
        self.rec.drain()
        segment = self.rec.session
        segment.flush()
        segment.proc.kill()
        segment.proc.wait()
        segment.proc.stdin.close()
        segment.proc.stdout.close()
        self.rec.session = None
        journal = segment.path/"live.xvidxs"
        original = journal.read_bytes()
        alias = self.root/"20251230T121314Z-abcdef123456.xvp"
        alias.symlink_to(segment.path, target_is_directory=True)
        self.assertEqual(list(interrupted(self.root)), [segment.path])
        self.assertEqual(Recorder(self.cfg).status()["interruptedAtStartup"],1)
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp)/"recovered"
            args = [sys.executable,str(ROOT/"tools/agent/traxis_agent.py"),"recover-all",
                    str(self.root),"-o",str(target)]
            with directory_lock(self.root):
                result = subprocess.run(args,capture_output=True)
                self.assertNotEqual(result.returncode,0)
                self.assertFalse(target.exists())
            report = json.loads(subprocess.check_output(args))
            self.assertTrue(report["recovered"])
            self.assertEqual(report["messages"],"1")
            recovered = target/segment.path.name
            self.assertTrue(json.loads((recovered/"recording.json").read_bytes())["recovered"])
            self.assertFalse((target/good.name).exists())
            self.assertFalse((target/alias.name).exists())
            self.assertNotEqual(subprocess.run(args,capture_output=True).returncode,0)
            self.assertEqual(journal.read_bytes(),original)
            self.assertFalse((segment.path/"manifest.json").exists())
            journal.write_bytes(b"invalid")
            args[-1]=str(Path(tmp)/"damaged")
            result=subprocess.run(args,capture_output=True)
            self.assertNotEqual(result.returncode,0)
            self.assertFalse(json.loads(result.stdout)["recovered"])
            self.assertFalse(list(Path(args[-1]).iterdir()))

    def test_clock_reordering(self):
        self.rec.control(dict(action="start"))
        for t in (1000, 999, 1002, 999, 1003):
            self.push(self.odom, t)
        self.rec.drain()
        self.assertEqual([r[3] for r in self.rec.ring], [999,999,1000,1002,1003])
        self.assertEqual(self.rec.status()["reordered"], 2)
        self.rec.control(dict(action="stop"))
        self.assertEqual(self.rec.status()["committed"], 5)
        self.assertEqual(len(list(self.root.iterdir())), 1)

    def test_clock_reset(self):
        self.rec.control(dict(action="start"))
        for t in (1_000_000_000, 20):
            self.push(self.odom, t)
        self.rec.drain()
        self.rec.control(dict(action="stop"))
        self.assertEqual(self.rec.status()["committed"], 2)
        self.assertEqual(len(list(self.root.iterdir())), 2)

    def test_estimate_is_side_effect_free(self):
        self.rec.encoders = ("libx264", "mjpeg")
        self.push(camera(), 200, ros_image())
        self.rec.drain()
        policy = dict(codec="h264", bitrate=2000, width=20, height=12, fps=15)
        cmd = dict(action="estimate", topics=["/cam"], cameras={"/cam":policy})
        self.rec.control(cmd)
        self.assertFalse(self.rec.active)
        self.assertEqual(cmd["estimate"]["rate"], 250000)
        self.assertEqual(cmd["estimate"]["cameras"]["/cam"], dict(
            codec="h264", width=16, height=12, fps=15, encoder="libx264", rate=250000))
        self.rec.control(dict(action="estimate", cameras={"/cam":{"codec":"jpeg"}}))
        self.assertFalse(self.rec.camera_policies)

    def test_estimate_requires_measured_originals(self):
        self.rec.encoders = ("libx264",)
        self.push(camera(), 200, ros_image())
        self.rec.drain()
        policy = dict(codec="h264", bitrate=2000, keepOriginal=True)
        cmd = dict(action="estimate", topics=["/cam"], cameras={"/cam":policy})
        self.rec.control(cmd)
        self.assertIsNone(cmd["estimate"]["rate"])
        self.assertIsNone(cmd["estimate"]["remainingSeconds"])
        self.rec.topics["/cam"].update(rate=500_000)
        self.rec.control(cmd)
        self.assertEqual(cmd["estimate"]["rate"], 750_000)
        self.rec.topics["/cam"]["last"] -= 4
        self.rec.control(cmd)
        self.assertIsNone(cmd["estimate"]["rate"])

    def test_write_rate_includes_journal_and_event(self):
        self.cfg.min_free = 1 << 20
        self.rec.control(dict(action="start", topics=["/odom"]))
        self.push(self.odom, 100)
        self.rec.drain()
        self.rec.control(dict(action="trigger"))
        self.assertIsNone(self.rec.status()["writeRate"])
        self.rec.write_samples[0] = (time.monotonic()-3, 0)
        self.rec.session.flush()
        self.rec.event.flush()
        size = sum(p.stat().st_size for p in self.root.rglob("*") if p.is_file())
        span = self.rec.write_samples[-1][0]-self.rec.write_samples[0][0]
        state = self.rec.status()
        self.assertEqual(state["writeRate"], round(size/span))
        self.assertEqual(state["minFree"], self.cfg.min_free)
        self.assertEqual(state["remainingSeconds"], (state["free"]-state["minFree"])//state["writeRate"])
        self.rec.control(dict(action="stop"))
        self.assertIsNone(self.rec.status()["writeRate"])
        self.rec.control(dict(action="start"))
        self.assertIsNone(self.rec.status()["writeRate"])

    def test_ros2_overrides_are_validated_and_logged(self):
        from sources import topic_qos, qos_for
        self.cfg.source, self.cfg.qos, self.cfg.depth = "ros2", "auto", 50
        self.cfg.topic_qos = topic_qos({"/odom":{"depth":4, "reliability":"reliable"},
                                        "/cam":{"durability":"transient-local"}})
        self.assertEqual(qos_for(self.cfg, "/odom"),dict(depth=4,reliability="reliable",durability="volatile"))
        self.assertEqual(qos_for(self.cfg, "/tf_static")["durability"],"transient-local")
        self.assertEqual(qos_for(self.cfg, "/cam")["reliability"],"best-effort")
        for bad in [{"depth":0}, {"depth":True}, {"history":3}, {"durability":"invalid"}, None]:
            with self.assertRaises(ValueError):
                topic_qos({"/odom":bad})
        self.rec.control(dict(action="start"))
        path = self.seal(10)
        self.assertEqual(json.loads((path/"recording.json").read_bytes())["qos"]["/odom"]["depth"],4)

    def test_topic_change_splits_and_respects_agent_allowlist(self):
        from sources import drop_unselected
        self.cfg.dynamic_subscriptions = True
        self.cfg.topics = ["/odom","/tf_static"]
        self.rec.control(dict(action="start",topics=["/odom"]))
        self.push(self.odom,10)
        self.rec.drain()
        first = self.rec.session.path
        self.assertFalse(self.cfg.wants("/tf_static"))
        with self.assertRaises(ValueError):
            self.rec.control(dict(action="retune",topics=["/cam"]))
        self.rec.control(dict(action="retune",topics=["/tf_static"]))
        released = []
        drop_unselected(self.cfg,{"/tf_static":1,"/odom":2},released.append)
        self.assertEqual(released,[2])
        self.assertEqual(self.rec.status()["selectedTopics"],["/tf_static"])
        self.assertEqual(json.loads((first/"recording.json").read_bytes())["endReason"],"topicsChanged")
        self.assertFalse(self.rec.ring)
        self.push(self.static,30)
        self.rec.drain()
        self.rec.control(dict(action="trigger"))
        with self.assertRaisesRegex(ValueError,"event"):
            self.rec.control(dict(action="retune",topics=[]))
        self.rec.control(dict(action="stop"))
        self.assertTrue(self.cfg.wants("/odom"))
        self.assertFalse(self.cfg.wants("/cam"))
        self.assertEqual(self.rec.status()["committed"],2)

    def test_task_floor_and_opt_in_recovery_do_not_override_manual_control(self):
        self.cfg.min_free, self.cfg.resume_free = 50, 100
        with self.assertRaisesRegex(ValueError,"reserve"):
            self.rec.control(dict(action="start",reserve=-1))
        self.rec.control(dict(action="start",reserve=10))
        self.assertEqual(self.rec.status()["minFree"],50)
        self.rec.control(dict(action="stop"))
        self.rec.control(dict(action="start",topics=["/odom"],reserve=100))
        self.assertEqual(self.rec.status()["minFree"],100)
        self.push(self.odom,1)
        self.rec.drain()
        def check(free):
            self.rec.checked=0
            with patch("traxis_agent.shutil.disk_usage",return_value=SimpleNamespace(free=free)):
                self.rec.monitor_space()
        check(90)
        self.assertTrue(self.rec.status()["reservePaused"] and self.rec.active)
        self.assertEqual(self.rec.status()["selectedTopics"],["/odom"])
        check(199)
        self.assertTrue(self.rec.paused)
        check(201)
        self.assertFalse(self.rec.paused)
        self.push(self.odom,2)
        self.rec.drain()
        self.rec.control(dict(action="pause"))
        check(300)
        self.assertTrue(self.rec.paused and not self.rec.reserve_paused)
        self.rec.control(dict(action="resume"))
        check(99)
        self.rec.control(dict(action="stop"))
        check(300)
        self.assertFalse(self.rec.active or self.rec.paused or self.rec.reserve_paused)
        self.assertEqual(self.rec.status()["committed"],2)

    def test_manager_survives_disk_reserve_and_can_restart(self):
        self.cfg.min_free = 1 << 60
        self.push(self.odom, 100)
        self.rec.drain()  # Idle discovery and buffering never need disk space.
        for action in ("start", "trigger"):
            with self.assertRaisesRegex(ValueError, "disk reserve"):
                self.rec.control(dict(action=action))
        self.cfg.trigger_topic, self.cfg.trigger_field = "/odom", None
        self.push(self.odom, 101)
        self.rec.drain()
        self.assertFalse(self.rec.active or self.rec.event or self.rec.done.is_set())
        self.assertFalse(list(self.root.iterdir()))
        self.cfg.trigger_topic, self.cfg.min_free = None, 0
        self.rec.control(dict(action="start", topics=["/odom"]))
        self.push(self.odom, 102)
        self.rec.drain()
        self.rec.control(dict(action="trigger"))
        self.cfg.min_free = 1 << 60
        self.rec.checked = 0
        self.push(self.odom, 103)
        self.rec.drain()
        self.assertFalse(self.rec.active or self.rec.event or self.rec.done.is_set())
        self.assertIn("disk reserve", self.rec.status()["error"])
        self.assertEqual(self.rec.status()["committed"], 1)
        rows = [json.loads(p.read_text()) for p in self.root.glob("*/recording.json")]
        self.assertEqual(len(rows), 2)
        self.assertTrue(all(r.get("endReason",r.get("eventEndReason")) == "diskReserve" for r in rows))
        self.cfg.min_free = 0
        self.rec.control(dict(action="start"))
        self.assertFalse(self.rec.status()["error"])
        self.push(self.odom, 104)
        self.rec.drain()
        self.rec.control(dict(action="stop"))
        self.assertEqual(self.rec.status()["committed"], 1)

    def test_event_refuses_to_consume_reserve_for_prebuffer(self):
        self.push(camera(), 1, ros_image())
        self.rec.drain()
        self.cfg.min_free = 500
        with patch("traxis_agent.shutil.disk_usage", return_value=SimpleNamespace(free=600)):
            with self.assertRaisesRegex(ValueError,"pre-buffer"):
                self.rec.control(dict(action="trigger"))
            with self.assertRaisesRegex(ValueError,"no buffered data"):
                self.rec.control(dict(action="trigger",topics=["/odom"]))
        self.assertFalse(self.rec.event or self.rec.done.is_set())
        self.assertFalse(list(self.root.iterdir()))

    def test_service_record_mode_and_stop(self):
        env = dict(os.environ, STATE_DIRECTORY=str(self.root), TRAXIS_MODE="record",
                   TRAXIS_SOURCE="synthetic", TRAXIS_TOPICS="/demo",
                   TRAXIS_COMPRESSION="zstd", TRAXIS_MIN_FREE="1MB", TRAXIS_KEEP_SEGMENTS="1")
        wrapper = str(ROOT/"tools/agent/traxis-service")
        with subprocess.Popen([wrapper], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
            try:
                deadline = time.monotonic() + 8
                while proc.poll() is None and time.monotonic() < deadline:
                    if any(p.stat().st_size > 0 for p in self.root.glob("*/live.xvidxs")):
                        break
                    time.sleep(.05)
                proc.terminate()
                stdout, stderr = proc.communicate(timeout=10)
            finally:
                if proc.poll() is None:
                    proc.kill()
        self.assertEqual(proc.returncode,0,stderr)
        report = json.loads(stdout)
        self.assertEqual(report["keepSegments"],1)
        self.assertEqual(report["segments"],1)
        self.assertEqual(report["messages"],report["committed"])
        self.assertGreater(report["messages"],0)
        data = json.loads(next(self.root.glob("*/recording.json")).read_bytes())
        self.assertEqual(data["compression"],"zstd")
        self.assertEqual(data["topics"]["/demo"]["committed"],report["committed"])
        for key, bad in (("TRAXIS_SOURCE","unavailable"),("TRAXIS_MODE","recover"),
                         ("TRAXIS_KEEP_SEGMENTS","-1"),("TRAXIS_KEEP_ARCHIVES","-1"),
                         ("TRAXIS_KEEP_ARCHIVES","2"),("TRAXIS_DEPTH","0")):
            result = subprocess.run([wrapper], env={**env,key:bad}, capture_output=True,timeout=5)
            self.assertNotEqual(result.returncode,0)

    def test_record_cli_fails_before_source_on_low_disk(self):
        self.cfg.mode = "record"
        self.cfg.min_free = 1 << 60
        rec = Recorder(self.cfg)
        with self.assertRaisesRegex(OSError, "disk reserve"):
            rec.run()
        self.assertIsNone(rec.source.ident)
        self.assertFalse(list(self.root.iterdir()))

    def test_jpeg_keeps_headers_and_optional_raw(self):
        if "mjpeg" not in self.rec.encoders:
            self.skipTest("FFmpeg mjpeg unavailable")
        from camera_stream import CameraStream
        from camera_input import image_frame
        for cdr in (True,False):
            s = CameraStream(dict(codec="jpeg",encoder="mjpeg",width=16), "/cam", 30)
            try:
                result = s.push((0,camera(cdr),ros_image(cdr=cdr),1000000022,1000000010,7))
                parsed = image_frame(result[1], result[2])
                self.assertEqual((parsed.width,parsed.height,parsed.format), (16,12,"jpeg"))
                self.assertEqual((parsed.header_ns,parsed.frame_id), (1000000005,b"cam"))
                self.assertEqual(result[3:], (1000000022,1000000010,7))
            finally:
                s.close()
        self.push(camera(), 1, ros_image())
        self.rec.drain()
        self.rec.control(dict(action="start", cameras={"/cam":{
            "codec":"jpeg", "quality":70, "fps":10, "keepOriginal":True}}))
        for i in range(10):
            self.push(camera(), i*50_000_000+10, ros_image())
        self.rec.drain()
        self.rec.control(dict(action="stop"))
        info = self.rec.topics["/cam"]
        self.assertEqual((info["encoded"],info["skipped"],info["committed"]), (5,5,10))
        manifest = json.loads(next(self.root.glob("*/manifest.json")).read_bytes())
        self.assertEqual(int(manifest["message_count"]), 15)
        self.assertEqual([c["topic"] for c in manifest["channels"]], ["/cam","/cam/traxis"])

    def test_lossless_compression_and_corrupt_recovery(self):
        self.cfg.compression = "zstd"
        self.rec.control(dict(action="start"))
        payload = b'{"data":"' + b'a'*15000 + b'"}'
        for i in range(6):
            self.push(self.odom, 500+i, payload)
        self.rec.drain()
        self.assertEqual(self.rec.session.size, 6 * (len(payload) + 26))
        self.rec.control(dict(action="stop"))
        self.assertEqual(self.rec.status()["committed"], 6)
        source = next(self.root.glob("*.xvp"))
        self.assertEqual(json.loads((source/"recording.json").read_bytes())["compression"], "zstd")
        pack = next((source/"tracks").glob("*.bin"))
        body = bytearray(pack.read_bytes())
        self.assertEqual(body[8 + 17], 1)
        raw, stored = struct.unpack_from("<QQ", body, 8 + 40)
        self.assertLess(stored, raw)
        restored = self.root/"recovered"
        cmd = [os.environ["TRAXIS_WRITER"], "recover", source, "-o"]
        subprocess.run(cmd + [restored], check=True)
        self.assertEqual((source/"index.bin").read_bytes(), (restored/"index.bin").read_bytes())
        self.assertEqual(body, (restored/"tracks"/pack.name).read_bytes())
        # Corrupt only the temporary synthetic fixture.
        table_length = struct.unpack_from("<Q", body, 8 + 64)[0]
        body[8 + 96 + table_length] ^= 1
        pack.write_bytes(body)
        bad = self.root/"damaged"
        self.assertNotEqual(subprocess.run(cmd + [bad], capture_output=True).returncode, 0)
        self.assertFalse((bad/"manifest.json").exists())

    def test_standard_prefix_boundary_and_incompressible_fallback(self):
        writer = os.environ["TRAXIS_WRITER"]
        data = bytes(range(32))
        desc = dict(op="channel", id=42, topic="/raw", encoding="binary")
        message = dict(op="message", id=42, time="130977511571709363",
                       publish="280912736437612111", seq=102334, size=len(data))
        wire = ((json.dumps(desc) + "\n").encode() +
                ((json.dumps(message) + "\n").encode() + data) * 2)
        for mode in ("none", "zstd"):
            out = self.root/mode
            cmd = [writer, "--stdin", "--record", out, "--max-block-bytes", str(26 + len(data))]
            if mode == "zstd":
                cmd.extend(["--compression", mode])
            subprocess.run(cmd, input=wire, check=True)
            self.assertEqual(int(json.loads((out/"manifest.json").read_bytes())["block_count"]), 2)
            self.assertEqual(next((out/"tracks").glob("*.bin")).read_bytes()[8 + 17], 0)
        self.assertEqual((self.root/"none"/"index.bin").read_bytes(),
                         (self.root/"zstd"/"index.bin").read_bytes())
        cmd = [writer, "--stdin", "--record", self.root/"invalid", "--compression", "unknown"]
        self.assertNotEqual(subprocess.run(cmd, input=wire, capture_output=True).returncode, 0)
        self.assertFalse((self.root/"invalid").exists())

    def test_compressed_state_with_native_video_recovery(self):
        self.cfg.compression = "zstd"
        self.test_native_video_interleaved_recovery()

    def test_native_video_interleaved_recovery(self):
        codecs = [("h264","libx264"),("hevc","libx265")]
        cases = [(c,e) for c,e in codecs if e in self.rec.encoders]
        if not cases:
            self.skipTest("FFmpeg video unavailable")
        channels = {}
        rules = {}
        for codec, encoder in cases:
            desc = dict(camera(),topic="/"+codec)
            channels[codec] = desc
            self.push(desc, 1, ros_image(64,48))
            rules[desc["topic"]] = dict(codec=codec,encoder=encoder,fps=15,gop=.5)
        self.rec.drain()
        self.rec.control(dict(action="start", cameras=rules))
        period = 1_000_000_000
        for i in range(36):
            t = 1_700_000_000_000_000_000+i*period//15
            for desc in channels.values():
                self.push(desc,t,ros_image(64,48))
            self.push(self.odom,t)
        self.rec.drain()
        self.rec.control(dict(action="stop"))
        count = 36*(1+len(cases))
        self.assertEqual(self.rec.status()["committed"],count)
        source = next(self.root.glob("*.xvp"))
        restored = self.root/"recovered"
        subprocess.run([os.environ["TRAXIS_WRITER"],"recover",source,"-o",restored],check=True)
        for path in [source,restored]:
            m = json.loads((path/"manifest.json").read_bytes())
            self.assertEqual(int(m["message_count"]),count)
            self.assertEqual(int(m["track_count"]),len(cases)+1)
            cli = Path(os.environ.get("TRAXIS_CLI",ROOT/"target/debug/xvdata"))
            if cli.is_file():
                subprocess.run([cli,"validate",path],check=True)
        self.assertEqual((source/"index.bin").read_bytes(),(restored/"index.bin").read_bytes())

    def test_resize_rolls_a_new_segment_and_bounds_queue(self):
        if "libx264" not in self.rec.encoders:
            self.skipTest("libx264 unavailable")
        self.push(camera(), 1, ros_image())
        self.rec.drain()
        self.cfg.queue_bytes = 20_000
        self.rec.control(dict(action="start", cameras={"/cam":{
            "codec":"h264", "encoder":"libx264", "fps":15, "gop":1}}))
        for i, size in enumerate([(64,48)]*5+[(48,32)]*4+[(64,48)]*2):
            self.push(camera(),1_000_000_000+i*80_000_000,ros_image(*size))
            self.rec.drain()
            self.assertLessEqual(self.rec.status()["encoderQueued"],self.cfg.queue_bytes)
        self.rec.control(dict(action="stop"))
        self.assertEqual(self.rec.status()["committed"],11)
        manifests = [json.loads(p.read_bytes()) for p in self.root.glob("*/manifest.json")]
        self.assertEqual(sorted(int(m["message_count"]) for m in manifests), [2,4,5])

    def test_transcode_rejects_bad_stride(self):
        if "mjpeg" not in self.rec.encoders:
            self.skipTest("mjpeg unavailable")
        data = ros_image()
        self.push(camera(), 1, data)
        self.rec.drain()
        self.rec.control(dict(action="start", cameras={"/cam":{"codec":"jpeg"}}))
        bad = data.replace(struct.pack("<I",96),struct.pack("<I",10),1)
        with self.assertRaises(RuntimeError):
            self.push(camera(), 2, bad)
            self.rec.drain()
            self.rec.control(dict(action="stop"))
        if self.rec.session:
            with self.assertRaises(RuntimeError):
                self.rec.control(dict(action="stop"))
        self.assertEqual(self.rec.status()["committed"],0)
        self.assertFalse(list(self.root.glob("*/recording.json")))

    def test_calibration_and_full_quality_event(self):
        if "mjpeg" not in self.rec.encoders:
            self.skipTest("mjpeg unavailable")
        from camera_calibration import Calibration, derived, calibration
        original = Calibration(123,b"cam",32,24,b"plumb_bob",(.1,0.,0.,0.,.1),
            (40.,0.,16.,0.,40.,12.,0.,0.,1.),(1.,0.,0.,0.,1.,0.,0.,0.,1.),
            (40.,0.,16.,2.,0.,40.,12.,0.,0.,0.,1.,0.))
        c, data = derived("/camera/camera_info",original,32,24)
        self.assertEqual(calibration(c,data),original)
        small = calibration(*derived("/calib",original,16,12))
        self.assertEqual((small.width,small.height,small.k[2],small.p[3]),(16,12,8.,1.))
        self.assertEqual((small.d,small.r),(original.d,original.r))
        self.assertIsNone(calibration(c,data[:-1]))
        self.push(c,10,data)
        self.push(camera(),20,ros_image())
        self.rec.drain()
        self.rec.control(dict(action="start", cameras={"/cam":{"codec":"jpeg","width":16}}))
        self.push(camera(),30,ros_image())
        self.rec.drain()
        self.rec.control(dict(action="trigger"))
        self.push(camera(),40,ros_image())
        self.rec.drain()
        self.rec.control(dict(action="stop"))
        rows = {json.loads(p.read_text())["event"]:p for p in self.root.glob("*/recording.json")}
        self.assertEqual(set(rows), {"","manual"})
        event = json.loads(rows["manual"].read_text())
        self.assertEqual(event["eventMode"],"original")
        self.assertEqual(event["snapshots"][0]["topic"],"/camera/camera_info")
        plain = json.loads(rows["manual"].with_name("manifest.json").read_text())
        self.assertEqual([c["schema_name"] for c in plain["channels"]][-1],"sensor_msgs/msg/Image")
        normal = json.loads(rows[""].read_text())
        self.assertEqual(normal["cameras"]["/cam"]["calibration"],"/cam/traxis_camera_info")
        self.assertEqual(self.rec.status()["committed"],2)

    def test_idle_event_only_contains_selected_topics(self):
        self.push(self.static,1)
        self.rec.drain()
        self.rec.pop_ring()  # Static payload predates the requested window.
        self.push(self.odom,10)
        self.push(camera(),11,ros_image())
        self.rec.drain()
        self.rec.control(dict(action="trigger", topics=["/odom"]))
        self.assertEqual(self.rec.status()["selectedTopics"], ["/odom"])
        self.assertEqual(self.rec.status()["eventTopics"], ["/odom"])
        self.assertEqual(self.rec.event.metadata["snapshots"], [])
        with self.assertRaises(ValueError):
            self.rec.control(dict(action="trigger",topics=["/cam"]))
        self.cfg.queue_bytes=512
        self.rec.emit(camera(),ros_image(),12)
        self.assertFalse(self.rec.done.is_set())
        self.push(self.odom,13)
        self.rec.drain()
        self.rec.control(dict(action="stop"))
        path = next(self.root.glob("*/manifest.json"))
        manifest = json.loads(path.read_bytes())
        self.assertEqual([c["topic"] for c in manifest["channels"]], ["/odom"])
        self.assertEqual(int(manifest["message_count"]),2)
        meta = json.loads(path.with_name("recording.json").read_bytes())
        self.assertEqual((meta["preMessages"],meta["postMessages"]), (1,1))
        self.assertEqual(meta["eventEndReason"],"manualStop")
        self.assertEqual(meta["eventTopics"],["/odom"])
        self.assertEqual(self.rec.status()["eventTopics"], [])

    def test_empty_or_unknown_event_selection_does_not_fall_back_to_all(self):
        self.push(camera(),20,ros_image())
        self.rec.drain()
        for name in ("/odom","/unknown"):
            with self.assertRaises(ValueError):
                self.rec.control(dict(action="trigger", topics=[name]))
        self.assertFalse(self.rec.event)
        self.assertFalse(list(self.root.iterdir()))
        self.rec.control(dict(action="start",topics=["/cam"]))
        self.push(camera(),30,ros_image())
        self.rec.drain()
        with self.assertRaises(ValueError):
            self.rec.control(dict(action="trigger",topics=["/odom"]))

    def test_bad_policies(self):
        self.rec.encoders = ("libx264", "mjpeg")
        self.push(camera(), 200, ros_image())
        for bad in ({"bitrate":0}, {"codec":"vp9"}, {"encoder":"not_installed"},
                    {"quality":999}, {"gop": -1}, {"fps": True}, {"crf":23,"bitrate":1}):
            with self.assertRaises(ValueError):
                self.rec.control(dict(action="start", cameras={"/cam":{"codec":"h264", **bad}}))
        self.assertFalse(self.rec.active)
        with self.assertRaises(ValueError):
            self.rec.control(dict(action="start", cameras={"/odom":{"codec":"jpeg"}}))

    def test_raw_headers(self):
        for cdr in (True, False):
            desc = camera(cdr)
            self.assertEqual(inspect_image(desc, ros_image(cdr=cdr)),
                dict(width=32, height=24, format="rgb8", transcodable=True))
            self.assertFalse(inspect_image(desc, ros_image(fmt="mono16", cdr=cdr))["transcodable"])
            self.assertIsNone(inspect_image(desc, b"\x00"))
        fg = descriptor("/cam", "foxglove.RawImage", "protobuf")
        raw = b"\x12\x01c\x18\x02\x20\x02\x2a\x04rgb8\x30\x06\x3a\x0c" + bytes(12)
        self.assertEqual(inspect_image(fg, raw)["width"], 2)
        self.assertIsNone(inspect_image(fg, raw[:-1]))
        self.assertFalse(inspect_image(dict(fg, topic="/depth"),raw)["transcodable"])


if __name__ == "__main__":
    unittest.main()
