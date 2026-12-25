"""Build an XVP directory with a synchronized, bandwidth-limited AVC camera wall."""
import argparse
import filecmp
import json
import os
import subprocess
import tempfile
import uuid
from pathlib import Path


def build():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("recording", type=Path)
    args.add_argument("output", type=Path)
    args.add_argument("--cli", default="xvdata")
    args.add_argument("--width", type=int, choices=[480, 640, 832, 960], default=640)
    args.add_argument("--codec", choices=["avc", "hevc"], default="avc")
    opt = args.parse_args()
    dest = opt.output.absolute()
    if dest.exists():
        args.error(f"Output already exists: {dest}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    original = opt.recording.stat()
    with tempfile.TemporaryDirectory(dir=dest.parent, prefix=".camera-") as tmp:
        full = Path(tmp) / "full"
        preview = full / "preview"
        for path, codec, width in [(full, opt.codec, 0), (preview, "avc", opt.width)]:
            subprocess.run([opt.cli, "convert", str(opt.recording), "-o", str(path),
                            "--video", "--codec", codec, "--max-width", str(width)], check=True)
        after = opt.recording.stat()
        if (original.st_ino, original.st_size, original.st_mtime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns):
            raise RuntimeError("Recording changed during conversion")
        files = [p / "manifest.json" for p in (full, preview)]
        a, b = [json.loads(p.read_bytes()) for p in files]
        for key in ("time", "message_count", "channels"):
            if a[key] != b[key]:
                raise RuntimeError(f"Preview mismatch: {key}")
        if not any(c.get("recommendedPanel") == "video" for c in a["channels"]):
            raise RuntimeError("No video tracks. Check input and converter version.")
        # Packs are immutable. Share byte-identical non-video data when the
        # filesystem supports hard links. Publishing over HTTP needs no links.
        for pack in (preview / "tracks").glob("*.bin"):
            src = full / "tracks" / pack.name
            if src.is_file() and filecmp.cmp(pack, src, shallow=False):
                link = pack.with_suffix(".link")
                try:
                    os.link(src, link)
                except OSError:
                    continue
                link.replace(pack)
        tag = {"id": uuid.uuid4().hex, "maxWidth": opt.width}
        a["cameraPreview"] = b["previewOf"] = tag
        for path, data in zip(files, [a, b]):
            path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        if dest.exists():
            raise FileExistsError(dest)
        full.rename(dest)


if __name__ == "__main__":
    build()
