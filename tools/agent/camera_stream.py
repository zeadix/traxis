"""Bounded camera conversion. One long-lived FFmpeg process per active camera."""
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
import io
import os
import select
import struct
import subprocess
import time

from camera_input import PIXELS, image_frame
from camera_policy import clean_env, codec_args, command, geometry
from sources import descriptor


def packed(frame, fmt):
    data = frame.data
    width, height, step = frame.width, frame.height, frame.step
    if frame.format == "jpeg":
        from PIL import Image
        with Image.open(io.BytesIO(data), formats=["JPEG"]) as image:
            if image.size != (width, height):
                raise ValueError("JPEG header changed")
            return image.convert("RGB").tobytes()
    if fmt in ("yuv420p", "nv12"):
        if width % 2 or height % 2 or len(data) != width*height*3//2 or step not in (0, width, width*3//2):
            raise ValueError("invalid planar image stride")
        return data
    pixel_size = {"rgb24":3, "bgr24":3, "rgba":4, "bgra":4, "yuyv422":2, "uyvy422":2}[fmt]
    line = width*pixel_size
    step = step or line
    if step < line or len(data) != height*step:
        raise ValueError("invalid image stride or truncated pixels")
    if step == line:
        return data
    return b"".join(data[i:i+line] for i in range(0,len(data),step))


def jpeg_item(item, output_topic, frame, packet):
    now, desc, data, stamp, publish, seq = item
    # A standard ROS CompressedImage, with sensor time independent of the log time.
    source_ns = frame.header_ns if frame.header_ns is not None else stamp
    seconds, nanos = divmod(source_ns, 1_000_000_000)
    if desc.get("encoding") == "cdr":
        definition = "std_msgs/Header header\nstring format\nuint8[] data\n" + "="*80 + (
            "\nMSG: std_msgs/Header\nbuiltin_interfaces/Time stamp\nstring frame_id\n" + "="*80 +
            "\nMSG: builtin_interfaces/Time\nint32 sec\nuint32 nanosec\n")
        target = descriptor(output_topic,"sensor_msgs/msg/CompressedImage","cdr",definition,"ros2msg")
        header = struct.pack("<4sIII", b"\0\1\0\0",seconds,nanos,len(frame.frame_id)+1) + frame.frame_id+b"\0"
        prefix = header + b"\0"*(-len(header)%4) + b"\5\0\0\0jpeg\0\0\0\0"
    else:
        definition = "std_msgs/Header header\nstring format\nuint8[] data\n" + "="*80 + (
            "\nMSG: std_msgs/Header\nuint32 seq\ntime stamp\nstring frame_id\n")
        target = descriptor(output_topic,"sensor_msgs/CompressedImage","ros1",definition,"ros1msg")
        header_seq = struct.unpack_from("<I",data)[0] if desc.get("encoding") == "ros1" else seq
        header = struct.pack("<IIII",header_seq,seconds,nanos,len(frame.frame_id)) + frame.frame_id
        prefix = header + b"\4\0\0\0jpeg"
    payload = prefix + struct.pack("<I",len(packet)) + packet
    return (now, target, payload, stamp, publish, seq)


def packet_args(policy, width, height, fmt, fps):
    out_w, out_h = geometry(dict(width=width, height=height), policy)
    args = command(policy["encoder"]) + [
        "-f", "rawvideo", "-pixel_format", fmt, "-s:v", "%dx%d" % (width,height),
        "-framerate", str(fps), "-i", "pipe:0", "-map", "0:v:0"]
    output = codec_args(policy, fps, out_w, out_h)
    # A second muxer supplies exact packet lengths. Reading an arbitrary pipe
    # chunk as a frame would truncate large pictures or merge adjacent frames.
    tee = "[f=framecrc:flush_packets=1]pipe:2|[f=%s:flush_packets=1]pipe:1" % output[-2]
    return args + output[:-3] + ["-f", "tee", tee]


