"""Offline product acceptance with synthetic and public data only. Run from repo root."""
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import unittest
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

    def test_conversion(self):
        dest = self.root/"result.xvp"
        tool = [sys.executable,SCRIPTS/"convert.py"]
        self.command(*tool,FIXTURE,dest)
        self.command(*tool,FIXTURE,dest,ok=False)
        result = self.command(*tool,FIXTURE,dest,"--resume")
        self.assertEqual(json.loads(result)["status"],"skipped")
        files = self.root/"input"
        files.mkdir()
        self.command(*tool,files,self.root/"batch",ok=False)
        for name in ("a.mcap","b.mcap"):
            (files/name).write_bytes(Path(FIXTURE).read_bytes())
        self.command(*tool,files,self.root/"batch","--jobs","2","--format","dir","--report",self.root/"batch.csv")
        self.assertEqual(len((self.root/"batch.csv").read_text().splitlines()),3)
        self.command(CLI,"validate",self.root/"batch/a.xvp")
        (files/"bad.mcap").write_bytes(b"truncated")
        self.command(*tool,files/"bad.mcap",self.root/"bad.xvp",ok=False)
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
            self.command(sys.executable,SCRIPTS/"pull.py",base,ident,dest,env=env)
            self.assertFalse(part.exists())
            self.assertEqual(dest.read_bytes(),request(path,reader)[1])
        finally:
            process.terminate()
            process.wait(timeout=10)
        self.assertEqual(process.returncode,0)


if __name__=="__main__":
    unittest.main()
