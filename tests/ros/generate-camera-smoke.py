"""Emit two four-second synthetic camera recordings for browser tests."""
import argparse
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/"tools/agent"))
os.environ.setdefault("TRAXIS_WRITER",str(ROOT/"target/debug/xvp-agent"))

from camera_input import inspect_image
from camera_policy import probe_encoders
from sources import descriptor
from traxis_agent import Segment


def frame_header(width, height):
    return (struct.pack("<IIII", 0, 0, 0, 3)+b"cam"+
            struct.pack("<III",height,width,4)+b"rgb8\0"+
            struct.pack("<II",width*3,width*height*3))


def test_pixels(width, height, fps, seconds):
    return subprocess.check_output([
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i",
        f"testsrc2=s={width}x{height}:r={fps}:d={seconds}",
        "-threads:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"])


def generate(root):
    root.mkdir(parents=True,exist_ok=True)
    paths = {}
    desc = descriptor("/cam","sensor_msgs/Image","ros1")
    pixels = test_pixels(320,240,15,4)
    header = frame_header(320,240)
    for codec,encoder in (("h264","libx264"),("hevc","libx265")):
        if encoder not in probe_encoders():
            raise RuntimeError(f"missing FFmpeg {encoder}")
        cfg = SimpleNamespace(source="synthetic",device="test",output=root,serve=None,origin=[])
        segment = Segment(cfg)
        policy = dict(codec=codec,encoder=encoder,width=320,fps=15,gop=1)
        info = dict(hz=15,encoded=0,skipped=0,outputBytes=0,dropped=0)
        try:
            for i in range(60):
                stamp = 1_700_000_000_000_000_000+i*1_000_000_000//15
                payload = (struct.pack("<III",i,*divmod(stamp,1_000_000_000)) +
                           header[12:] + pixels[i*230400:(i+1)*230400])
                segment.record((0,desc,payload,stamp,stamp,i),policy,info,inspect_image(desc,payload))
        finally:
            segment.close()
        manifest = json.loads((segment.path/"manifest.json").read_text())
        if int(manifest["message_count"]) != 60 or int(manifest["block_count"]) != 4:
            raise RuntimeError("unexpected video length or GOP count")
        paths[codec] = str(segment.path.resolve())
    return paths


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output",type=Path)
    args = parser.parse_args()
    print(json.dumps(generate(args.output)))
