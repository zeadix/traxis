"""Write a portable, relative playback manifest next to sealed XVP segments."""
import argparse
import json
from pathlib import Path
import struct
from urllib.parse import quote
from zipfile import ZipFile


def manifest(directory):
    files = [p for p in directory.iterdir() if p.suffix.lower() == ".xvp" and not p.is_symlink()]
    if not 1 <= len(files) <= 256:
        raise ValueError("Expected 1–256 sealed XVP files or directories")
    parts = []
    for path in files:
        if path.is_dir():
            with (path / "index.bin").open("rb") as index:
                header = index.read(80)
        else:
            with ZipFile(path) as bundle, bundle.open("index.bin") as index:
                header = index.read(80)
        if len(header) != 80 or header[:8] != b"XVIDX002":
            raise ValueError("Invalid XVP index")
        start, end = struct.unpack_from("<QQ", header, 20)
        if start > end:
            raise ValueError("Inverted recording range")
        parts.append((start, end, quote(path.name)))
    parts.sort()
    if any(a[1] >= b[0] for a, b in zip(parts, parts[1:])):
        raise ValueError("Overlapping recording ranges")
    return {"format": "traxis-sequence/1", "segments": [p[2] for p in parts]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--name", default="session.xvseq")
    args = parser.parse_args()
    if Path(args.name).name != args.name or not args.name.endswith(".xvseq"):
        parser.error("Use a filename ending in .xvseq")
    result = manifest(args.directory)
    with (args.directory / args.name).open("x", encoding="utf-8") as out:
        json.dump(result, out, indent=2)
        out.write("\n")
