"""Audit all reachable and staged blobs before publishing a Traxis source tree."""
import base64
from io import BytesIO
from pathlib import Path
import re
import subprocess
import zipfile
import gzip

def git(*args):
    return subprocess.check_output(["git", *args])

paths = {}
for row in git("ls-files", "-s", "-z").decode().strip("\0").split("\0"):
    if row:
        oid, name = row.split()[1], row.split("\t",1)[1]
        paths.setdefault(oid,set()).add(name)
if git("rev-list","--all").strip():
    for line in git("rev-list","--objects","--all").decode().splitlines():
        oid, _, path = line.partition(" ")
        if path:
            paths.setdefault(oid,set()).add(path)
    for revision in git("rev-list","--all").decode().splitlines():
        for item in git("ls-tree","-rz",revision).decode().strip("\0").split("\0"):
            if item:
                paths.setdefault(item.split()[2],set()).add(item.split("\t",1)[1])
bad = set()
magic = (bytes.fromhex("894d434150300d0a"),b"XVPAK002",b"XVIDX002",b"XVBLK002")
def inspect(name, content, level=0):
    if level>4 or re.search(r"(?i)(?:\.(xvp|mcap|bag|db3)(?:\.|/|$)|/index\.bin$|/tracks/[^/]+\.bin$|(^|/)(\.dev-samples|\.wrangler|\.env|\.git)(/|$))",name):
        bad.add(name)
    if content.startswith((b"version https://git-lfs.github.com/spec/",*magic)):
        bad.add(name)
    if re.search(rb"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|gh[pousr]_[a-zA-Z0-9]{36}|github_pat_[A-Za-z0-9_]{76,}|AKIA[A-Z0-9]{16}|/home/[a-zA-Z0-9_-]+/\.cargo/|mcapWriter_[a-zA-Z]+_record_[0-9]+",content):
        bad.add(name)
    if content.startswith(b"PK\x03\x04"):
        with zipfile.ZipFile(BytesIO(content)) as z:
            for entry in z.namelist():
                inspect(name+"/"+entry,z.read(entry),level+1)
    elif content.startswith(b"\x1f\x8b"):
        inspect(name+".raw",gzip.decompress(content),level+1)
    elif content.startswith((b"\x28\xb5\x2f\xfd",b"\xfd7zXZ",b"7z\xbc\xaf",b"BZh")):
        bad.add(name)
    elif not name.endswith(".wasm"):
        for sig in magic:
            if sig in content and b"\0" in content or base64.b64encode(sig).rstrip(b'=')[:9] in content:
                bad.add(name)
proc=subprocess.Popen(['git','cat-file','--batch'],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
for oid,names in paths.items():
    proc.stdin.write(oid.encode()+b'\n')
    proc.stdin.flush()
    _,kind,size=proc.stdout.readline().split()
    data=proc.stdout.read(int(size))
    assert proc.stdout.read(1)==b'\n'
    if kind==b'blob':
        for name in names:
            inspect(name,data)
proc.stdin.close()
assert proc.wait()==0
print('Inspected',len(paths),'objects and',len(bad),'flagged paths')
for name in sorted(bad):print(name)
raise SystemExit(bool(bad))
