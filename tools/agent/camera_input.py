"""Read image headers without decoding the pixel buffer or changing subscriptions."""
import struct
from typing import NamedTuple

PIXELS = {
    "rgb8": "rgb24", "bgr8": "bgr24", "rgba8": "rgba", "bgra8": "bgra",
    "rgb24": "rgb24", "bgr24": "bgr24", "yuyv": "yuyv422", "uyvy": "uyvy422",
    "yuv422": "uyvy422", "yuv422_yuy2": "yuyv422", "yuyv422": "yuyv422",
    "uyvy422": "uyvy422", "yuv420p": "yuv420p", "nv12": "nv12", "i420": "yuv420p",
}


class Frame(NamedTuple):
    width: int
    height: int
    format: str
    step: int
    data: memoryview
    frame_id: bytes
    header_ns: int

    def info(self, topic):
        protected = any(word in topic.lower() for word in (
            "depth", "disparity", "thermal", "mask", "segment", "label", "infrared"))
        return dict(width=self.width, height=self.height, format=self.format,
                    transcodable=not protected and (self.format in PIXELS or self.format == "jpeg"))


class RosReader:
    def __init__(self, data, cdr, header=True):
        self.data = memoryview(data)
        self.cdr = cdr
        self.pos = 0
        self.endian = "<"
        if cdr:
            kind = bytes(self.read(2))
            if kind not in (b"\x00\x00", b"\x00\x01"):
                raise ValueError("unsupported CDR")
            self.endian = ">" if kind == b"\x00\x00" else "<"
            self.read(2)
        if header:
            self.header()

    def header(self):
        if not self.cdr:
            self.u32()  # seq
        self.header_ns = self.u32() * 1_000_000_000 + self.u32()
        self.frame_id = self.string()

    def read(self, count):
        a = self.pos
        self.pos += count
        if self.pos > len(self.data):
            raise ValueError("truncated ROS message")
        return self.data[a:self.pos]

    def u32(self):
        if self.cdr:
            self.pos = (self.pos + 3) & ~3
        return struct.unpack(self.endian + "I", self.read(4))[0]

    def string(self):
        n = self.u32()
        if n > 65536:
            raise ValueError("oversized ROS string")
        return bytes(self.read(n)).rstrip(b"\0")


def static_key(desc, data):
    """ROS TF publishers can latch independent transform sets on /tf_static."""
    topic = desc["topic"]
    if topic.rsplit("/",1)[-1] != "tf_static":
        return topic
    wire = desc.get("encoding")
    try:
        if wire in ("cdr","ros1"):
            r = RosReader(data,wire == "cdr",header=False)
            count = r.u32()
            if count > 16384:
                return topic
            children = []
            for _ in range(count):
                r.header()
                children.append(r.string())
                if r.cdr:
                    r.read(-(r.pos-4) % 8)
                r.read(56)
            return topic,tuple(sorted(children))
        if wire == "json":
            import json
            children = [x["child_frame_id"] for x in json.loads(data)["transforms"]]
            if all(isinstance(c,str) for c in children):
                return topic,tuple(sorted(children))
    except (ValueError, TypeError, IndexError, KeyError, struct.error, RecursionError):
        pass
    return topic


def fields(data):
    view = memoryview(data)
    pos = 0

    def varint():
        nonlocal pos
        num = 0
        for shift in range(0, 70, 7):
            b = view[pos]
            pos += 1
            num |= (b & 127) << shift
            if b < 128:
                return num
        raise ValueError("oversized varint")

    result = {}
    while pos < len(view):
        key = varint()
        field, kind = key >> 3, key & 7
        if kind == 0:
            result[field] = varint()
            continue
        if kind not in (1, 2, 5):
            raise ValueError("unsupported protobuf wire type")
        size = varint() if kind == 2 else (4 if kind == 5 else 8)
        if pos + size > len(view):
            raise ValueError("truncated field")
        v = view[pos:pos+size]
        result[field] = v if kind == 2 else int.from_bytes(v, "little")
        pos += size
    return result


def _small_bytes(value):
    if isinstance(value, int) or len(value) > 65536:
        raise ValueError("expected short byte string")
    return bytes(value)


def _compressed(buf):
    if buf[:8] == b"\x89PNG\r\n\x1a\n":
        w, h = struct.unpack_from(">II", buf, 16)
        return w, h, "png"
    if buf[:2] == b"\xff\xd8":
        pos = 2
        while pos + 4 < min(len(buf), 1 << 20):
            if buf[pos] != 255:
                break
            marker = buf[pos+1]
            if marker == 255:
                pos += 1
                continue
            if marker in (192, 193, 194):
                h, w = struct.unpack_from(">HH", buf, pos+5)
                return w, h, "jpeg"
            size = struct.unpack_from(">H", buf, pos+2)[0]
            if size < 2:
                break
            pos += 2 + size
    raise ValueError("unsupported image payload")


def image_frame(desc, data):
    schema = desc.get("schemaName", "").replace("/msg/", "/")
    wire = desc.get("encoding")
    step = 0
    if schema in ("sensor_msgs/Image", "sensor_msgs/CompressedImage") and wire in ("ros1", "cdr"):
        r = RosReader(data, wire == "cdr")
        frame_id, header_ns = r.frame_id, r.header_ns
        if schema.endswith("/Image"):
            height, width = r.u32(), r.u32()
            fmt = r.string().decode("ascii").lower()
            r.read(1)
            step = r.u32()
            pixels = r.read(r.u32())
        else:
            r.string()
            pixels = r.read(r.u32())
            width, height, fmt = _compressed(pixels)
    elif schema in ("foxglove.RawImage", "foxglove.CompressedImage") and wire == "protobuf":
        f = fields(data)
        stamp = fields(f.get(1, b""))
        header_ns = stamp.get(1, 0) * 1_000_000_000 + stamp.get(2, 0) if 1 in f else None
        if schema.endswith("RawImage"):
            shift = -1 if isinstance(f.get(2), int) else 0
            width, height = f[3+shift], f[4+shift]
            fmt = _small_bytes(f[5+shift]).decode("ascii").lower()
            step, pixels = f.get(6+shift, 0), f[7+shift]
            frame_id = _small_bytes(f.get(7 if shift else 2, b""))
        else:
            # Current schema uses frame_id=2/data=3. Older publishers use data=2.
            legacy = f.get(2, b"")[:2] in (b"\xff\xd8", b"\x89P")
            frame_id = _small_bytes(f.get(4 if legacy else 2, b""))
            pixels = f[2 if legacy else 3]
            width, height, fmt = _compressed(pixels)
    else:
        return None
    if not (0 < width <= 65535 and 0 < height <= 65535 and
            isinstance(pixels, memoryview) and isinstance(step, int)):
        raise ValueError("invalid image geometry")
    return Frame(width, height, fmt, step, pixels, frame_id, header_ns)


def inspect_image(desc, data):
    try:
        frame = image_frame(desc, data)
        return frame.info(desc["topic"]) if frame else None
    except (KeyError, IndexError, TypeError, ValueError, struct.error, OverflowError):
        # Unknown or malformed wire formats remain eligible for raw recording only.
        return None
