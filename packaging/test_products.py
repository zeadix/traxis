"""Offline product acceptance with synthetic and public data only. Run from repo root."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import io
import json
import os
from pathlib import Path
import runpy
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock
import urllib.error
import urllib.request

CLI = os.environ.get("TRAXIS_CLI", "xvdata")
AGENT = [sys.executable, "tools/agent/traxis_agent.py"]
SCRIPTS = Path("packaging/tools")
FIXTURE = "apps/web/public/convert-fixture.mcap"


class Products(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def command(self,*args,ok=True,env=None):
        out = subprocess.run(args,capture_output=True,text=True,env=env,timeout=30)
        self.assertEqual(out.returncode==0,ok,out.stderr+out.stdout)
        return out.stdout

    def test_conversion_cpu_detection(self):
        count = runpy.run_path(str(SCRIPTS / "convert.py"))["effective_cpu_count"]
        with mock.patch.object(os, "sched_getaffinity", create=True) as affinity, \
             mock.patch.object(os, "process_cpu_count", create=True, return_value=8) as process, \
             mock.patch.object(os, "cpu_count", return_value=32) as machine:
            affinity.return_value = {2, 4}
            self.assertEqual(count(), 2)
            affinity.assert_called_once_with(0)
            process.assert_not_called()
            affinity.side_effect = OSError("affinity unavailable")
            self.assertEqual(count(), 8)
            process.return_value = None
            self.assertEqual(count(), 32)
            machine.side_effect = NotImplementedError
            self.assertIsNone(count())

    def test_conversion_scheduling(self):
        schedule = runpy.run_path(str(SCRIPTS / "convert.py"))["conversion_schedule"]
        cases = [
            # Available CPUs, background override, requested jobs, jobs, lower priority.
            (1, None, None, 1, True),
            (2, None, 4, 4, True),
            (3, None, None, 2, False),
            (None, None, None, 2, False),
            (2, False, None, 2, False),
            (1, False, 3, 3, False),
            (12, True, None, 1, True),
            (12, True, 5, 5, True),
        ]
        for cpus, override, jobs, expected, lower in cases:
            with self.subTest(cpus=cpus, override=override, jobs=jobs), \
                 mock.patch.dict(schedule.__globals__, effective_cpu_count=lambda: cpus), \
                 mock.patch.object(os, "name", "posix"), \
                 mock.patch.object(os, "nice", create=True) as nice:
                self.assertEqual(schedule(override, jobs), (expected, 0))
                self.assertEqual(nice.call_args_list, [mock.call(16 if override is None else 10)] if lower else [])

        with mock.patch.dict(schedule.__globals__, effective_cpu_count=lambda: 2), \
             mock.patch.object(os, "name", "posix"), \
             mock.patch.object(os, "nice", create=True, side_effect=PermissionError("denied")), \
             mock.patch.object(sys, "stderr", new_callable=io.StringIO) as warning:
            self.assertEqual(schedule(None, None), (1, 0))
            self.assertIn("denied", warning.getvalue())
            with self.assertRaisesRegex(ValueError, "denied"):
                schedule(True, None)

        with mock.patch.dict(schedule.__globals__, effective_cpu_count=lambda: 2), \
             mock.patch.object(os, "name", "nt"), \
             mock.patch.object(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0x4000, create=True):
            self.assertEqual(schedule(None, None), (1, 0x4000))
            self.assertEqual(schedule(False, None), (2, 0))

    def test_conversion(self):
        dest = self.root/"result.xvp"
        tool = [sys.executable,SCRIPTS/"convert.py"]
        self.command(*tool,FIXTURE,dest)
        background = self.root/"background.xvp"
        self.command(*tool,FIXTURE,background,"--background")
        self.assertEqual(background.read_bytes(),dest.read_bytes())
        foreground = self.root/"foreground.xvp"
        self.command(*tool,FIXTURE,foreground,"--foreground","--background",ok=False)
        self.assertFalse(foreground.exists())
        self.command(*tool,FIXTURE,foreground,"--foreground")
        self.assertEqual(foreground.read_bytes(),dest.read_bytes())
        self.command(*tool,FIXTURE,background,"--background","--jobs","0",ok=False)
        self.assertEqual(json.loads(self.command(*tool,FIXTURE,background,"--background",
                                                "--resume"))["status"],"skipped")
        for mode in ("fast","compact"):
            self.command(*tool,FIXTURE,self.root/(mode+".xvp"),"--compression",mode)
        self.command(*tool,FIXTURE,dest,ok=False)
        result = self.command(*tool,FIXTURE,dest,"--resume")
        self.assertEqual(json.loads(result)["status"],"skipped")
        files = self.root/"input"
        files.mkdir()
        self.command(*tool,files,self.root/"batch",ok=False)
        self.command(*tool,files,self.root/"batch","--background",ok=False)
        for name in ("a.mcap","b.mcap"):
            (files/name).write_bytes(Path(FIXTURE).read_bytes())
        self.command(*tool,files,self.root/"batch","--jobs","2","--format","dir","--report",self.root/"batch.csv")
        self.assertEqual(len((self.root/"batch.csv").read_text().splitlines()),3)
        self.command(CLI,"validate",self.root/"batch/a.xvp")
        (files/"bad.mcap").write_bytes(b"truncated")
        self.command(*tool,files/"bad.mcap",self.root/"bad.xvp",ok=False)
        self.command(*tool,files/"bad.mcap",self.root/"bad.xvp","--background",ok=False)
        self.command(*tool,files/"bad.mcap",dest,"--resume",ok=False)
        self.assertFalse((self.root/"bad.xvp").exists())

    def test_recovery(self):
        self.command(*AGENT,"record","--source","synthetic","--seconds","3","--trigger-topic","/demo",
                     "--trigger-field","seq","--trigger-value","5","--post","1s","-o",self.root)
        entries = list(self.root.glob("*.xvp"))
        self.assertEqual(len(entries),2)
        for entry in entries:
            self.command(CLI,"validate",entry)
        rec = next(e for e in entries if not json.loads((e/"recording.json").read_bytes())["event"])
        journal = rec/"live.xvidxs"
        journal.write_bytes(journal.read_bytes()+b"x")
        dest = self.root/"recovered.xvp"
        data = next((rec/"tracks").glob("*.bin"))
        data.write_bytes(data.read_bytes()[:-2])
        self.command(*AGENT,"recover",rec,"-o",dest)
        self.command(CLI,"validate",dest)
        self.command(*AGENT,"recover",rec,"-o",dest,ok=False)
        data.write_bytes(data.read_bytes()[:150]+bytes(20000))
        self.command(*AGENT,"recover",rec,"-o",self.root/"corrupt",ok=False)
        self.command(*AGENT,"record","--source","synthetic","--min-free","999999GB","-o",self.root,ok=False)

    def test_resume_across_processes(self):
        source = self.root/"original.xvp"
        self.command(CLI, "convert", FIXTURE, "-o", source, "--format", "bundle")
        blob = source.read_bytes()
        size = len(blob)
        cut = size//2
        recording = "20261225T010000Z-123456789abc"
        dest = self.root/"saved.xvp"
        part = dest.with_name(dest.name+"."+recording+".partial.xvp")
        marker = part.with_name(part.name+".resume")
        calls = []
        tag = '"version-1"'
        mode = "disconnect"

        class Endpoint(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_HEAD(self):
                self.send_response(200)
                self.send_header("Content-Length", str(size+(mode == "head-size")))
                if mode != "head-missing":
                    self.send_header("ETag", {"head-tag": '"version-2"', "head-weak": "W/"+tag}.get(mode,tag))
                self.end_headers()

            def do_GET(self):
                calls.append((self.headers["Range"],self.headers["If-Match"]))
                start = int(self.headers["Range"][6:-1])
                self.send_response(200 if mode == "fallback" else 206)
                self.send_header("Content-Length", str(size-start-(mode == "range-size")))
                self.send_header("Content-Range", f"bytes {start}-{size-1}/{size+(mode == 'range-total')}")
                self.send_header("ETag", '"version-2"' if mode == "range-tag" else tag)
                self.end_headers()
                self.wfile.write(blob[start:cut] if mode == "disconnect" else blob[start:])

        with HTTPServer(("127.0.0.1",0),Endpoint) as server:
            thread = threading.Thread(target=server.serve_forever,daemon=True)
            thread.start()
            try:
                base = "http://127.0.0.1:"+str(server.server_port)
                token = secrets.token_hex(16)
                env = dict(os.environ, TRAXIS_READ_TOKEN=token)
                cmd = (sys.executable, SCRIPTS/"pull.py", base, recording, dest)
                self.command(*cmd, env=env, ok=False)
                self.assertEqual(calls, [("bytes=0-",tag)])
                self.assertNotIn(token, marker.read_text())
                self.assertEqual(part.read_bytes(), blob[:cut])
                for mode in ["head-size","head-tag","head-missing","head-weak",
                             "range-tag","range-size","range-total","fallback"]:
                    with self.subTest(mode=mode):
                        before = len(calls)
                        self.command(*cmd, env=env, ok=False)
                        self.assertEqual(len(calls), before+int(mode.startswith("range") or mode=="fallback"))
                        self.assertEqual(part.read_bytes(), blob[:cut])
                        self.assertFalse(dest.exists())
                mode = "resume"
                self.command(*cmd, env=env)
                self.assertEqual(calls[-1], (f"bytes={cut}-",tag))
                self.assertEqual(dest.read_bytes(),blob)
                self.assertFalse(part.exists())
                self.assertFalse(marker.exists())
            finally:
                server.shutdown()
                thread.join(timeout=5)

    def test_devices(self):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0))
            addr="127.0.0.1:"+str(sock.getsockname()[1])
        base="http://"+addr
        admin,reader=secrets.token_hex(16),secrets.token_hex(16)
        env=dict(os.environ,TRAXIS_AGENT_TOKEN=admin,TRAXIS_READ_TOKEN=reader)
        process=subprocess.Popen([*AGENT,"manage","--source","synthetic","--listen",addr,"-o",self.root],
                                 env=env,stdout=subprocess.DEVNULL)
        def request(path,token=admin,body=None,headers=None):
            params={"Authorization":"Bearer "+token,**(headers or {})}
            req=urllib.request.Request(base+"/v1/"+path,json.dumps(body).encode() if body else None,params)
            try:
                with urllib.request.urlopen(req,timeout=8) as reply:
                    return reply.status,reply.read()
            except urllib.error.HTTPError as e:
                return e.code,b""
        try:
            for _ in range(80):
                try:
                    if request("status",reader)[0]==200:
                        break
                except urllib.error.URLError:
                    time.sleep(.05)
            self.assertEqual(request("status","invalid")[0],401)
            start={"action":"start","topics":["/demo"],"duration":1}
            self.assertEqual(request("control",reader,start)[0],403)
            self.assertEqual(request("control",admin,start)[0],200)
            self.assertEqual(request("control",admin,start)[0],409)
            time.sleep(1.4)
            self.assertEqual(request("control",admin,{"action":"stop"})[0],200)
            rows=json.loads(request("history",reader)[1])
            self.assertGreaterEqual(len(rows),2)
            ident=rows[0]["id"]
            path="files/"+ident+"/download"
            self.assertEqual(request(path,reader,headers={"Range":"bytes=0-1"}),(206,b"PK"))
            self.assertEqual(request("files/"+ident+"/../recording.json",reader)[0],404)
            dest=self.root/"saved.xvp"
            part=dest.with_name(dest.name+"."+ident+".partial.xvp")
            part.write_bytes(b"PK")
            self.command(sys.executable,SCRIPTS/"pull.py",base,ident,dest,env=env,ok=False)
            self.assertEqual(part.read_bytes(),b"PK")
            part.unlink()
            self.command(sys.executable,SCRIPTS/"pull.py",base,ident,dest,env=env)
            self.assertFalse(part.exists())
            self.assertEqual(dest.read_bytes(),request(path,reader)[1])
            self.assertFalse(list(self.root.glob("*.download")))
            self.assertFalse(list(self.root.glob("*.partial")))
            import zipfile
            with zipfile.ZipFile(dest) as archive:
                self.assertIsNone(archive.testzip())
                self.assertEqual(json.loads(archive.read("manifest.json"))["shell"],"bundle")
            blob=dest.read_bytes()
            for start,end in [(0,29),(25,141),(len(blob)-37,len(blob)-1)]:
                status,content=request(path,reader,headers={"Range":f"bytes={start}-{end}"})
                self.assertEqual(status,206)
                self.assertEqual(content,blob[start:end+1])
        finally:
            process.terminate()
            process.wait(timeout=10)
        self.assertEqual(process.returncode,0)


if __name__=="__main__":
    unittest.main()
