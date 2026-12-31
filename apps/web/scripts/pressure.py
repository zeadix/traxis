"""Linux foreground conversion + nine-camera replay on two shared CPUs.

Run against a local preview server with approved synthetic data. The script
keeps only measurement JSON, never the source filename or conversion output.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import multiprocessing
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

WEB = Path(__file__).resolve().parents[1]
CONVERTER = WEB.parents[1] / "packaging/tools/convert.py"


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as src:
        for block in iter(lambda: src.read(1 << 20), b""):
            h.update(block)
    return {"bytes": path.stat().st_size, "sha256": h.hexdigest()}


def cpu():
    ticks = list(map(int, Path("/proc/stat").read_text().splitlines()[0].split()[1:9]))
    return sum(ticks), ticks[3]


def browser_anon_kib(pid, proc=Path("/proc")):
    """Group anonymous RSS by Chrome role. Never record command lines."""
    def children(parent):
        return (proc/str(parent)/"task"/str(parent)/"children").read_text().split()
    try:
        todo = children(pid)
    except OSError:
        return None
    seen = set()
    totals = {"renderer": 0, "gpu": 0, "other": 0}
    while todo:
        child = todo.pop()
        if child in seen:
            continue
        seen.add(child)
        try:
            todo.extend(children(child))
            status = (proc/child/"status").read_text()
        except OSError:
            continue
        rss = re.search(r"^RssAnon:\s+(\d+) kB", status, re.M)
        if not rss:
            continue
        try:
            # Chrome can rewrite argv as a single space-separated title.
            args = (proc/child/"cmdline").read_bytes().replace(b"\0", b" ").split()
        except OSError:
            args = []
        role = "renderer" if b"--type=renderer" in args else "gpu" if b"--type=gpu-process" in args else "other"
        totals[role] += int(rss[1])
    return totals if any(totals.values()) else None


def compete(core, duty):
    os.sched_setaffinity(0, {core})
    stop = time.monotonic()+300
    while time.monotonic() < stop:
        end = time.monotonic()+.01
        target = time.process_time()+duty*.01
        while time.process_time() < target:
            pass
        time.sleep(max(0, end-time.monotonic()))


def capture(a, scratch):
    env = dict(os.environ, APP_URL=f"http://127.0.0.1:{a.port}", XV_GPU_HEADED="1",
               XV_LAYOUT="nine-mixed", XV_ORIGINAL="1", XV_STATE_TRACK="011", XV_NINE=a.sample)
    command = ["node", "scripts/replay-probe.mjs", "--gpu", "--minute", "--clock-events"]
    if a.smooth:
        env.update(SECONDS_TO_PLAY="60", STREAM_LEVEL="smooth")
        command = ["node", "e2e/generated/stream-playback.mjs"]
    rows = []
    anon = []
    before = cpu()
    load = os.getloadavg()
    start = time.monotonic()
    with (scratch/"capture").open("xb") as log, ThreadPoolExecutor(max_workers=1) as watcher:
        probe = subprocess.Popen(command, cwd=WEB, env=env, stdout=log)
        def finish():
            if a.smooth:
                while True:
                    try:
                        probe.wait(timeout=5)
                        break
                    except subprocess.TimeoutExpired:
                        anon.append(browser_anon_kib(probe.pid))
            else:
                probe.wait()
            return cpu(), round((time.monotonic()-start)*1000)
        completed = watcher.submit(finish)
        try:
            while probe.poll() is None:
                if time.monotonic()-start > 240:
                    raise TimeoutError("replay probe exceeded four minutes")
                result = scratch/f"{len(rows)}.xvp"
                metrics = scratch/"metrics"
                subprocess.run(["/usr/bin/time", "-f", "%e %U %S %M", "-o", str(metrics),
                                sys.executable, "-B", str(CONVERTER), str(a.synthetic), str(result),
                                "--cli", str(a.cli), "--foreground"], stdout=subprocess.DEVNULL, check=True)
                elapsed, user, system, rss = metrics.read_text().split()
                rows.append(dict(elapsedS=float(elapsed), userS=float(user), sysS=float(system), rssKiB=int(rss),
                                 completedDuringProbe=probe.poll() is None))
            if probe.returncode or not rows:
                raise RuntimeError("missing successful playback or foreground conversion")
        finally:
            if probe.poll() is None:
                probe.kill()
            probe.wait()
    after, elapsed_ms = completed.result()
    raw = (scratch/"capture").read_text()
    if re.search(r"/home/|/tmp/|[a-z]{2,6}://|\.mcap|\.xvp", raw):
        raise ValueError("probe contains paths or addresses, refusing export")
    data = json.loads(raw)
    if a.smooth:
        data["memory"]["browserAnonKiB5s"] = [sum(row.values()) if row else None for row in anon]
        data["memory"]["processAnonKiB5s"] = anon
    output = digest(scratch/"0.xvp")
    for i in range(1,len(rows)):
        if digest(scratch/f"{i}.xvp") != output:
            raise ValueError("non-identical conversion output")
    data.update(load=load, timing=dict(elapsedMs=elapsed_ms), hostCpuPercent=round(100*(1-(after[1]-before[1])/(after[0]-before[0])),2),
                pressure=dict(cpus=a.cpus, dutyPerCpu=a.duty, foreground=True,
                              source=digest(a.synthetic), output=output, runs=rows))
    return data


def smooth_checks(data, reference):
    """Also usable on saved captures. Never let a good median hide a missed wrap."""
    laps = data["laps"]
    return {
        "conversion": data["pressure"]["source"] == reference["source"] and
                      data["pressure"]["output"] == reference["output"] and
                      any(row["completedDuringProbe"] for row in data["pressure"]["runs"]),
        "duration": abs(data["elapsed"] - 60) < 1 and abs(data["progress"] - 60) <= .3,
        "rate": data["original"] and len(data["hz"]) == 9 and min(data["hz"]) >= 30 * .95,
        "scene": data["points"] == 10000 and data["sceneHz"] >= 10 * .95,
        "gaps": max(g["p95"] for g in data["laneGapsMs"]) <= 100 and data["gapMs"]["max"] < 233,
        "sync": data["skewMs"]["p95"] <= 1000/30 and data["mixed"] == 0 and
                data["wraps"] == [laps] * 9 and laps == 5,
        "terminal": data["terminal"] == [laps] * 9,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--synthetic", type=Path, required=True, help="approved synthetic MCAP input")
    p.add_argument("--cli", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True, help="new measurement JSON")
    workload = p.add_mutually_exclusive_group()
    workload.add_argument("--sample", default="/xv18dense")
    workload.add_argument("--smooth", action="store_true", help="9 x 1080p30 H.264, 10 Hz lidar, local Chrome")
    p.add_argument("--port", type=int, default=5398)
    p.add_argument("--cpus", type=int, nargs=2, default=[0,2])
    p.add_argument("--duty", type=float, choices=(0,.2,.4), default=0)
    a = p.parse_args()
    if (not a.synthetic.is_file() or a.synthetic.suffix.lower() != ".mcap" or not a.cli.is_file()
            or a.out.exists() or a.out.suffix != ".json" or len(set(a.cpus)) != 2
            or not set(a.cpus) <= os.sched_getaffinity(0) or not 0 < a.port < 65536
            or not re.fullmatch("/[A-Za-z0-9_-]+", a.sample)):
        p.error("invalid synthetic source, CLI, new JSON path, sample route, port or CPU pair")
    if a.smooth:
        reference = json.loads((WEB.parents[1]/"docs/perf/2026-12-31/dual-30/reference.json").read_text())
        if digest(a.synthetic) != reference["source"]:
            p.error("the smooth benchmark requires the pinned 14-second synthetic MCAP")
    os.sched_setaffinity(0, a.cpus)
    jobs = []
    try:
        if a.duty:
            for core in a.cpus:
                job = multiprocessing.Process(target=compete,args=(core,a.duty),daemon=True)
                job.start()
                jobs.append(job)
        with tempfile.TemporaryDirectory(prefix="traxis-pressure-") as folder:
            data = capture(a, Path(folder))
    finally:
        for job in jobs:
            job.terminate()
            job.join()
    with a.out.open("x") as dest:
        json.dump(data,dest,separators=(",",":"))
        dest.write("\n")
    if a.smooth:
        checks = smooth_checks(data, reference)
        print(json.dumps(checks))
        return 0 if all(checks.values()) else 1
    return subprocess.call(["node",str(WEB/"scripts/check-nine.mjs"),"--check-latency",
                            "--require-wall-gl",str(a.out)])


if __name__ == "__main__":
    sys.exit(main())
