"""Exercise the synthetic camera → bounded queue → encode → XVP → validate path.

Linux only. No ROS installation, network, physical camera or real data is used.
Only generated data is written under a temporary directory and removed at exit.
"""
import argparse
import collections
import json
import math
import os
from pathlib import Path
import platform
import resource
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/"tools/agent"))
os.environ.setdefault("TRAXIS_WRITER", str(ROOT/"target/debug/xvp-agent"))
CLI = os.environ.get("TRAXIS_CLI", str(ROOT/"target/debug/xvdata"))

from camera_policy import clean_env, probe_encoders
from sources import descriptor, SOURCES
from traxis_agent import quantity, Recorder


def cpu_seconds():
    return sum(r.ru_utime+r.ru_stime for r in
               (resource.getrusage(resource.RUSAGE_SELF),resource.getrusage(resource.RUSAGE_CHILDREN)))


def tree_rss_kib():
    # This sum includes shared libraries for each process and therefore
    # overestimates unique memory. Include FFmpeg workers and the Rust writer.
    live, seen, rss = [os.getpid()], set(), 0
    while live:
        pid = live.pop()
        if pid in seen:
            continue
        seen.add(pid)
        try:
            base = Path("/proc")/str(pid)
            for task in (base/"task").iterdir():
                live.extend(map(int,(task/"children").read_text().split()))
            line = next((s for s in (base/"status").read_text().splitlines() if s.startswith("VmRSS:")),None)
            if line:
                rss += int(line.split()[1])
        except (OSError, ValueError):
            continue
    return rss


class Monitor:
    def __init__(self, recorder, report_every):
        self.recorder = recorder
        self.stop = threading.Event()
        self.every = report_every
        self.peaks = collections.Counter()
        self.worker = threading.Thread(target=self.sample,daemon=True)

    def sample(self):
        started = last = time.monotonic()
        while True:
            state = self.recorder.status()
            current = dict(queuedBytes=state["queued"],encoderBytes=state["encoderQueued"],
                           rssKiB=tree_rss_kib(),bufferSeconds=state["bufferSeconds"])
            for key,val in current.items():
                self.peaks[key] = max(val,self.peaks[key])
            if time.monotonic()-last >= self.every:
                last = time.monotonic()
                print(json.dumps(dict(elapsed=round(last-started,1),committed=state["committed"],
                    received=state["messages"],dropped=state["dropped"],freeBytes=state["free"],**current)),
                      file=sys.stderr,flush=True)
            if self.stop.wait(.25):
                return


