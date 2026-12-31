from unittest import TestCase, main
from capacity_retry import recover, REPO, LIMIT


class CapacityTests(TestCase):
    def setUp(self):
        self.event = {"repository": {"id": 42, "full_name": REPO},
                      "workflow_run": {"id": 9, "run_attempt": 2}}
        self.run = dict(id=9, event="push", status="completed", conclusion="failure",
                        head_repository={"id": 42}, run_attempt=2, head_sha="abc",
                        head_branch="develop", path=".github/workflows/rust.yml")
        self.job = dict(name="test (macos-15-intel)", conclusion="cancelled", id=18, steps=[])
        self.calls = []
        self.data = {"actions/runs/9": self.run,
                     "actions/runs/9/attempts/2/jobs?per_page=100":
                         dict(total_count=2, jobs=[self.job, dict(conclusion="skipped")]),
                     "check-runs/18/annotations": [dict(message="not acquired by Runner of type hosted")],
                     "git/ref/heads/develop": {"object": {"sha": "abc"}},
                     "git/ref/heads/main": {"object": {"sha": "abc"}},
                     "git/ref/tags/v0.2.4": {"object": {"type": "tag", "sha": "def"}},
                     "git/tags/def": {"object": {"type": "commit", "sha": "abc"}}}

    def check(self, retry=False):
        def api(path, post=False):
            if post:
                self.calls.append(path)
            else:
                return self.data[path]
        self.calls.clear()
        recover(self.event, api)
        self.assertEqual(self.calls, ["actions/jobs/18/rerun"] if retry else [])

    def test_ref_and_only_empty_jobs(self):
        self.check(True)
        for key, value in [("event", "pull_request"), ("head_sha", "old"), ("run_attempt", LIMIT),
                           ("head_repository", {"id": 7}), ("conclusion", "cancelled")]:
            old = self.run[key]
            self.run[key] = value
            self.check()
            self.run[key] = old
        for key, value in [("steps", ["compile"]), ("name", "other"), ("conclusion", "failure")]:
            old = self.job[key]
            self.job[key] = value
            self.check()
            self.job[key] = old
        self.data["check-runs/18/annotations"] = []
        self.check()

    def test_release_tag_must_still_be_current_main(self):
        self.run.update(path=".github/workflows/release.yml", head_branch="v0.2.4")
        for target in ("darwin-aarch64", "darwin-universal"):
            self.job["name"] = "Desktop " + target
            self.check()
        self.job["name"] = "Desktop darwin-x86_64"
        self.check(True)
        self.data["git/tags/def"]["object"]["sha"] = "old"
        self.check()
        self.data["git/tags/def"]["object"]["sha"] = "abc"
        self.data["git/ref/heads/main"]["object"]["sha"] = "new"
        self.check()


if __name__ == "__main__":
    main()
