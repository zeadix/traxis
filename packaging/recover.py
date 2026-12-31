"""Reuse only complete, verified build jobs for the exact same release tag."""
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from zipfile import ZipFile

targets = json.loads(Path(__file__).with_name("targets.json").read_text())
PAIRED_MAC = "Desktop darwin-x86_64 + darwin-universal"


def schedule(builds):
    """Run Intel and ARM natively in parallel. Bundle Universal on the Intel host."""
    if not {"darwin-x86_64", "darwin-aarch64", "darwin-universal"} <= {v["platform"] for v in builds}:
        return builds  # Single-platform rehearsals and partial draft recovery.
    rows = []
    for item in builds:
        if item["platform"] == "darwin-universal":
            continue
        if item["platform"] == "darwin-x86_64":
            item = dict(item, universal=True, job=PAIRED_MAC)
        elif item["platform"] == "darwin-aarch64":
            item = dict(item, share_arm=True)
        rows.append(item)
    return rows


def run(*args):
    return subprocess.check_output(args, timeout=240)


def api(endpoint):
    return json.loads(run("gh", "api", "repos/" + os.environ["GITHUB_REPOSITORY"] + "/" + endpoint))


def checked_artifacts(run_id, tag, revision):
    if not re.fullmatch(r"[1-9][0-9]+", run_id):
        raise ValueError("Expected a numeric run ID")
    path = "actions/runs/" + run_id
    info = api(path)
    if (info["path"] != ".github/workflows/release.yml"
            or info["repository"]["full_name"] != os.environ["GITHUB_REPOSITORY"]
            or info["head_repository"]["id"] != info["repository"]["id"]
            or info["event"] not in ("workflow_dispatch", "push")):
        raise ValueError("Unexpected release workflow")
    if info["event"] == "push":
        if info["head_sha"] != revision or info["head_branch"] != tag:
            raise ValueError("Wrong release tag")
    else:
        if info["head_branch"] != "main" or info["head_sha"] != revision:
            raise ValueError("Recovery must originate on main")
    jobs = api(path + "/jobs?per_page=100")["jobs"]
    passed = {j["name"]: j["id"] for j in jobs if j["conclusion"] == "success"}
    prep = passed["版本核对、发布说明、草稿"]
    endpoint = f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/jobs/{prep}/logs"
    logs = run("gh", "api", "--allow-escape-sequences", endpoint).decode("utf-8", "replace")
    logs = re.sub(r"\x1b\[[0-9;]*[mK]", "", logs)
    if not re.search(r"(?m)Z " + revision + r"\s*$", logs) or not re.search(
            r"(?m)RELEASE_TAG: " + re.escape(tag) + r"\s*$", logs):
        raise ValueError("Cannot prove exact application source for run " + run_id)
    available = {}
    for item in api(path + "/artifacts?per_page=100")["artifacts"]:
        if (not item["expired"] and item["workflow_run"]["head_sha"] == info["head_sha"]
                and re.fullmatch(r"sha256:[a-f0-9]{64}", item.get("digest") or "")):
            available[item["name"]] = [item["id"], item["digest"][7:]]
    return passed, available


def plan():
    state = os.environ.get("RELEASE_STATE")
    published = state == "published"
    tag = os.environ.get("RECOVERY_TAG", "")
    runs = os.environ.get("REUSE_RUNS", "")
    builds = targets["desktop"]
    platform = os.environ.get("PREFLIGHT_PLATFORM", "")
    if platform:
        if state or tag or runs or os.environ.get("GITHUB_EVENT_NAME") != "workflow_dispatch":
            raise ValueError("Platform selection requires an unpublished build rehearsal")
        builds = [item for item in builds if item["platform"] == platform]
        if not builds:
            raise ValueError("Unrecognized desktop preflight platform")
    selected = {}
    if runs:
        if published:
            raise ValueError("Published releases cannot reuse build jobs")
        if not re.fullmatch(r"v\d+\.\d+\.\d+", tag) or tag != os.environ["RELEASE_TAG"]:
            raise ValueError("Only stable draft recovery can reuse assets")
        revision = run("git", "rev-parse", "HEAD").decode().strip()
        for previous in runs.split(","):
            passed, available = checked_artifacts(previous, tag, revision)
            for item in targets["desktop"]:
                name = "xvdata-desktop-" + item["platform"]
                paired = item["platform"] in ("darwin-universal", "darwin-x86_64") and PAIRED_MAC in passed
                if (paired or "Desktop " + item["platform"] in passed) and name in available:
                    selected.setdefault(name, available[name])
    values = {
        "desktop": [] if published else schedule([v for v in builds if "xvdata-desktop-" + v["platform"] not in selected]),
        "reuse": selected,
    }
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        for key, value in values.items():
            line = value if isinstance(value, str) else json.dumps(value, separators=(",", ":"))
            print(f"{key}={line}", file=out)
    print("Verified previous builds", sorted(selected))


def restore():
    dest = Path("dist")
    dest.mkdir(exist_ok=True)
    for name, (artifact, digest) in json.loads(os.environ["REUSE"]).items():
        if not re.fullmatch(r"xvdata-desktop-[\w-]+", name) or type(artifact) is not int:
            raise ValueError(name)
        endpoint = f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/artifacts/{artifact}/zip"
        archive = run("gh", "api", "--allow-escape-sequences", endpoint)
        if sha256(archive).hexdigest() != digest:
            raise ValueError("Digest mismatch for " + name)
        with ZipFile(BytesIO(archive)) as z:
            for member in z.namelist():
                if not re.fullmatch(r"[a-zA-Z0-9][\w.+-]*", member):
                    raise ValueError("Unexpected archive entry " + member)
                with (dest / member).open("xb") as output:
                    output.write(z.read(member))
        print("Verified", name)


def products(version):
    expected = set()
    for item in targets["desktop"]:
        prefix = "traxis-desktop-" + item["platform"] + "-" + version + "."
        for fmt in item["formats"].split(","):
            ext = {"app": "app.tar.gz", "nsis": "exe", "appimage": "AppImage"}.get(fmt, fmt)
            expected.add(prefix + ext)
            if fmt != "dmg":
                expected.add(prefix + ext + ".sig")
        if not item["platform"].startswith("linux"):
            expected.add(prefix + "portable.zip")
    return expected


def verify():
    expected = products(os.environ["RELEASE_TAG"][1:])
    root = Path("dist")
    actual = {f.name for f in root.iterdir()}
    if actual != expected:
        raise ValueError("Unexpected or missing release files: " + str(sorted(actual ^ expected)))
    for f in root.iterdir():
        if not f.is_file() or f.is_symlink() or not f.stat().st_size:
            raise ValueError("Invalid " + f.name)
    print("Validated desktop-only matrix", len(expected), "files")


if __name__ == "__main__":
    {"plan": plan, "restore": restore, "verify": verify}[sys.argv[1]]()