def source(args, cameras, lag):
    def produce(cfg, emit, stop):
        size = args.width*args.height*3//2
        total = args.duration*args.fps
        inputs = [(descriptor(topic,"sensor_msgs/Image","ros1"),topic.encode()) for topic in cameras]
        telemetry = descriptor("/state","SyntheticState","json")
        args_ffmpeg = ["ffmpeg","-v","error","-nostdin","-f","lavfi","-i",
                       f"testsrc2=s={args.width}x{args.height}:r={args.fps}",
                       "-frames:v",str(total),"-threads:v","1","-pix_fmt","yuv420p",
                       "-f","rawvideo","pipe:1"]
        # The procedural frame is shared by all cameras. Each ROS envelope and
        # encoder is independent. Measure generation overhead as part of load.
        with subprocess.Popen(args_ffmpeg,stdout=subprocess.PIPE,env=clean_env()) as generator:
            try:
                origin = None
                for i in range(total):
                    if stop.is_set():
                        break
                    frame = generator.stdout.read(size)
                    if len(frame) != size:
                        raise RuntimeError("synthetic image source ended early")
                    if origin is None:
                        origin = time.monotonic()
                    due = origin+i/args.fps
                    if stop.wait(max(0,due-time.monotonic())):
                        break
                    lag[min(60000,int(max(0,time.monotonic()-due)*1000))] += 1
                    stamp = 1_700_000_000_000_000_000+i*1_000_000_000//args.fps
                    for desc, frame_id in inputs:
                        header = (struct.pack("<IIII",i,*divmod(stamp,1_000_000_000),len(frame_id))+frame_id+
                                  struct.pack("<III",args.height,args.width,7)+b"yuv420p\0"+
                                  struct.pack("<II",args.width*3//2,size))
                        emit(desc,header+frame,stamp,stamp-10)
                    emit(telemetry,json.dumps({"sequence":i}).encode(),stamp,stamp-10)
            finally:
                if generator.poll() is None:
                    generator.terminate()
    return produce


def verify(root, expected, args):
    segments = sorted(root.glob("*.xvp"))
    recorded = data_bytes = 0
    encoded = collections.Counter()
    for segment in segments:
        subprocess.run([CLI,"validate",str(segment)],check=True,stdout=subprocess.DEVNULL,timeout=180)
        manifest = json.loads((segment/"manifest.json").read_bytes())
        meta = json.loads((segment/"recording.json").read_bytes())
        recorded += int(manifest["message_count"])
        for topic, config in meta.get("cameras",{}).items():
            encoded[topic] += config["encoded"]
        data_bytes += sum(p.stat().st_size for p in segment.rglob("*") if p.is_file())
    if recorded != expected or (args.codec!="raw" and (
            len(encoded) != args.cameras or any(count != args.fps*args.duration for count in encoded.values()))):
        raise RuntimeError(f"message reconciliation failed, expected {expected}, got {recorded}, encoded {encoded}")
    return dict(segments=len(segments),messages=recorded,encoded=encoded,bytes=data_bytes,
                GBperHour=round(data_bytes*3600/args.duration/1e9,4))


def run(args, root):
    policy = dict(codec=args.codec)
    if args.codec in ("h264","hevc"):
        policy.update(encoder=args.encoder,bitrate=args.bitrate,gop=1)
    if args.codec != "raw":
        policy.update(fps=args.fps,width=args.max_width)
    cameras = {f"/camera/{n}":policy for n in range(args.cameras)}
    cfg = SimpleNamespace(source="soak", output=root, mode="record", topics=[], camera_rules=cameras,
        split_size=4<<30, split_duration=args.split, serve=None, origin=[], device="soak",
        min_free=1<<30, trigger_topic=None, queue_bytes=args.queue_mib<<20, pre=30, post=30,
        buffer_bytes=128<<20, reorder_ms=20, seconds=None)
    lag = collections.Counter()
    SOURCES["soak"] = source(args,cameras,lag)
    recorder = Recorder(cfg)
    monitor = Monitor(recorder,args.report_every)
    monitor.worker.start()
    before, start = cpu_seconds(),time.monotonic()
    try:
        recorder.run()
    finally:
        monitor.stop.set()
        monitor.worker.join()
    duration = time.monotonic()-start
    cpu = cpu_seconds()-before
    state = recorder.status()
    expected = args.duration*args.fps*(args.cameras+1)
    if state["messages"]!=expected or state["committed"]!=expected or state["dropped"] or state["error"]:
        raise RuntimeError(f"incomplete capture: expected {expected}, received {state['messages']}, "
                           f"committed {state['committed']}, dropped {state['dropped']}, error {state['error']}")
    threshold = math.ceil(sum(lag.values())*.95)
    for p95, count in sorted(lag.items()):
        threshold -= count
        if threshold <= 0:
            break
    return dict(conditions={k:v for k,v in vars(args).items() if k!="scratch"},
                host=dict(platform=platform.platform(),logicalCPUs=os.cpu_count(),loadavg=os.getloadavg()),
                encoders=probe_encoders(),selected=state["cameraPolicies"],peak=monitor.peaks,
                inputDelayP95Ms=p95,inputDelayMaxMsCapped60000=max(lag),wallSeconds=round(duration,3),
                cpuCores=round(cpu/duration,3),encoderWaits=state["encoderWaits"],
                inputBytes=state["bytes"],committed=state["committed"],drops=state["dropped"],
                validated=verify(root,expected,args))


if __name__=="__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--duration", type=quantity, default=10, help="10s, 2h or 8h")
    p.add_argument("--split", type=quantity, default=60)
    p.add_argument("--cameras", type=int, default=4)
    p.add_argument("--width", type=int, default=1280)
    p.add_argument("--height", type=int, default=720)
    p.add_argument("--max-width", type=int, default=0)
    p.add_argument("--fps", type=int, default=15)
    p.add_argument("--codec", choices=("raw","jpeg","h264","hevc"), default="h264")
    p.add_argument("--encoder", default="auto")
    p.add_argument("--bitrate", type=int, default=2000, help="kbps per video stream")
    p.add_argument("--queue-mib", type=int, default=128)
    p.add_argument("--report-every", type=int, default=30)
    p.add_argument("--scratch", type=Path, help="scratch volume outside source control")
    options = p.parse_args()
    if (not 1<=options.cameras<=64 or not 1<=options.fps<=240 or options.duration<=0
            or options.split<=0 or options.queue_mib<=0 or options.width%2 or options.height%2
            or min(options.width,options.height)<16 or options.width*options.height>8192*4320):
        p.error("check resolution, camera count, frame rate and positive durations")
    if not shutil.which(CLI) or not shutil.which(os.environ["TRAXIS_WRITER"]):
        p.error("build xv-cli and xvp-agent or set TRAXIS_CLI and TRAXIS_WRITER")
    scratch = (options.scratch or Path(tempfile.gettempdir())).resolve()
    if any((folder/".git").is_file() or (folder/".git/HEAD").is_file() for folder in [scratch,*scratch.parents]):
        p.error("use a scratch volume outside any repository")
    with tempfile.TemporaryDirectory(prefix="traxis-rolling-",dir=scratch) as td:
        print(json.dumps(run(options,Path(td)),indent=2))
