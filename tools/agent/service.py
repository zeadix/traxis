"""Loopback-only control. Use an authenticated TLS proxy or SSH tunnel off device."""
import hmac
import json
import os
import queue
import re
import shutil
import threading
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

NAME = r"[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}"
FILES = ("index.bin", "manifest.json", ".build-complete", "tracks/track-000-pack-00000.bin", "recording.json")
archive_lock = threading.Lock()


def complete(path):
    return (path.is_dir() and not path.is_symlink() and not (path/"tracks").is_symlink()
            and all((path/f).is_file() and not (path/f).is_symlink() for f in FILES))


def archive(path, reserve):
    dest = path.with_suffix(".download")
    with archive_lock:
        if not dest.exists():
            tmp = dest.with_suffix(".partial")
            if shutil.disk_usage(path).free < sum((path/f).stat().st_size for f in FILES)+reserve+65536:
                raise OSError("insufficient disk reserve")
            try:
                with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as z:
                    for f in FILES:
                        if f=="manifest.json":
                            meta = json.loads((path/f).read_bytes())
                            meta["shell"] = "bundle"
                            z.writestr(f, json.dumps(meta).encode())
                        else:
                            z.write(path/f, f)
                tmp.replace(dest)
            finally:
                tmp.unlink(missing_ok=True)
    return dest


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def end_headers(self):
        origin = self.headers.get("Origin")
        if origin and origin in self.server.rec.cfg.origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, Range")
            self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS")
            self.send_header("Access-Control-Expose-Headers", "Content-Range, Content-Length")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def reply(self, status, value):
        data = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def stream(self, path):
        with path.open("rb") as f:
            size = os.fstat(f.fileno()).st_size
            first, last = 0, size - 1
            requested = self.headers.get("Range")
            if requested:
                m = re.fullmatch(r"bytes=(\d{0,19})-(\d{0,19})", requested)
                if not m or not any(m.groups()):
                    return self.reply(416,{})
                if m[1]:
                    first = int(m[1])
                    if m[2]:
                        last = min(last, int(m[2]))
                else:
                    first = max(0, size-int(m[2]))
                if first > last:
                    return self.reply(416,{})
            self.send_response(206 if requested else 200)
            if requested:
                self.send_header("Content-Range", f"bytes {first}-{last}/{size}")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(last-first+1))
            self.send_header("Content-Type", "application/octet-stream")
            self.end_headers()
            if self.command == "HEAD":
                return
            f.seek(first)
            left = last-first+1
            while left:
                chunk = f.read(min(256*1024, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    def control(self, rec):
        if self.path != "/v1/control":
            return self.reply(404,{})
        try:
            length = int(self.headers.get("Content-Length","0"))
            if not 0 < length <= 65536:
                raise ValueError()
            obj = json.loads(self.rfile.read(length))
            if not isinstance(obj, dict) or obj.get("action") not in ("start","stop","trigger","split"):
                raise ValueError()
            topics = obj.get("topics", [])
            if not isinstance(topics, list) or not all(isinstance(t,str) for t in topics):
                raise ValueError()
            if any(type(obj.get(k,1)) is not int or not 0 < obj.get(k,1) <= 2**50 for k in ("duration","size")):
                raise ValueError()
            if not isinstance(obj.get("label",""),str):
                raise ValueError()
        except ValueError:
            return self.reply(400,{})
        cmd = {k:v for k,v in obj.items() if k in ("action","topics","duration","size","label")}
        cmd["reply"] = threading.Event()
        try:
            rec.items.put(cmd, timeout=1)
        except queue.Full:
            return self.reply(503,{})
        if not cmd["reply"].wait(15):
            return self.reply(504,{})
        return self.reply(409, {"error":cmd["error"]}) if "error" in cmd else self.reply(200, rec.status())

    def dispatch(self):
        auth = self.headers.get("Authorization","").encode()
        write = hmac.compare_digest(auth, self.server.admin)
        read = self.server.reader and hmac.compare_digest(auth, self.server.reader)
        if not (write or read):
            return self.reply(401,{})
        rec = self.server.rec
        root = rec.cfg.output
        if self.command == "POST":
            return self.control(rec) if write else self.reply(403,{})
        if self.path == "/v1/status":
            info = rec.status()
            info.update(control=write, live=rec.cfg.serve, load=os.getloadavg()[0])
            if Path("/proc/meminfo").exists():
                mem = {l.split(":")[0]:int(l.split()[1])*1024 for l in Path("/proc/meminfo").read_text().splitlines()}
                info["ramFree"] = mem.get("MemAvailable")
            return self.reply(200,info)
        if self.path == "/v1/history":
            rows = []
            for path in sorted(root.glob("*.xvp"),reverse=True):
                if re.fullmatch(NAME,path.stem) and complete(path):
                    meta = json.loads((path/"manifest.json").read_bytes())
                    rows.append(dict(id=path.stem,time=meta["time"],bytes=meta["package_bytes"],
                                     event=json.loads((path/"recording.json").read_bytes())["event"]))
            return self.reply(200,rows)
        m = re.fullmatch("/v1/files/("+NAME+")/(.+)", self.path)
        if m:
            path = root/(m[1]+".xvp")
            if complete(path):
                if m[2] in FILES:
                    return self.stream(path/m[2])
                if m[2]=="download" and not path.with_suffix(".download").is_symlink() and not path.with_suffix(".partial").is_symlink():
                    try:
                        bundle = archive(path, rec.cfg.min_free)
                    except OSError:
                        return self.reply(507,{})
                    return self.stream(bundle)
        self.reply(404,{})

    do_HEAD = do_GET = do_POST = dispatch


def start(recorder):
    host, port = recorder.cfg.listen.rsplit(":",1)
    admin = os.environ.get("TRAXIS_AGENT_TOKEN","")
    reader = os.environ.get("TRAXIS_READ_TOKEN","")
    if host not in ("127.0.0.1","localhost") or len(admin)<24 or reader and (reader==admin or len(reader)<24):
        raise ValueError("use loopback and independent TRAXIS_AGENT_TOKEN / optional TRAXIS_READ_TOKEN (24+ characters)")
    server = ThreadingHTTPServer((host,int(port)),Handler)
    server.rec = recorder
    server.admin = ("Bearer "+admin).encode()
    server.reader = ("Bearer "+reader).encode() if reader else None
    threading.Thread(target=server.serve_forever,daemon=True).start()
    return server
