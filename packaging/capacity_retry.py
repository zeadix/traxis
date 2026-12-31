"""Retry only jobs which the hosted macOS pool could not start."""
import json
import os
from pathlib import Path
import re
import subprocess
from recover import PAIRED_MAC

REPO = "zeadix/traxis"
LIMIT = 6


def api(path, *, post=False):
    args = ["gh", "api", f"repos/{REPO}/{path}"]
    if post:
        args += ["--method", "POST"]
    raw = subprocess.check_output(args, timeout=45)
    return json.loads(raw) if raw else None


def recover(event, call=api):
    if event["repository"]["full_name"] != REPO:
        return
    run = call(f"actions/runs/{int(event['workflow_run']['id'])}")
    attempt = run["run_attempt"]
    if (run["event"] != "push" or run["status"] != "completed"
            or run["conclusion"] != "failure" or attempt >= LIMIT
            or attempt != event["workflow_run"]["run_attempt"]
            or run["head_repository"]["id"] != event["repository"]["id"]):
        return
    ref = run["head_branch"]
    if run["path"] == ".github/workflows/rust.yml" and ref in ("main", "develop"):
        names = {"test (macos-latest)", "desktop crate (macos-latest)"}
        branch = ref
    elif run["path"] == ".github/workflows/release.yml" and re.fullmatch(r"v\d+\.\d+\.\d+", ref):
        names = {"Desktop darwin-universal", "Desktop darwin-aarch64", "Desktop darwin-x86_64", PAIRED_MAC}
        branch = "main"
        tag = call(f"git/ref/tags/{ref}")["object"]
        if tag["type"] == "tag":
            tag = call(f"git/tags/{tag['sha']}")["object"]
        if tag["type"] != "commit" or tag["sha"] != run["head_sha"]:
            return
    else:
        return
    data = call(f"actions/runs/{run['id']}/attempts/{attempt}/jobs?per_page=100")
    if data["total_count"] != len(data["jobs"]):
        return
    failed = [j for j in data["jobs"] if j["conclusion"] not in ("success", "skipped")]
    if not failed:
        return
    for job in failed:
        if (job["name"] not in names or job["conclusion"] != "cancelled"
                or job["steps"] or job.get("runner_name")):
            return
        notes = call(f"check-runs/{job['id']}/annotations")
        if not any("not acquired by Runner of type hosted" in a["message"] for a in notes):
            return
    if call(f"git/ref/heads/{branch}")["object"]["sha"] != run["head_sha"]:
        return
    # Retry one job only. Multiple cancelled jobs need a human decision as
    # GitHub's rerun-failed-jobs can omit cancelled matrix entries.
    if len(failed) == 1:
        print(f"Retrying unassigned job {failed[0]['id']} after attempt {attempt}")
        call(f"actions/jobs/{failed[0]['id']}/rerun", post=True)


if __name__ == "__main__":
    recover(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()))
