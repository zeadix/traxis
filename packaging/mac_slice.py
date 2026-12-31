"""Fetch only the ARM executable from this workflow run for a Universal bundle."""
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
from time import sleep
from zipfile import ZipFile


def get(path):
    return subprocess.check_output(
        ["gh", "api", "--allow-escape-sequences", "repos/" + os.environ["GITHUB_REPOSITORY"] + "/" + path],
        timeout=90,
    )


def restore(run_id, source, dest, fetch=get, wait=sleep):
    if not re.fullmatch(r"[0-9a-f]{40}", source) or not re.fullmatch(r"[1-9][0-9]*", run_id):
        raise ValueError("Invalid source or workflow run")
    if dest.exists() or dest.is_symlink():
        raise FileExistsError(dest)
    # ARM usually finishes first. Bound the extra wait if the hosted pool
    # is busy. Only an absent artifact permits a local cross-build.
    name = f"traxis-arm64-{source}"
    for attempt in range(7):
        result = json.loads(fetch(f"actions/runs/{run_id}/artifacts?name={name}"))
        if result["total_count"]:
            break
        if attempt == 6:
            print("ARM slice is still queued. Compile only that slice locally.")
            return False
        wait(10)
    item, = result["artifacts"]
    if (item["name"] != name or item["expired"] or type(item["id"]) is not int
            or str(item["workflow_run"]["id"]) != run_id
            or item["workflow_run"]["head_sha"] != source):
        raise ValueError("Unrelated ARM artifact")
    blob = fetch(f"actions/artifacts/{item['id']}/zip")
    if item["digest"] != "sha256:" + sha256(blob).hexdigest():
        raise ValueError("ARM artifact digest mismatch")
    with ZipFile(BytesIO(blob)) as archive:
        entry, = archive.infolist()
        if entry.filename != "xvdata-desktop" or not 0 < entry.file_size <= 256 * 1024**2:
            raise ValueError("Unexpected ARM executable")
        binary = archive.read(entry)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with dest.open("xb") as output:
        output.write(binary)
    dest.chmod(0o755)
    print("Verified ARM executable", item["id"])
    return True


if __name__ == "__main__":
    # Never let a previous target/ cache hit substitute for a verified download.
    path = Path(os.environ["RUNNER_TEMP"]) / "verified-arm64" / "xvdata-desktop"
    verified = restore(os.environ["GITHUB_RUN_ID"], os.environ["BUILD_SOURCE"], path)
    with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as env:
        print("TRAXIS_VERIFIED_ARM64=" + (str(path) if verified else ""), file=env)
