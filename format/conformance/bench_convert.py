"""Linux benchmark for synthetic MCAP inputs, using Python mcap and GNU time.

Supply a previous release CLI and the new CLI. --v2 also runs the installed
newmcapservice CLI via PYTHONPATH. --bundle compares single-file packages
without exporting a second large MCAP. No video transcoding. All generated files
stay in a new temporary directory. Output JSON contains only measurements.
"""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from roundtrip import snapshot


def digest(path):
    result = sha256()
    with path.open("rb") as stream:
        for buf in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(buf)
    return result.hexdigest()


def bundle_benchmark(args, root):
    from mcap.reader import make_reader

    source = args.source.resolve(strict=True)
    with source.open("rb") as stream:
        summary = make_reader(stream).get_summary()
    if summary is None or summary.statistics is None:
        raise ValueError("Bundle benchmark requires a synthetic MCAP with summary statistics")
    options = ["--format", "bundle", "--compression", "balanced"]
    result = dict(sourceBytes=source.stat().st_size, sha256=digest(source),
                  messages=summary.statistics.message_count, channels=len(summary.channels),
                  uncompressedChunksBytes=sum(c.uncompressed_size for c in summary.chunk_indexes),
                  options=options, runs=[])
    versions = {"A": args.before.resolve(strict=True), "B": args.after.resolve(strict=True)}
    timing = root / "time"
    hashes = set()
    for i, label in enumerate("ABBA"):
        target = root / f"{i}.xvp"
        load = os.getloadavg()[0]
        subprocess.run(["/usr/bin/time", "-o", timing, "-f", "%e %M %U %S",
                        versions[label], "convert", source, "-o", target, *options],
                       check=True, stdout=subprocess.DEVNULL)
        wall, rss, user, system = map(float, timing.read_text().split())
        result["runs"].append(dict(version=label, wallS=wall, rssKiB=int(rss), userS=user,
                                   systemS=system, bytes=target.stat().st_size, load1=round(load, 2),
                                   loadAfter=round(os.getloadavg()[0], 2)))
        hashes.add(digest(target))
    if len(hashes) != 1:
        raise ValueError("Single-file outputs differ")
    result["sha256Bundle"] = hashes.pop()
    subprocess.run([versions["B"], "validate", root / "2.xvp", "--source", source],
                   check=True, stdout=subprocess.DEVNULL)
    result["validatedWithSource"] = True
    return result


def run(args, root):
    source = args.source.resolve(strict=True)
    expected = snapshot(source)
    report = dict(sourceBytes=source.stat().st_size, sha256=digest(source),
                  channels=len(expected["channels"]), messages=sum(expected["messages"].values()),
                  runs=[], deterministic={})
    versions = {"A": args.before.resolve(strict=True), "B": args.after.resolve(strict=True)}
    first = {}
    orders = ("VAB", "BVA", "ABV", "AVB", "BAV", "VBA") if args.v2 else ("AB", "BA") * 3
    timing = root / "time"
    for i, order in enumerate(orders):
        for label in order:
            output = root / (str(i) + label)
            cmd = ([sys.executable, "-B", "-m", "newmcapservice", "build", source, "--output",
                    output, "--full-hash", "--transcode-width", "0"] if label == "V" else
                   [versions[label], "convert", source, "-o", output])
            subprocess.run(["/usr/bin/time", "-o", timing, "-f", "%e %M %U %S", *cmd],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            wall, rss, user, system = map(float, timing.read_text().split())
            files = sorted(p for p in output.rglob("*") if p.is_file())
            size = sum(p.stat().st_size for p in files)
            if not size:
                raise ValueError("Empty result")
            report["runs"].append(dict(version=label, wallS=wall, rssKiB=int(rss), userS=user,
                                       systemS=system, bytes=size, load1=round(os.getloadavg()[0], 2)))
            if label != "V":
                hashes = {str(p.relative_to(output)):digest(p) for p in files}
                if first.setdefault(label, hashes) != hashes:
                    raise ValueError(f"Non-deterministic package in run {i}{label}")
    for label, hashes in first.items():
        report["deterministic"][label] = sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest()
        package = root / ("0" + label)
        for cli in versions.values():
            subprocess.run([cli, "validate", package, "--source", source], check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        exported = root / (label + ".mcap")
        subprocess.run([versions["B"], "export-mcap", package, "-o", exported],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        actual = snapshot(exported)
        mismatches = [name for name in expected if expected[name] != actual[name]]
        if mismatches:
            raise ValueError(f"Round trip mismatch in {label} {mismatches}")
    report["crossValidated"] = report["roundTrip"] = True
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("source", "before", "after"):
        parser.add_argument(key, type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--v2", action="store_true")
    mode.add_argument("--bundle", action="store_true")
    args = parser.parse_args()
    benchmark = bundle_benchmark if args.bundle else run
    with TemporaryDirectory(prefix="traxis-compare-") as folder:
        print(json.dumps(benchmark(args, Path(folder)), indent=2))
