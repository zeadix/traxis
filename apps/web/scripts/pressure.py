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
    rows = []
    before = cpu()
    load = os.getloadavg()
    start = time.monotonic()
    with (scratch/"capture").open("xb") as log, ThreadPoolExecutor(max_workers=1) as watcher:
        probe = subprocess.Popen(["node", "scripts/replay-probe.mjs", "--gpu", "--minute", "--clock-events"],
                                 cwd=WEB, env=env, stdout=log)
        def finish():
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
                rows.append(dict(elapsedS=float(elapsed), userS=float(user), sysS=float(system), rssKiB=int(rss)))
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
    output = digest(scratch/"0.xvp")
    for i in range(1,len(rows)):
        if digest(scratch/f"{i}.xvp") != output:
            raise ValueError("non-identical conversion output")
    data.update(load=load, timing=dict(elapsedMs=elapsed_ms), hostCpuPercent=round(100*(1-(after[1]-before[1])/(after[0]-before[0])),2),
                pressure=dict(cpus=a.cpus, dutyPerCpu=a.duty, foreground=True,
                              source=digest(a.synthetic), output=output, runs=rows))
    return data


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--synthetic", type=Path, required=True, help="approved synthetic MCAP input")
    p.add_argument("--cli", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True, help="new measurement JSON")
    p.add_argument("--sample", default="/xv18dense")
    p.add_argument("--port", type=int, default=5398)
    p.add_argument("--cpus", type=int, nargs=2, default=[0,2])
    p.add_argument("--duty", type=float, choices=(0,.2,.4), default=0)
    a = p.parse_args()
    if (not a.synthetic.is_file() or a.synthetic.suffix.lower() != ".mcap" or not a.cli.is_file()
            or a.out.exists() or a.out.suffix != ".json" or len(set(a.cpus)) != 2
            or not set(a.cpus) <= os.sched_getaffinity(0) or not 0 < a.port < 65536
            or not re.fullmatch("/[A-Za-z0-9_-]+", a.sample)):
        p.error("invalid synthetic source, CLI, new JSON path, sample route, port or CPU pair")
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
    return subprocess.call(["node",str(WEB/"scripts/check-nine.mjs"),"--check-latency",
                            "--require-wall-gl",str(a.out)])


if __name__ == "__main__":
    sys.exit(main())
