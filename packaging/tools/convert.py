#!/usr/bin/env python3
"""Transactional single/batch conversion front end for the bundled CLI."""
import argparse
import concurrent.futures
import csv
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time


def effective_cpu_count():
    """Prefer the process affinity mask over the machine's logical CPU count."""
    try:
        count = len(os.sched_getaffinity(0))
        if count:
            return count
    except (AttributeError, OSError, NotImplementedError):
        pass
    for name in ("process_cpu_count", "cpu_count"):
        probe = getattr(os, name, None)
        if probe is None:
            continue
        try:
            count = probe()
        except (OSError, NotImplementedError):
            continue
        if count and count > 0:
            return count
    return None


def conversion_schedule(background, jobs):
    """Choose file concurrency and child priority before creating worker threads."""
    automatic = background is None
    if automatic:
        background = effective_cpu_count() in (1, 2)
    if jobs is None:
        jobs = 1 if background else 2
    flags = 0
    if background:
        try:
            if os.name == "nt":
                flags = subprocess.BELOW_NORMAL_PRIORITY_CLASS
            else:
                os.nice(16 if automatic else 10)  # Inherited by both conversion and validation.
        except (AttributeError, OSError, NotImplementedError) as error:
            message = f"cannot lower conversion priority: {error}"
            if not automatic:
                raise ValueError(message) from error
            # Keep the conservative file limit even when renicing is denied.
            print(f"warning: {message}. Keeping current priority.", file=sys.stderr)
    return jobs, flags


def convert(src, dest, options):
    row = dict(source=str(src), output=str(dest), status="failed", error="")
    try:
        def run(*args):
            subprocess.run([options.cli, *args], check=True, stdout=subprocess.DEVNULL,
                           creationflags=options.creationflags)
        if dest.exists():
            if not options.resume:
                raise ValueError("destination exists")
            run("validate",dest,"--source",src)
            row["status"] = "skipped"
            return row
        dest.parent.mkdir(parents=True,exist_ok=True)
        before = src.stat()
        with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
            out = Path(tmp)/"result.xvp"
            run("convert",src,"-o",out,"--format",options.format,"--compression",options.compression,*options.video)
            run("validate",out,"--source",src)
            after = src.stat()
            if (before.st_size,before.st_mtime_ns)!=(after.st_size,after.st_mtime_ns):
                raise ValueError("recording changed during conversion")
            if options.format == "bundle":
                os.link(out,dest)  # atomic no-clobber
            else:
                if dest.exists():
                    raise ValueError("concurrent writer")
                out.rename(dest)
        row["status"] = "ok"
    except (OSError,ValueError,subprocess.CalledProcessError) as exc:
        row["error"] = str(exc)
    return row


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("source",type=Path)
    p.add_argument("output",type=Path)
    p.add_argument("--compression",choices=["fast","balanced","compact"],default="balanced")
    p.add_argument("--format",choices=["dir","bundle"],default="bundle")
    p.add_argument("--jobs",type=int,help="parallel files (default 1 in background, 2 otherwise)")
    priority = p.add_mutually_exclusive_group()
    priority.add_argument("--background", action="store_true",
                          help="lower conversion and validation priority (automatic with 1 or 2 available CPUs)")
    priority.add_argument("--foreground", action="store_false", dest="background",
                          help="keep the current priority even with 1 or 2 available CPUs")
    p.set_defaults(background=None)
    p.add_argument("--preset",choices=["archive","online","share"],default="archive")
    p.add_argument("--resume",action="store_true",help="skip existing packages only after validation")
    p.add_argument("--watch",type=int,metavar="SECONDS",help="convert new files after two identical scans")
    p.add_argument("--report",type=Path,help="write .json or .csv to a fresh path")
    p.add_argument("--cli",default=os.environ.get("TRAXIS_CLI"))
    a=p.parse_args()
    if not a.cli:
        bundled=Path(__file__).resolve().parents[1]/("xvdata.exe" if os.name=="nt" else "xvdata")
        a.cli=str(bundled) if bundled.is_file() else "xvdata"
    if (a.jobs is not None and not 1 <= a.jobs <= 32) or (a.watch is not None and (a.watch < 1 or not a.source.is_dir())):
        p.error("invalid jobs/watch")
    a.video={"archive":[],"online":["--video","--profile","standard","--codec","avc"],
             "share":["--video","--profile","tiny","--codec","avc"]}[a.preset]
    if a.video and not shutil.which(os.getenv("XV_FFMPEG","ffmpeg")):
        p.error("ffmpeg is required for video presets")
    src=a.source.resolve(strict=True)
    dst=a.output.resolve()
    if src.is_file() and dst.suffix != ".xvp":
        p.error("single output must end in .xvp")
    if dst==src or src in dst.parents or a.output.is_symlink():
        p.error("choose a new destination outside the input tree")
    if a.report and (a.report.exists() or a.report.resolve()==dst or a.report.is_symlink()):
        p.error("report must be a new file")
    try:
        a.jobs, a.creationflags = conversion_schedule(a.background, a.jobs)
    except ValueError as error:
        p.error(str(error))
    previous, completed, rows = {}, set(), []
    while True:
        jobs={}
        seen={}
        current={}
        for f in sorted(src.rglob("*")) if src.is_dir() else [src]:
            if f.is_symlink() or not f.is_file() or f.suffix.lower() not in (".mcap",".db3",".bag"):
                continue
            target=(dst/f.relative_to(src)).with_suffix(".xvp") if src.is_dir() else dst
            key=str(target).casefold()
            if key in seen:
                p.error("conflicting destinations: "+str(target))
            seen[key]=f
            st=f.stat()
            current[f]=(st.st_size,st.st_mtime_ns)
            if f in completed or (a.watch and previous.get(f)!=current[f]):
                continue
            jobs[f]=target
        if not current and not a.watch:
            p.error("no recordings found")
        with concurrent.futures.ThreadPoolExecutor(a.jobs) as pool:
            tasks=[pool.submit(convert,f,t,a) for f,t in jobs.items()]
            for task in concurrent.futures.as_completed(tasks):
                row=task.result()
                print(json.dumps(row,ensure_ascii=False),flush=True)
                rows.append(row)
                if row["status"]!="failed":
                    completed.add(Path(row["source"]))
        if not a.watch:
            break
        previous=current
        try:
            time.sleep(a.watch)
        except KeyboardInterrupt:
            break
    if a.report:
        with a.report.open("x",encoding="utf-8",newline="") as file:
            if a.report.suffix.lower()==".csv":
                csvout=csv.DictWriter(file,fieldnames=["source","output","status","error"])
                csvout.writeheader()
                csvout.writerows(rows)
            else:
                json.dump(rows,file,ensure_ascii=False,indent=2)
    return int(any(row["status"]=="failed" for row in rows))


if __name__=="__main__":
    raise SystemExit(main())
