"""Synthetic recorder probes. Run after cargo build -p xvp-agent."""
import json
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