class Encoder:
    def __init__(self, policy, frame, fps):
        self.policy = policy
        self.fmt = "rgb24" if frame.format == "jpeg" else PIXELS[frame.format]
        self.source = frame.width, frame.height, frame.format
        self.args = packet_args(policy, frame.width, frame.height, self.fmt, fps)
        self.proc = subprocess.Popen(self.args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, env=clean_env(), bufsize=0)
        os.set_blocking(self.proc.stdin.fileno(), False)

    def packet(self, frame, timeout=5):
        if self.source != (frame.width, frame.height, frame.format):
            raise RuntimeError("camera resolution or format changed; start a new segment")
        data = memoryview(packed(frame,self.fmt))
        proc = self.proc
        # One monotonic deadline covers the complete exchange. A codec that
        # trickles bytes or omits a newline cannot keep the capture worker
        # (and segment rotation) waiting forever. Never use blocking readline.
        end = time.monotonic() + timeout

        def ready(stream, stage, write=False):
            left = end - time.monotonic()
            if left > 0:
                r, w, _ = select.select([] if write else [stream], [stream] if write else [], [], left)
                if r or w:
                    return
            raise RuntimeError("encoder " + stage + " timeout")

        while data:
            ready(proc.stdin, "input", True)
            n = os.write(proc.stdin.fileno(),data)
            if not n:
                raise RuntimeError("encoder input closed")
            data = data[n:]
        metadata = bytearray()
        while True:
            ready(proc.stderr, "output")
            part = os.read(proc.stderr.fileno(),4096)
            if not part:
                raise RuntimeError("encoder metadata truncated")
            metadata.extend(part)
            if len(metadata) > 16384:
                raise RuntimeError("encoder metadata too large")
            lines = metadata.split(b"\n")
            rows = [line for line in lines[:-1] if not line.startswith(b"#")]
            if rows:
                if len(rows) != 1 or lines[-1]:
                    raise RuntimeError("unexpected encoder metadata")
                header = rows[0]
                break
        fields = header.split(b",")
        if len(fields) < 6 or fields[0].strip() != b"0" or fields[1].strip()!=fields[2].strip():
            raise RuntimeError("encoder failed to produce a low-latency frame")
        size = int(fields[4])
        if size <= 0 or size >= 128 << 20:
            raise RuntimeError("invalid encoded frame size")
        data = bytearray()
        while len(data) < size:
            ready(proc.stdout, "frame")
            part = os.read(proc.stdout.fileno(), size-len(data))
            if not part:
                raise RuntimeError("encoded frame truncated")
            data.extend(part)
        keyframe = not any(f.strip().startswith(b'F=0x0') for f in fields[6:])
        return bytes(data), keyframe

    def close(self):
        try:
            self.proc.stdin.close()
            if self.proc.wait(timeout=5):
                raise RuntimeError("encoder stopped unexpectedly")
        except subprocess.TimeoutExpired as exc:
            self.proc.kill()
            self.proc.wait()
            raise RuntimeError("encoder drain timeout") from exc
        finally:
            self.proc.stdout.close()
            self.proc.stderr.close()


class CameraStream:
    def __init__(self, policy, topic, source_hz):
        self.worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix='camera')
        self.policy = policy
        self.output_topic = topic+"/traxis" if policy.get("keepOriginal") else topic
        self.fps = min(policy.get("fps") or 240, source_hz or policy.get("fps") or 30)
        self.encoder = None
        self.closing = None
        self.limit = Fraction(str(policy.get("fps") or 0))
        self.origin = None
        self.slot = -1
        self.skipped = 0
        self.encoded = 0
        self.output_bytes = 0
        self.gop = bytearray()
        self.times = []
        self.dimensions = None
        self.frame_id = None

    def submit(self, item):
        # FFmpeg and the GOP builder are owned by one serial worker per
        # camera. The recorder releases completed results in acquisition order.
        return self.worker.submit(self._encode, item)

    def _encode(self, item):
        before = self.output_bytes
        result = self.push(item)
        return result, self.output_bytes-before, self.encoded, self.skipped, self.output_bytes

    def take_gop(self):
        if not self.times:
            return None
        width, height = self.dimensions
        record = dict(op="video", codec=self.policy["codec"], topic=self.output_topic,
                      gopNs=round(self.policy.get("gop",1)*1e9), width=width, height=height,
                      timestamps=self.times, size=len(self.gop))
        payload = self.gop
        self.gop = bytearray()
        self.times = []
        return record, payload

    def push(self, item):
        _, desc, data, stamp, _, _ = item
        if self.limit:
            # Use a rational bucket index relative to the first PTS. A rounded
            # nanosecond period otherwise drops frames even at exactly 15 Hz.
            if self.origin is None:
                self.origin = stamp
            slot = ((stamp-self.origin+1)*self.limit.numerator
                    // (1_000_000_000*self.limit.denominator))
            if slot <= self.slot:
                self.skipped += 1
                return None
            self.slot = slot
        frame = image_frame(desc,data)
        if not frame or not frame.info(desc["topic"])["transcodable"]:
            raise RuntimeError("camera payload cannot be transcoded")
        if self.frame_id is not None and self.frame_id != frame.frame_id:
            raise RuntimeError("camera reference frame changed during recording")
        self.frame_id = frame.frame_id
        if not self.encoder:
            self.encoder = Encoder(self.policy,frame,self.fps)
            self.dimensions = geometry(frame.info(desc['topic']),self.policy)
        packet, key = self.encoder.packet(frame)
        self.encoded += 1
        self.output_bytes += len(packet)
        if self.policy["codec"] == "jpeg":
            return jpeg_item(item,self.output_topic,frame,packet)
        completed = self.take_gop() if key else None
        if (not key and not self.times) or len(self.times) >= 4096 or len(self.gop)+len(packet) >= 128 << 20:
            raise RuntimeError("missing video keyframe or GOP exceeds recorder limit")
        self.times.append(str(stamp))
        self.gop.extend(packet)
        return completed

    def begin_close(self):
        # Run behind any active encode on this stream. Other cameras can
        # drain their own hardware contexts without waiting for this one.
        if self.closing is None:
            self.closing = self.worker.submit(self._finish)

    def _finish(self):
        if self.encoder:
            self.encoder.close()

    def close(self):
        self.begin_close()
        self.worker.shutdown(wait=True)
        self.closing.result()
