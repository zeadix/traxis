#!/usr/bin/env python3
"""Resume an immutable device recording after an interrupted transfer."""
import argparse
from hashlib import sha256
import json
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


def version(response):
    headers = response.headers
    lengths, tags = headers.get_all("Content-Length", []), headers.get_all("ETag", [])
    if (len(lengths) != 1 or not re.fullmatch(r"[1-9][0-9]{0,18}", lengths[0]) or
            len(tags) != 1 or not re.fullmatch(r'"[!#-~]{1,256}"', tags[0]) or
            headers.get("Transfer-Encoding") or
            headers.get_all("Content-Encoding", ["identity"]) != ["identity"]):
        raise IOError("expected a strong ETag and a single unencoded recording length")
    return int(lengths[0]), tags[0]


def transfer(opener, endpoint, headers, part, marker):
    req = urllib.request.Request(endpoint, headers=headers, method="HEAD")
    with opener.open(req, timeout=180) as r:
        if r.status != 200:
            raise IOError("server did not confirm recording metadata")
        size, etag = version(r)

    # Persist the identity before any response bytes. Never guess the version of
    # an orphaned partial download, including a complete one awaiting validation.
    identity = json.dumps(dict(source=sha256(endpoint.encode()).hexdigest(),
                               size=size, etag=etag), sort_keys=True).encode()
    if marker.exists():
        if marker.stat().st_size != len(identity) or marker.read_bytes() != identity:
            raise IOError("recording changed; choose a new destination")
    elif part.exists():
        raise IOError("partial recording has no version marker; choose a new destination")
    else:
        with marker.open("xb") as f:
            f.write(identity)
            f.flush()
            os.fsync(f.fileno())

    with part.open("r+b" if part.exists() else "x+b") as f:
        offset = f.seek(0, os.SEEK_END)
        if offset > size:
            raise IOError("partial recording exceeds the confirmed length")
        if offset == size:
            return
        req = urllib.request.Request(endpoint, headers={
            **headers, "Range": f"bytes={offset}-", "If-Match": etag})
        with opener.open(req, timeout=180) as r:
            if (r.status != 206 or version(r) != (size-offset, etag) or
                    r.headers.get_all("Content-Range") != [f"bytes {offset}-{size-1}/{size}"]):
                raise IOError("server did not confirm the requested version and range")
            shutil.copyfileobj(r, f, 1024*1024)
        if f.tell() != size:
            raise IOError("incomplete recording; run the same command to resume")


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
    marker = part.with_name(part.name+".resume")
    if (dest.exists() or dest.is_symlink() or any(
            f.is_symlink() or f.exists() and (not f.is_file() or f.stat().st_nlink != 1)
            for f in (part, marker))):
        p.error("choose a new destination")
    headers = {"Authorization":"Bearer "+token, "Accept-Encoding":"identity"}
    endpoint = a.device.rstrip("/")+"/v1/files/"+a.recording+"/download"
    transfer(urllib.request.build_opener(NoRedirect), endpoint, headers, part, marker)
    with zipfile.ZipFile(part) as bundle:
        if any(i.compress_type!=zipfile.ZIP_STORED for i in bundle.infolist()) or bundle.testzip():
            raise IOError("invalid recording")
    bundled = Path(__file__).resolve().parents[1]/("xvdata.exe" if os.name=="nt" else "xvdata")
    subprocess.run([a.cli or (str(bundled) if bundled.is_file() else "xvdata"), "validate", part], check=True)
    os.link(part,dest)
    part.unlink()
    marker.unlink()


if __name__=="__main__":
    main()
