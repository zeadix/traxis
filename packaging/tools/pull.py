#!/usr/bin/env python3
"""Resume an immutable device recording after an interrupted transfer."""
import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess
import urllib.parse
import urllib.request
import zipfile


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("device", help="HTTPS origin or http://127.0.0.1:9121")
    p.add_argument("recording", help="recording ID from the device history")
    p.add_argument("destination", type=Path)
    p.add_argument("--cli", default=os.environ.get("TRAXIS_CLI"))
    a = p.parse_args()
    url = urllib.parse.urlsplit(a.device)
    if (not url.hostname or url.username is not None or url.query or url.fragment or
            not (url.scheme=="https" or url.scheme=="http" and url.hostname in ("127.0.0.1","localhost","::1"))):
        p.error("use HTTPS or localhost without user info, parameters or fragment")
    if not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}", a.recording):
        p.error("invalid recording ID")
    token = os.environ.get("TRAXIS_READ_TOKEN") or os.environ.get("TRAXIS_AGENT_TOKEN")
    if not token:
        p.error("set TRAXIS_READ_TOKEN")
    dest = a.destination
    part = dest.with_name(dest.name+"."+a.recording+".partial.xvp")
    if dest.exists() or dest.is_symlink() or part.is_symlink():
        p.error("choose a new destination")
    headers = {"Authorization":"Bearer "+token}
    opener = urllib.request.build_opener(NoRedirect)
    endpoint = a.device.rstrip("/")+"/v1/files/"+a.recording+"/download"
    with opener.open(urllib.request.Request(endpoint,headers=headers,method="HEAD"),timeout=180) as r:
        size = int(r.headers["Content-Length"])
    offset = part.stat().st_size if part.exists() else 0
    if offset < size:
        headers["Range"] = f"bytes={offset}-"
        with opener.open(urllib.request.Request(endpoint,headers=headers),timeout=180) as r:
            if r.status != 206 or r.headers.get("Content-Range") != f"bytes {offset}-{size-1}/{size}":
                raise IOError("server did not confirm the requested range")
            with part.open("ab" if offset else "wb") as f:
                shutil.copyfileobj(r,f,1024*1024)
    if part.stat().st_size != size:
        raise IOError("incomplete recording")
    with zipfile.ZipFile(part) as bundle:
        if any(i.compress_type!=zipfile.ZIP_STORED for i in bundle.infolist()) or bundle.testzip():
            raise IOError("invalid recording")
    bundled = Path(__file__).resolve().parents[1]/("xvdata.exe" if os.name=="nt" else "xvdata")
    subprocess.run([a.cli or (str(bundled) if bundled.is_file() else "xvdata"), "validate", part], check=True)
    os.link(part,dest)
    part.unlink()


if __name__=="__main__":
    main()
