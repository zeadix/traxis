"""Verify the optional videoPages hints on a generated XVP directory or bundle.

Usage: python3 -B format/conformance/video_pages.py PATH [--require-duplicates]
"""
import argparse
from contextlib import ExitStack, nullcontext
from hashlib import sha256
import json
from pathlib import Path
import re
from zipfile import ZipFile, ZIP_STORED

PAGE = 65536
PACK = re.compile(r"tracks/track-[0-9]{3,10}-pack-[0-9]{5,10}\.bin")


def verify(path, require):
    with ExitStack() as stack:
        archive = stack.enter_context(ZipFile(path) if path.is_file() else nullcontext())
        opened = {}

        def stream(name):
            if name not in opened:
                if archive:
                    if archive.getinfo(name).compress_type != ZIP_STORED:
                        raise ValueError("Unexpected ZIP compression")
                    f = archive.open(name)
                else:
                    resolved = (path / name).resolve()
                    if not resolved.is_relative_to(path.resolve()):
                        raise ValueError("External pack")
                    f = resolved.open("rb")
                opened[name] = stack.enter_context(f)
            return opened[name]

        table = json.load(stream("manifest.json")).get("videoPages", {})
        if not isinstance(table, dict) or (require and not table):
            raise ValueError("Missing or invalid page groups")
        seen = set()
        for digest, locations in table.items():
            if not isinstance(locations, list) or len(locations) < 2:
                raise ValueError("Invalid group size")
            for name, index in locations:
                if not PACK.fullmatch(name) or type(index) is not int or index < 1:
                    raise ValueError("Invalid location")
                if (name, index) in seen or len(seen) >= 4096:
                    raise ValueError("Overlapping or excessive hints")
                seen.add((name, index))
                f = stream(name)
                f.seek(index * PAGE)
                data = f.read(PAGE)
                if len(data) != PAGE or sha256(data).hexdigest() != digest:
                    raise ValueError("Mismatched encoded page")
        return {"groups": len(table), "pages": len(seen),
                "potentialSavingsBytes": PAGE * (len(seen) - len(table))}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path)
    parser.add_argument("--require-duplicates", action="store_true")
    args = parser.parse_args()
    print(json.dumps(verify(args.path, args.require_duplicates)))
