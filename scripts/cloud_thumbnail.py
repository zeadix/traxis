"""Generate a bounded PNG from the first available camera frame in an upload."""
import shutil
import struct
import subprocess
import tempfile
from binascii import crc32
from zipfile import BadZipFile, ZipFile
import json
import zlib

PNG = b"\x89PNG\r\n\x1a\n"
MAX_PNG = 512 * 1024
MAX_FRAME = 5 * 1024 * 1024


def bounded_exec(args, **options):
    """Avoid preexec_fn in the threaded server. Native decoders get a Linux process budget."""
    limits = shutil.which("prlimit")
    if not limits:
        return False
    try:
        return subprocess.run(
            [limits, "--as=1073741824", "--cpu=8", "--fsize=8388608", "--", *args],
            check=False, stderr=subprocess.DEVNULL, timeout=10, **options,
        ).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def camera_thumbnail(path, kind, cli):
    ffmpeg = shutil.which("ffmpeg")
    if not cli or not ffmpeg:
        return None
    with tempfile.TemporaryFile() as packet, tempfile.TemporaryFile() as output:
        if not bounded_exec([cli, "__cloud-poster", kind, str(path)], stdout=packet):
            return None
        if not 4 < packet.tell() <= MAX_FRAME:
            return None
        packet.seek(0)
        codec = packet.readline(6).strip()
        if codec not in {b"mjpeg", b"png", b"h264", b"hevc"}:
            return None
        # subprocess inherits the shared file offset, not the buffered
        # readline cursor. Flush the read buffer by using unbuffered I/O
        # for the actual payload copy into a fresh file.
        with tempfile.TemporaryFile() as frame:
            frame.write(packet.read(MAX_FRAME))
            frame.seek(0)
            if not bounded_exec([ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error",
                    "-protocol_whitelist", "pipe", "-max_alloc", "134217728", "-threads", "1",
                    "-f", "png_pipe" if codec == b"png" else codec.decode(), "-i", "pipe:0", "-frames:v", "1", "-filter_threads", "1",
                    "-vf", "scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2",
                    "-threads", "1", "-c:v", "png", "-f", "image2pipe", "pipe:1"],
                    stdin=frame, stdout=output):
                return None
        if not 0 < output.tell() <= MAX_PNG:
            return None
        output.seek(0)
        return output.read(MAX_PNG)


def manifest_thumbnail(path):
    """Data overview for XVP recordings without a decodable camera."""
    try:
        with ZipFile(path) as bundle:
            if bundle.getinfo("manifest.json").file_size > 512 * 1024:
                return None
            meta = json.loads(bundle.read("manifest.json"))
        channels = meta["channels"]
        if not isinstance(channels, list) or not channels:
            return None
        groups = {}
        for channel in channels:
            kind = channel.get("recommendedPanel")
            key = kind if isinstance(kind, str) and len(kind) <= 32 else ""
            groups[key] = groups.get(key, 0) + 1
        bars = sorted(groups.items(), key=lambda group: (-group[1], group[0]))[:8]
    except (OSError, BadZipFile, KeyError, ValueError, AttributeError, TypeError, RecursionError):
        return None
    width, height = 320, 180
    colors = ((47, 148, 179), (47, 115, 169), (117, 107, 198), (55, 170, 133), (216, 164, 94))
    rows = bytearray()
    longest = bars[0][1]
    for y in range(height):
        rows.append(0)
        for x in range(width):
            color = (35, 51, 73) if (x % 20 == 0 or y % 20 == 0) else (21, 35, 53)
            if 24 <= x < 296 and 27 <= y < 153:
                index = (y - 27) // 16
                if index < len(bars) and (y - 27) % 16 < 9 and x < 24 + 272 * bars[index][1] / longest:
                    color = colors[index % len(colors)]
            rows.extend(color)
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", crc32(kind + data))
    return b"".join((PNG, chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)),
                     chunk(b"IDAT", zlib.compress(rows, 6)), chunk(b"IEND", b"")))


def generate(path, kind, cli):
    return camera_thumbnail(path, kind, cli) or (manifest_thumbnail(path) if kind == "xvp" else None)
