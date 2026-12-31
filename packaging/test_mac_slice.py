"""Exercise same-run artifact delivery without GitHub credentials or executable fixtures."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main
from zipfile import ZipFile

from mac_slice import restore


class SliceTests(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dest = Path(tmp.name) / "verified" / "xvdata-desktop"
        self.source = "f" * 40
        self.item = dict(name="traxis-arm64-" + self.source, id=42, expired=False,
                         workflow_run=dict(id=812, head_sha=self.source))
        self.archive("xvdata-desktop")
        self.waits = []
        self.misses = 0

    def archive(self, name, payload=b"synthetic"):
        data = BytesIO()
        with ZipFile(data, "w") as z:
            z.writestr(name, payload)
        self.blob = data.getvalue()
        self.item["digest"] = "sha256:" + sha256(self.blob).hexdigest()

    def get(self, path):
        if path == "actions/artifacts/42/zip":
            return self.blob
        self.assertEqual(path, "actions/runs/812/artifacts?name=traxis-arm64-" + self.source)
        self.misses -= 1
        items = [] if self.misses >= 0 else [self.item]
        return json.dumps(dict(total_count=len(items), artifacts=items))

    def restore(self):
        return restore("812", self.source, self.dest, self.get, self.waits.append)

    def test_arrival_and_no_overwrite(self):
        self.misses = 1
        self.assertTrue(self.restore())
        self.assertEqual(self.waits, [10])
        self.assertEqual(self.dest.read_bytes(), b"synthetic")
        with self.assertRaises(FileExistsError):
            self.restore()

    def test_absent_artifact_bounds_the_wait(self):
        self.misses = 100
        self.assertFalse(self.restore())
        self.assertEqual(sum(self.waits), 60)
        self.assertFalse(self.dest.exists())
        self.dest.parent.mkdir()
        self.dest.write_bytes(b"stale")
        with self.assertRaises(FileExistsError):
            self.restore()

    def test_reject_mismatch_instead_of_using_fallback(self):
        original = self.item.copy()
        for changes in (dict(expired=True), dict(name="other"), dict(digest="wrong"),
                        dict(workflow_run=dict(id=999, head_sha=self.source)),
                        dict(workflow_run=dict(id=812, head_sha="other"))):
            self.item = {**original, **changes}
            with self.assertRaises(ValueError):
                self.restore()
        self.item = original
        for name, payload in (("../xvdata-desktop", b"x"), ("xvdata-desktop", b"")):
            self.archive(name, payload)
            with self.assertRaises(ValueError):
                self.restore()
        self.assertFalse(self.dest.exists())


if __name__ == "__main__":
    main()
