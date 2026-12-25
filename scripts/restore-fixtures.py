"""Restore the pinned synthetic test corpus without overwriting local recordings."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import subprocess
from zipfile import ZipFile

root = Path(__file__).resolve().parents[1]
lock = json.loads((root / "scripts/fixtures.lock.json").read_text())
digest = lock["sha256"]
data = subprocess.check_output([
    "curl", "--fail", "--silent", "--show-error", "--retry", "4", "--max-time", "180",
    "--max-filesize", "33554432", "https://traxis.zeadix.com/tests/" + digest + ".zip"
])
if sha256(data).hexdigest() != digest:
    raise ValueError("Unexpected fixture archive digest")
pending = {}
with ZipFile(BytesIO(data)) as archive:
    if sorted(archive.namelist()) != sorted(lock["files"]):
        raise ValueError("Unexpected archive contents")
    for name, expected in lock["files"].items():
        path = root / name
        if path.resolve() != path or root not in path.parents or not name.startswith((
            "apps/web/public/samples/", "apps/web/public/ros-samples/", "format/golden/",
            "format/conformance/gen2/", "tests/synth/fixtures/"
        )) and name != "apps/web/public/convert-fixture.mcap":
            raise ValueError(name)
        content = archive.read(name)
        if sha256(content).hexdigest() != expected:
            raise ValueError(name)
        if path.exists():
            if path.read_bytes() != content:
                raise FileExistsError("Refusing to replace local file " + name)
        else:
            pending[path] = content
for path, content in pending.items():
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as output:
        output.write(content)
print("Verified", len(lock["files"]), "files. Restored", len(pending))
