"""Private-library workshop. Serve only a built UI and a new loopback fixture."""
import base64
from contextlib import closing, contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import re
import runpy
import secrets
import shutil
import threading
import time
from urllib.parse import urlencode, urlsplit

HERE = Path(__file__).resolve().parent
DIST = HERE.parent / "apps/web/dist"
cloud = runpy.run_path(str(HERE / "cloud-recordings.py"))
API = cloud["API"]


@contextmanager
def serving(server):
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    try:
        yield
    finally:
        server.shutdown()
        thread.join()


def request(server, user, path=API, payload=None, expected=200):
    headers = {"X-Traxis-Proxy":server.secret, "X-Traxis-User":user}
    data = None
    if isinstance(payload,Path):
        headers.update({"X-Traxis-Filename":payload.name, "Content-Type":"application/octet-stream"})
        data = payload.read_bytes()
    elif payload is not None:
        headers["Content-Type"]="application/json"
        data = json.dumps(payload).encode()
    with closing(HTTPConnection(*server.server_address,timeout=25)) as conn:
        conn.request("GET" if payload is None else "POST",path,data,headers)
        result = conn.getresponse()
        body = result.read()
        if result.status != expected:
            raise RuntimeError(f"{path} returned {result.status}, expected {expected}")
        return json.loads(body) if body else None


def until(read, ready):
    deadline=time.monotonic()+20
    while time.monotonic()<deadline:
        value=read()
        if ready(value):
            return value
        time.sleep(.1)
    raise RuntimeError("Analysis did not finish. Check prlimit and rebuild xv-cli.")


def seed(server,root,capture,check):
    entries = []
    for name, user, event in [("baseline","admin",None),("run-A","editor",40),("run-B","admin",70)]:
        _, bundle = capture(root,name,event)
        entries.append(request(server,user,payload=bundle,expected=201))
    # Model a previous release with no preview for the two old captures.
    # This database is always inside this invocation's TemporaryDirectory.
    missing = [r["id"] for r in entries[1:]]
    with closing(server.database()) as db, db:
        db.executemany("DELETE FROM thumbnails WHERE recording=?", [(key,) for key in missing])
    found = until(lambda:request(server,"reader",API+"/message-search",{"q":"BRAKE_WARN"}),
                  lambda r:r.get("coverage",{}).get("indexed")==3)
    matches=[(r["recording"]["name"],r["seconds"]) for r in found["results"]]
    if sorted(matches)!=[("run-A.xvp",4),("run-B.xvp",7)]:
        raise RuntimeError("Wrong message search results: "+repr(matches))
    for user, expected in [("reader",0),("editor",1),("admin",2)]:
        listing=request(server,user)
        if len(listing["thumbnailBackfill"]["candidates"])!=expected:
            raise RuntimeError("Unexpected thumbnail permissions")
    if check:
        path=API+"/thumbnail-backfill"
        request(server,"reader",path,{"ids":missing},403)
        for user,count in [("editor",2),("admin",3)]:
            job=request(server,user,path,{"ids":missing},202)
            if job["queued"]!=1:
                raise RuntimeError("Wrong preview count")
            until(lambda:request(server,user),lambda r:sum(e["hasThumbnail"] for e in r["recordings"])==count)
    print("Verified 3 indexed recordings. BRAKE_WARN at 4 s (A), 7 s (B).")
    return entries[0]["url"]


def practice_site(backend,role,entry):
    # Only same-origin clients can search or request new thumbnails. Roles
    # come from the command line. No upstream URLs or browser uploads allowed.
    class Site(BaseHTTPRequestHandler):
        def log_message(self,*args):
            pass

        def handle_request(self):
            host = "127.0.0.1:"+str(self.server.server_port)
            if self.headers.get("Host")!=host or self.headers.get("Sec-Fetch-Site","none") not in ("none","same-origin"):
                return self.send_error(403)
            path=urlsplit(self.path).path
            if self.command=="POST":
                if (self.headers.get("Origin")!="http://"+host or
                        not re.fullmatch(API+r"/(?:thumbnail-backfill|(?:[a-f0-9]{32}/)?message-search)",self.path)):
                    return self.send_error(403)
            if path.startswith("/cloud/"):
                return self.forward()
            if path=="/" and self.path=="/":
                layout={"version":2,"outerWindows":{},"outerTree":"workspace",
                        "inner":{"version":1,"tree":"lab","windows":{"lab":{"id":"lab","type":"library","bindId":None}}}}
                link=base64.urlsafe_b64encode(json.dumps(layout).encode()).decode().rstrip("=")
                self.send_response(302)
                self.send_header("Location","/?"+urlencode(dict(pkg=entry,layout=link)))
                self.end_headers()
                return
            if path=="/":
                path="/index.html"
            if path not in ("/index.html","/version.json") and not re.fullmatch(r"/assets/[a-zA-Z0-9._-]+",path):
                return self.send_error(404)
            file=(DIST/path[1:]).resolve()
            if not file.is_relative_to(DIST.resolve()) or not file.is_file():
                return self.send_error(404)
            self.send_response(200)
            self.send_header("Content-Type",mimetypes.guess_type(file.name)[0] or "application/octet-stream")
            self.send_header("Content-Length",str(file.stat().st_size))
            self.send_header("Cache-Control","no-store")
            self.send_header("X-Frame-Options","DENY")
            self.end_headers()
            if self.command=="GET":
                with file.open("rb") as data:
                    shutil.copyfileobj(data,self.wfile)

        def forward(self):
            headers={"X-Traxis-Proxy":backend.secret,"X-Traxis-User":role}
            for key in ("Range","If-Range","If-None-Match","Content-Type"):
                if key in self.headers:
                    headers[key]=self.headers[key]
            data=None
            if self.command=="POST":
                length=self.headers.get("Content-Length","")
                if not re.fullmatch("[0-9]{1,5}",length) or int(length)>65536:
                    return self.send_error(400)
                self.connection.settimeout(5)
                data=self.rfile.read(int(length))
            with closing(HTTPConnection(*backend.server_address,timeout=25)) as conn:
                conn.request(self.command,self.path,data,headers)
                reply=conn.getresponse()
                self.send_response(reply.status)
                for k,v in reply.getheaders():
                    if k.lower() not in ("server","date","connection"):
                        self.send_header(k,v)
                self.end_headers()
                if self.command!="HEAD":
                    shutil.copyfileobj(reply,self.wfile)

        do_GET = do_HEAD = do_POST = handle_request

    return ThreadingHTTPServer(("127.0.0.1",0),Site)


def library(root,cli,capture,role,check):
    if not shutil.which("prlimit"):
        raise SystemExit("Linux prlimit required for private indexing")
    if not check and not (DIST/"index.html").is_file():
        raise SystemExit("Run pnpm --dir apps/web build first")
    roles=root/"roles.json"
    roles.write_text(json.dumps({name:name for name in ("reader","editor","admin")}))
    with cloud["RecordingServer"](("127.0.0.1",0),root/"data",roles,secrets.token_hex(32),
                                  1<<20,5<<20,analysis_cli=cli) as backend, serving(backend):
        entry=seed(backend,root,capture,check)
        if check:
            return
        with practice_site(backend,role,entry) as site:
            print(f"Isolated {role} workshop: http://127.0.0.1:{site.server_port}/",flush=True)
            print("Team index → Private team recordings → Search names and tags (blank) → Search across recordings. Ctrl+C removes the temporary library.",flush=True)
            site.serve_forever()
