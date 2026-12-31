"""Offline fixtures only. No GitHub API, repositories, secrets or cloud resources."""
from contextlib import redirect_stdout
from hashlib import sha256
from io import StringIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import main, TestCase
from unittest.mock import patch

import recover
import release_guard as guard


TAG = "v1.2.3"
SHA = "a" * 40
REPO = {"full_name": guard.REPO, "id": 1}


def info(workflow):
    return {"repository": REPO, "head_repository": REPO, "head_sha": SHA,
            "event": "push", "head_branch": "main", "path": workflow,
            "status": "completed", "conclusion": "success", "run_number": 2}


class GuardTests(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(tmp.name)
        env = dict(GITHUB_SHA=SHA, GITHUB_REF="refs/tags/" + TAG, GITHUB_REPOSITORY=guard.REPO,
                   GITHUB_EVENT_NAME="push", GITHUB_OUTPUT="output", RELEASE_TAG=TAG)
        for ctx in [patch.dict(os.environ, env, clear=True),
                    patch.object(guard, "api", side_effect=self.api),
                    patch.object(guard, "run", return_value=SHA.encode()),
                    patch.object(guard, "download", side_effect=self.download),
                    patch.object(recover, "run", side_effect=AssertionError("External access")),
                    redirect_stdout(StringIO())]:
            ctx.__enter__()
            self.addCleanup(ctx.__exit__, None, None, None)
        self.tag = {"type": "commit", "sha": SHA}
        self.main = SHA
        self.runs = {name: dict(info(f".github/workflows/{name}.yml"), id=name) for name in guard.REQUIRED}
        self.jobs = {name: [dict(name=job, conclusion="success", run_attempt=1, id=1,
                                 steps=[dict(name=s, conclusion="success")
                                        for s in ("cargo test", "Desktop unit tests")]) for job in jobs]
                     for name, jobs in guard.REQUIRED.items()}
        self.release = {"tag_name": TAG, "id": 123, "draft": False, "prerelease": False,
                        "published_at": "2026-01-02", "assets": []}
        self.files = {}
        checksums = []
        for name in sorted(recover.products(TAG[1:]) | {"latest.json"}):
            digest = self.asset(name, name.encode())
            checksums.append(f"{digest}  {name}\n")
        self.asset("SHA256SUMS", "".join(checksums).encode())
        self.receipt = guard.receipt(self.release, SHA)[0]
        self.artifact = dict(expired=False, workflow_run={"id": 11}, name=self.receipt,
                             created_at="2026-01-01")
        self.release_run = dict(info(guard.WORKFLOW), head_branch=TAG)

    def asset(self, name, contents):
        digest = sha256(contents).hexdigest()
        key = len(self.files) + 1
        self.files[key] = contents
        self.release["assets"].append(dict(name=name, size=len(contents), id=key,
                                           state="uploaded", digest="sha256:" + digest))
        return digest

    def api(self, endpoint):
        if endpoint == "git/ref/tags/" + TAG:
            return {"object": self.tag}
        if endpoint == "git/ref/heads/main":
            return {"object": {"sha": self.main}}
        if endpoint == "git/tags/" + "b" * 40:
            return {"object": dict(type="commit", sha=SHA)}
        if endpoint.startswith("actions/workflows/"):
            name = endpoint.split("/")[2].split(".")[0]
            self.assertIn("event=push&branch=main&head_sha=" + SHA, endpoint)
            entries = [self.runs[name], dict(info(f".github/workflows/{name}.yml"), run_number=1)]
            return dict(total_count=2, workflow_runs=entries)
        if endpoint.startswith("actions/runs/") and "/jobs?" in endpoint:
            entries = self.jobs[endpoint.split("/")[2]]
            return dict(total_count=len(entries), jobs=entries)
        if endpoint.startswith("releases?"):
            return [self.release] if self.release else []
        if endpoint.startswith("actions/artifacts?"):
            return {"artifacts": [self.artifact]}
        if endpoint == "actions/runs/11":
            return self.release_run
        self.fail(endpoint)

    def download(self, key, path):
        path.write_bytes(self.files[key])

    def test_only_same_commit_on_main_including_annotated_tag(self):
        self.release = None
        self.tag = dict(type="tag", sha="b" * 40)
        guard.guard("prepare")
        self.assertIn("state=new", Path("output").read_text())
        self.tag = dict(type="commit", sha="b" * 40)
        with self.assertRaises(ValueError):
            guard.guard("prepare")
        self.tag["sha"] = SHA
        self.main = "c" * 40
        with self.assertRaises(ValueError):
            guard.guard("prepare")
        self.main = SHA
        os.environ.update(GITHUB_REF="refs/heads/main", GITHUB_EVENT_NAME="workflow_dispatch")
        with self.assertRaises(ValueError):
            guard.guard("prepare")

    def test_latest_main_push_and_every_mandatory_job_required(self):
        for name in guard.REQUIRED:
            for key, value in [("conclusion", "failure"), ("status", "queued"),
                               ("head_branch", "develop"), ("head_sha", "d" * 40),
                               ("event", "pull_request"), ("head_repository", {"id": 2})]:
                with patch.dict(self.runs[name], {key: value}), self.assertRaises(ValueError):
                    guard.guard("prepare")
            with patch.dict(self.jobs[name][0], {"conclusion": "skipped"}), self.assertRaises(ValueError):
                guard.guard("prepare")
            with patch.dict(self.jobs, {name: self.jobs[name][1:]}), self.assertRaises(ValueError):
                guard.guard("prepare")

    def test_both_macos_suites_must_pass_on_the_same_runner(self):
        mac = next(job for job in self.jobs["rust"] if job["name"] == guard.MAC_JOB)
        for step in mac["steps"]:
            with patch.dict(step, conclusion="skipped"), self.assertRaises(ValueError):
                guard.guard("prepare")
        with patch.dict(mac, steps=[]), self.assertRaises(ValueError):
            guard.guard("prepare")

    def test_uses_newest_attempt_per_job_after_partial_retries(self):
        jobs = self.jobs["web"]
        jobs[0]["conclusion"] = "failure"
        jobs.append(dict(jobs[0], run_attempt=2, conclusion="success"))
        guard.guard("prepare")
        jobs.insert(0, dict(jobs[0], run_attempt=3, conclusion="failure"))
        with self.assertRaises(ValueError):
            guard.guard("prepare")

    def test_published_recovery_skips_builds_and_rejects_artifact_reuse(self):
        os.environ.update(GITHUB_REF="refs/heads/main", GITHUB_EVENT_NAME="workflow_dispatch",
                          RELEASE_STATE="published")
        guard.guard("prepare")
        recover.plan()
        self.assertEqual(Path("output").read_text(), "state=published\ndesktop=[]\nreuse={}\n")
        os.environ.update(REUSE_RUNS="123")
        with self.assertRaises(ValueError):
            recover.plan()
        os.environ.update(PREPARED_STATE="published")
        self.release["draft"] = True
        with self.assertRaises(ValueError):
            guard.guard("publish")

    def test_native_mac_jobs_still_cover_three_independent_products(self):
        targets = recover.targets["desktop"]
        jobs = recover.schedule(targets)
        self.assertEqual(len(jobs), 6)
        self.assertEqual([v["platform"] for v in jobs if v.get("share_arm")], ["darwin-aarch64"])
        self.assertEqual([v["platform"] for v in jobs if v.get("universal")], ["darwin-x86_64"])
        self.assertEqual(sum(v["os"] == "macos-latest" for v in jobs), 1)
        self.assertEqual(len(recover.products("0.3.2")), 32)
        for item in targets:
            self.assertEqual(recover.schedule([item]), [item])
            self.assertNotIn("job", item)
        # Only consume paired artifacts after the complete job succeeded.
        os.environ.update(RELEASE_STATE="draft", REUSE_RUNS="123", RECOVERY_TAG=TAG)
        names = ["xvdata-desktop-darwin-" + arch for arch in ("x86_64", "universal")]
        assets = {name: [index, "a"*64] for index, name in enumerate(names, 1)}
        with patch.object(recover, "run", return_value=SHA.encode()), patch.object(
                recover, "checked_artifacts", return_value=({recover.PAIRED_MAC: 1}, assets)):
            recover.plan()
        output = dict(line.split("=", 1) for line in Path("output").read_text().splitlines())
        self.assertEqual(json.loads(output["reuse"]), assets)
        self.assertEqual(len(json.loads(output["desktop"])), 5)

    def test_platform_selection_is_only_available_for_unpublished_rehearsal(self):
        os.environ.update(GITHUB_EVENT_NAME="workflow_dispatch", PREFLIGHT_PLATFORM="windows-x86_64")
        recover.plan()
        line = next(line for line in Path("output").read_text().splitlines()
                    if line.startswith("desktop="))
        self.assertEqual([target["platform"] for target in json.loads(line[8:])], ["windows-x86_64"])
        for overrides in ({"RELEASE_STATE": "draft"}, {"GITHUB_EVENT_NAME": "push"},
                          {"RECOVERY_TAG": "v0.3.0"}, {"PREFLIGHT_PLATFORM": "unknown"}):
            with patch.dict(os.environ, overrides), self.assertRaises(ValueError):
                recover.plan()

    def test_draft_receipt_matches_exact_published_attachment_ids(self):
        with patch.dict(self.release, draft=True, published_at=None), TemporaryDirectory() as work:
            root = Path(work)
            self.assertEqual(self.receipt, guard.receipt(self.release, SHA)[0])
            guard.verify_files(guard.receipt(self.release, SHA)[1], root / "dist", True)
        guard.guard("fetch")
        self.assertEqual(len(list(Path("dist").iterdir())), 34)
        os.environ["VERIFIED_RECEIPT"] = self.receipt
        guard.guard("confirm")
        self.release["assets"][0]["id"] += 1000
        with self.assertRaises(ValueError):
            guard.guard("confirm")

    def test_requires_original_prepublication_receipt_or_immutable_release(self):
        for values in [{"expired": True}, {"created_at": "2026-01-03"}, {"name": "replacement"}]:
            with patch.dict(self.artifact, values), self.assertRaisesRegex(ValueError, "immutable"):
                guard.guard("fetch")
        self.release_run.update(head_sha="e" * 40)
        with self.assertRaisesRegex(ValueError, "immutable"):
            guard.guard("fetch")
        self.release.update(immutable=True)
        guard.guard("fetch")

    def test_rejects_missing_or_unexpected_assets_and_changed_bytes(self):
        with patch.dict(self.release, assets=self.release["assets"][:-1]), self.assertRaises(ValueError):
            guard.guard("fetch")
        with patch.dict(self.release["assets"][0], name="../wrong"), self.assertRaises(ValueError):
            guard.guard("fetch")
        self.files[1] = b"!" * len(self.files[1])
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            guard.guard("fetch")

    def test_rejects_valid_github_digest_but_incomplete_checksum_manifest(self):
        self.release["assets"].pop()
        self.asset("SHA256SUMS", b"empty\n")
        self.release.update(immutable=True)
        with self.assertRaisesRegex(ValueError, "invalid SHA256SUMS"):
            guard.guard("fetch")


if __name__ == "__main__":
    main()
