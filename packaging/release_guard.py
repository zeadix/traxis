"""Read-only checks before building, publishing and promoting a desktop release."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys

from recover import api, products, run

REPO = "zeadix/traxis"
WORKFLOW = ".github/workflows/release.yml"
MAC_JOB = "test (macos-15-intel)"
REQUIRED = {
    "web": {"typecheck + gates + build", "traxis Pages preview and tutorial links",
            "文档站（生成物一致 + 构建）", *(f"e2e（公开样例）{n}" for n in range(1, 9))},
    "rust": {"Linux desktop preflight", "fmt + clippy", "format conformance vectors", "wasm32 check",
             "cargo deny（许可证、安全公告、来源）",
             *(f"{job} ({os_name}-latest)" for job in ("test", "desktop crate")
               for os_name in ("ubuntu", "windows")), MAC_JOB},
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def output(key, value):
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf8") as out:
        print(f"{key}={value}", file=out)


def trusted(info, revision, workflow):
    return (info["repository"]["full_name"] == REPO
            and info["repository"]["id"] == info["head_repository"]["id"]
            and info["head_sha"] == revision and info["path"] == workflow)


def verify_ci(revision):
    for name, required in REQUIRED.items():
        data = api(f"actions/workflows/{name}.yml/runs?event=push&branch=main&head_sha={revision}&per_page=100")
        runs = data["workflow_runs"]
        require(len(runs) == data["total_count"] > 0, f"Missing or ambiguous main push CI: {name}")
        info = max(runs, key=lambda item: item["run_number"])
        require(trusted(info, revision, f".github/workflows/{name}.yml")
                and info["event"] == "push" and info["head_branch"] == "main"
                and info["status"] == "completed" and info["conclusion"] == "success",
                f"Latest {name} CI on main must succeed for {revision}")
        # Partial reruns leave successful shards in earlier attempts. Check each
        # job's newest result and never let an old pass mask a later failure.
        jobs = api(f"actions/runs/{info['id']}/jobs?filter=all&per_page=100")
        latest = {}
        for job in sorted(jobs["jobs"], key=lambda j: (j["run_attempt"], j["id"])):
            latest[job["name"]] = job
        require(len(jobs["jobs"]) == jobs["total_count"] and required <= latest.keys()
                and all(job["conclusion"] == "success" for job in latest.values()),
                f"Missing, skipped or unsuccessful {name} jobs")
        if name == "rust":
            passed = {step["name"] for step in latest[MAC_JOB].get("steps", [])
                      if step["conclusion"] == "success"}
            require({"cargo test", "Desktop unit tests"} <= passed,
                    "Missing successful macOS workspace or desktop suite")
        print(f"Verified {name} run {info['id']} on main at {revision}")


def verify_source(tag, revision):
    require(os.environ["GITHUB_REPOSITORY"] == REPO, "Unexpected repository")
    require(re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?", tag), "Invalid release tag")
    require(re.fullmatch(r"[0-9a-f]{40}", revision), "Invalid revision")
    event, ref = os.environ["GITHUB_EVENT_NAME"], os.environ["GITHUB_REF"]
    require((event == "push" and ref == "refs/tags/" + tag)
            or (event == "workflow_dispatch" and ref == "refs/heads/main" and "-" not in tag),
            "Release must originate from the tag push or a stable recovery on main")
    target = api("git/ref/tags/" + tag)["object"]
    event_sha = target["sha"] if event == "push" else revision
    if target["type"] == "tag":
        target = api("git/tags/" + target["sha"])["object"]
    require(target["type"] == "commit" and target["sha"] == revision
            and os.environ["GITHUB_SHA"] in (revision, event_sha)
            and api("git/ref/heads/main")["object"]["sha"] == revision,
            "Tag, event, checkout and current main must identify the same commit")
    verify_ci(revision)


def release_for(tag):
    # Include drafts. An API failure must never be mistaken for a missing release.
    page = 1
    while True:
        data = api(f"releases?per_page=100&page={page}")
        for item in data:
            if item["tag_name"] == tag:
                return item
        if len(data) < 100:
            return None
        page += 1


def receipt(release, revision):
    """Bind the pre-publication Actions artifact name to immutable asset IDs and bytes."""
    tag = release["tag_name"]
    expected = products(tag[1:]) | {"latest.json", "SHA256SUMS"}
    entries = {}
    for asset in release["assets"]:
        name = asset["name"]
        require(name in expected and name not in entries and asset["state"] == "uploaded"
                and type(asset["id"]) is int and asset["size"] > 0
                and re.fullmatch(r"sha256:[0-9a-f]{64}", asset.get("digest") or ""),
                "Invalid release asset " + name)
        entries[name] = (asset["id"], asset["size"], asset["digest"][7:])
    require(set(entries) == expected, "Incomplete desktop release")
    data = json.dumps([REPO, tag, revision, release["id"], entries], sort_keys=True).encode()
    return "traxis-receipt-" + sha256(data).hexdigest(), entries


def has_receipt(name, release, revision):
    for item in api("actions/artifacts?per_page=100&name=" + name)["artifacts"]:
        if (item["expired"] or item["name"] != name or
                (release["published_at"] and item["created_at"] > release["published_at"])):
            continue
        info = api(f"actions/runs/{item['workflow_run']['id']}")
        if (trusted(info, revision, WORKFLOW)
                and (info["event"], info["head_branch"]) in {
                    ("push", release["tag_name"]), ("workflow_dispatch", "main")}):
            return True
    return False


def download(asset_id, path):
    with path.open("xb") as dest:
        subprocess.run(["gh", "api", "--allow-escape-sequences", "-H", "Accept: application/octet-stream",
                        f"repos/{REPO}/releases/assets/{asset_id}"], stdout=dest, timeout=600, check=True)


def verify_files(entries, dest, fetch):
    if fetch:
        dest.mkdir()
    for name, (asset_id, size, digest) in entries.items():
        path = dest / name
        if fetch:
            download(asset_id, path)
        require(path.is_file() and not path.is_symlink() and path.stat().st_size == size,
                "Invalid size or file type: " + name)
        checksum = sha256()
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                checksum.update(chunk)
        require(checksum.hexdigest() == digest, "GitHub digest mismatch: " + name)
    require({path.name for path in dest.iterdir()} == set(entries), "Unexpected release files")
    lines = (dest / "SHA256SUMS").read_text().splitlines()
    expected = [f"{digest}  {name}" for name, (_, _, digest) in entries.items() if name != "SHA256SUMS"]
    require(sorted(lines) == sorted(expected), "Incomplete or invalid SHA256SUMS")


def guard(mode):
    tag = os.environ["RELEASE_TAG"]
    revision = run("git", "rev-parse", "HEAD").decode().strip()
    verify_source(tag, revision)
    release = release_for(tag)
    state = "new" if not release else "draft" if release["draft"] else "published"
    if state == "new":
        require(mode == "prepare" and os.environ["GITHUB_EVENT_NAME"] == "push", "Existing release required")
    if state == "published":
        require(release["published_at"] and not release["prerelease"] and "-" not in tag,
                "Only stable published releases can resume")
    if mode in {"prepare", "publish"}:
        require(not (mode == "publish" and os.environ.get("PREPARED_STATE") == "published"
                     and state != "published"), "Published release can never return to a draft")
        output("state", state)
        return
    require((mode == "seal" and state == "draft") or
            (mode in {"fetch", "confirm"} and state == "published"), "Invalid release transition")
    name, entries = receipt(release, revision)
    if mode == "confirm":
        require(name == os.environ["VERIFIED_RECEIPT"], "Release changed during verification")
        return
    if mode == "fetch":
        require(release.get("immutable") is True or has_receipt(name, release, revision),
                "Recovery requires an immutable GitHub Release or its original Actions receipt")
    verify_files(entries, Path("dist"), mode == "fetch")
    output("receipt", name)
    if mode == "seal":
        output("create", str(not has_receipt(name, release, revision)).lower())


if __name__ == "__main__":
    guard(sys.argv[1])
