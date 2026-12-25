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
import tempfile
import time


def convert(src, dest, options):
    row = dict(source=str(src), output=str(dest), status="failed", error="")
    try:
        def run(*args):
            subprocess.run([options.cli, *args], check=True, stdout=subprocess.DEVNULL)
        if dest.exists():
            if not options.resume:
                raise ValueError("destination exists")
            run("validate",dest)
            row["status"] = "skipped"
            return row
        dest.parent.mkdir(parents=True,exist_ok=True)
        before = src.stat()
        with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
            out = Path(tmp)/"result.xvp"
            run("convert",src,"-o",out,"--format",options.format,*options.video)
            if options.format == "bundle":
                out = out.with_suffix(".bundle.xvp")
            run("validate",out)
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
    p.add_argument("--format",choices=["dir","bundle"],default="bundle")
    p.add_argument("--jobs",type=int,default=2)
    p.add_argument("--preset",choices=["archive","online","share"],default="archive")
    p.add_argument("--resume",action="store_true",help="skip existing packages only after validation")
    p.add_argument("--watch",type=int,metavar="SECONDS",help="convert new files after two identical scans")
    p.add_argument("--report",type=Path,help="write .json or .csv to a fresh path")
    p.add_argument("--cli",default=os.environ.get("TRAXIS_CLI"))
    a=p.parse_args()
    if not a.cli:
        bundled=Path(__file__).resolve().parents[1]/("xvdata.exe" if os.name=="nt" else "xvdata")
        a.cli=str(bundled) if bundled.is_file() else "xvdata"
    if not 1<=a.jobs<=32 or a.watch is not None and (a.watch<1 or not a.source.is_dir()):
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
