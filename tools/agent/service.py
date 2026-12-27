"""Loopback-only control. Use an authenticated TLS proxy or SSH tunnel off device."""
import hashlib
import hmac
import json
import os
import queue
import re
import threading
from virtual_bundle import Bundle, identity, read_part
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from recording_store import FILES, NAME, complete


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def end_headers(self):
        origin = self.headers.get("Origin")
        if origin and origin in self.server.rec.cfg.origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, Range, If-Range, If-Match")
            self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS")
            self.send_header("Access-Control-Expose-Headers", "Content-Range, Content-Length, ETag")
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

    def stream(self, source):
        if isinstance(source, Bundle):
            size, chunks, etag = source.size, source.chunks, source.etag
        else:
            signature = identity(source)
            size = signature[-1]
            etag = '"' + hashlib.sha256(repr(signature).encode()).hexdigest() + '"'

            def chunks(start, stop):
                return read_part(source, signature, start, stop-start)

        first, last = 0, size - 1
        requested = self.headers.get("Range")
        condition = self.headers.get("If-Match")
        if condition and "*" != condition.strip() and etag not in [t.strip() for t in condition.split(",")]:
            return self.reply(412, {})
        if requested and self.headers.get("If-Range", etag) != etag:
            requested = None
        if requested:
            m = re.fullmatch(r"bytes=([0-9]{0,19})-([0-9]{0,19})", requested)
            if not m or not any(m.groups()):
                return self.unsatisfied(size)
            if m[1]:
                first = int(m[1])
                if m[2]:
                    last = min(last, int(m[2]))
            else:
                first = max(0, size-int(m[2]))
            if first > last:
                return self.unsatisfied(size)
        self.send_response(206 if requested else 200)
        if requested:
            self.send_header("Content-Range", f"bytes {first}-{last}/{size}")
        self.send_header("ETag", etag)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(last-first+1))
        self.send_header("Content-Type", "application/octet-stream")
        self.end_headers()
        if self.command != "HEAD":
            for chunk in chunks(first, last+1):
                self.wfile.write(chunk)

    def unsatisfied(self, size):
        self.send_response(416)
        self.send_header("Content-Range", f"bytes */{size}")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def control(self, rec):
        if self.path != "/v1/control":
            return self.reply(404,{})
        try:
            length = int(self.headers.get("Content-Length","0"))
            if not 0 < length <= 65536:
                raise ValueError()
            obj = json.loads(self.rfile.read(length))
            if not isinstance(obj, dict) or obj.get("action") not in ("start","stop","trigger","split","estimate","pause","resume","retune"):
                raise ValueError()
            if set(obj)-{"action","topics","duration","size","label","cameras","reserve","policyId"}:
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
        cmd = obj
        cmd["reply"] = threading.Event()
        try:
            rec.items.put(cmd, timeout=1)
        except queue.Full:
            return self.reply(503,{})
        if not cmd["reply"].wait(15):
            return self.reply(504,{})
        if "error" in cmd:
            return self.reply(409, {"error":cmd["error"]})
        status = rec.status()
        if "estimate" in cmd:
            status["estimate"] = cmd["estimate"]
        return self.reply(200, status)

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
                    try:
                        meta = json.loads((path/"manifest.json").read_bytes())
                        rows.append(dict(id=path.stem,time=meta["time"],bytes=meta["package_bytes"],
                                         event=json.loads((path/"recording.json").read_bytes())["event"]))
                    except (KeyError, TypeError, ValueError, OSError):
                        # An unreadable or retired segment must not disconnect monitoring.
                        continue
            return self.reply(200,rows)
        m = re.fullmatch("/v1/files/("+NAME+")/(.+)", self.path)
        if m:
            path = root/(m[1]+".xvp")
            with rec.retention.reading(path):
                if not complete(path):
                    return self.reply(404,{})
                if m[2] in FILES:
                    return self.stream(path/m[2])
                if m[2]=="download":
                    try:
                        bundle = Bundle(path, FILES)
                    except (OSError, ValueError):
                        return self.reply(409, {})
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
