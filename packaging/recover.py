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
        if info["head_branch"] != "main":
            raise ValueError("Recovery must originate on main")
        compare = api("compare/" + info["head_sha"] + "..." + os.environ["GITHUB_SHA"])
        if compare["status"] not in ("ahead", "identical"):
            raise ValueError("Recovery workflow is not part of the trusted history")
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
    tag = os.environ.get("RECOVERY_TAG", "")
    runs = os.environ.get("REUSE_RUNS", "")
    selected = {}
    web = ""
    sdk = ""
    if runs:
        if not re.fullmatch(r"v\d+\.\d+\.\d+", tag) or tag != os.environ["RELEASE_TAG"]:
            raise ValueError("Only stable draft recovery can reuse assets")
        revision = run("git", "rev-parse", "HEAD").decode().strip()
        for previous in runs.split(","):
            passed, available = checked_artifacts(previous, tag, revision)
            for group, label, field in (("desktop", "Desktop ", "platform"), ("cli", "CLI ", "target")):
                for item in targets[group]:
                    name = "xvdata-" + group + "-" + item[field]
                    if label + item[field] in passed and name in available:
                        selected.setdefault(name, available[name])
            if "sdk" in passed and "xvdata-sdk" in available and not sdk:
                sdk = previous
                selected["xvdata-sdk"] = available["xvdata-sdk"]
            if ("网页 dist + Docker 镜像" in passed and not web
                    and {"xvdata-web", "traxis-online", "tested-image"} <= available.keys()):
                web = previous
                selected["xvdata-web"] = available["xvdata-web"]
    values = {
        "cli": [v for v in targets["cli"] if "xvdata-cli-" + v["target"] not in selected],
        "desktop": [v for v in targets["desktop"] if "xvdata-desktop-" + v["platform"] not in selected],
        "web": web, "sdk": sdk, "reuse": selected,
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
        if not re.fullmatch(r"xvdata-[\w-]+", name) or type(artifact) is not int:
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


def verify():
    version = os.environ["RELEASE_TAG"][1:]
    root = Path("dist")
    expected = {"xvdata-web-" + version + ".tar.gz"}
    for item in targets["cli"]:
        target = item["target"]
        ext = ".zip" if "windows" in target else ".tar.gz"
        expected.add(f"xvdata-{version}-{target}{ext}")
    for arch in ("x86_64", "aarch64"):
        for ext in ("tar.gz", "deb"):
            expected.add(f"traxis-agent-{version}-linux-{arch}.{ext}")
    for item in targets["desktop"]:
        if not item["platform"].startswith("linux"):
            expected.add("traxis-desktop-" + item["platform"] + "-" + version + ".portable.zip")
    for name in expected:
        if not (root / name).is_file() or not (root / name).stat().st_size:
            raise ValueError("Missing " + name)
    if len(list(root.glob("*.whl"))) != 1:
        raise ValueError("Missing or duplicate SDK wheel")


if __name__ == "__main__":
    {"plan": plan, "restore": restore, "verify": verify}[sys.argv[1]]()
