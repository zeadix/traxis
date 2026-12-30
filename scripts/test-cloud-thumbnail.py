from contextlib import closing
from http.client import HTTPConnection
import io
import json
from pathlib import Path
import runpy
import shutil
import struct
import sys
import zlib
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import cloud_thumbnail

cloud = runpy.run_path(str(Path(__file__).with_name("cloud-recordings.py")))


def xvp(channels):
    package = io.BytesIO()
    with ZipFile(package, "w") as bundle:
        bundle.writestr("manifest.json", json.dumps({"channels": channels}))
        bundle.writestr("index.bin", b"synthetic")
    return package.getvalue()


def png():
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", cloud["crc32"](kind + data))
    return (cloud["PNG"] + chunk(b"IHDR", struct.pack(">IIBBBBB", 8, 8, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress((b"\0" + b"\xff\0\0" * 8) * 8)) + chunk(b"IEND", b""))


class MemoryObjects:
    identity = "synthetic objects"

    def __init__(self):
        self.records = {}
        self.reads = []
        self.incomplete = False

    def put(self, file, ident, digest):
        self.records[ident] = (Path(file).read_bytes(), digest)

    def head(self, ident, size, digest):
        data, archived_digest = self.records[ident]
        assert len(data) == size and archived_digest == digest

    def get(self, ident, size, digest, interval):
        data, stored_digest = self.records[ident]
        assert len(data) == size and stored_digest == digest and interval is None
        self.reads.append(ident)
        return io.BytesIO(data[:-1] if self.incomplete else data)

    def delete(self, ident):
        self.records.pop(ident, None)


class ThumbnailTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("prlimit"), "Native frame decoding tools unavailable")
    def test_png_packet_first_frame(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            helper = root / "extract"
            helper.write_text(f"#!{sys.executable}\nimport sys\nsys.stdout.buffer.write({b'png' + bytes([10]) + png()!r})\n")
            helper.chmod(0o700)
            image = cloud_thumbnail.camera_thumbnail(root / "synthetic.mcap", "mcap", str(helper))
            self.assertTrue(image.startswith(cloud["PNG"]))
            self.assertEqual(image[16:24], b"\0\0\x01\x40\0\0\0\xb4")

    def test_xvp_overview_and_authorization(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            roles = root / "roles.json"
            roles.write_text('{"u":"editor","r":"reader"}')
            recording = xvp([{"recommendedPanel":"scene3d"}, {"recommendedPanel":"image"}, {"recommendedPanel":"image"}])
            with cloud["RecordingServer"](("127.0.0.1", 0), root, roles, "k" * 32, 4096, 4096) as server:
                worker = threading.Thread(target=server.serve_forever)
                worker.start()
                try:
                    auth = {"X-Traxis-Proxy": "k" * 32, "X-Traxis-User": "u"}
                    headers = {**auth, "Content-Type":"application/octet-stream", "X-Traxis-Filename":"test.xvp"}
                    api = cloud["API"]
                    with closing(HTTPConnection(*server.server_address)) as http:
                        http.request("POST", api, recording, headers)
                        response = http.getresponse()
                        self.assertEqual(response.status, 201)
                        item = json.loads(response.read())
                        http.request("GET", api, headers=auth)
                        self.assertTrue(json.loads(http.getresponse().read())["recordings"][0]["hasThumbnail"])
                        thumb = api + "/" + item["id"] + "/thumbnail"
                        http.request("GET", thumb)
                        self.assertEqual(http.getresponse().status, 403)
                        http.request("GET", thumb, headers={**auth, "X-Traxis-User":"r"})
                        result = http.getresponse()
                        self.assertEqual(result.status, 200)
                        self.assertEqual(result.getheader("Cache-Control"), "private, no-store")
                        self.assertEqual(result.getheader("Content-Type"), "image/png")
                        image = result.read()
                        self.assertEqual(image, cloud["thumbnail_png"](image))
                        self.assertEqual(image[16:24], b"\0\0\x01\x40\0\0\0\xb4")
                finally:
                    server.shutdown()
                    worker.join()
            self.assertIsNone(cloud_thumbnail.manifest_thumbnail(root / "absent"))

    def test_backfill_existing_local_and_object_recordings(self):
        for objects in (None, MemoryObjects()):
            with self.subTest(storage="remote" if objects else "local"), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                roles = root / "roles.json"
                roles.write_text('{"owner":"editor","other":"editor","r":"reader","admin":"admin"}')
                api = cloud["API"]
                backfill = api + "/thumbnail-backfill"
                with cloud["RecordingServer"](("127.0.0.1", 0), root, roles, "k" * 32,
                                               4096, 64 * 1024, objects=objects) as server:
                    worker = threading.Thread(target=server.serve_forever)
                    worker.start()
                    release = threading.Event()
                    entered = threading.Event()

                    def request(method, path, expected, user="owner", body=None, headers=None):
                        auth = {"X-Traxis-Proxy": "k" * 32, "X-Traxis-User": user} if user else {}
                        with closing(HTTPConnection(*server.server_address, timeout=5)) as http:
                            http.request(method, path, body, {**auth, **(headers or {})})
                            response = http.getresponse()
                            data = response.read()
                            self.assertEqual(response.status, expected, (method, path, data))
                            self.assertEqual(response.getheader("Cache-Control"), "private, no-store")
                            return data

                    def submit(ids, status, user="owner"):
                        data = request("POST", backfill, status, user, json.dumps({"ids":ids}),
                                       {"Content-Type":"application/json"})
                        return json.loads(data) if data else None

                    def listing(user="owner"):
                        return json.loads(request("GET", api, 200, user))

                    def wait_for(ids, state):
                        deadline = time.monotonic() + 5
                        while time.monotonic() < deadline:
                            states = listing()["thumbnailBackfill"]["states"]
                            if all(states.get(ident) == state for ident in ids):
                                return
                            time.sleep(0.02)
                        self.fail(f"Expected {state}; got {states}")

                    try:
                        # Reproduce records created before thumbnail generation existed.
                        with patch.object(cloud_thumbnail, "generate", return_value=None):
                            ids = []
                            for name, channels in (("legacy", [{"recommendedPanel":"image"}]), ("manual", [{}]), ("empty", [])):
                                data = request("POST", api, 201, body=xvp(channels),
                                               headers={"Content-Type":"application/octet-stream", "X-Traxis-Filename":name + ".xvp"})
                                ids.append(json.loads(data)["id"])
                            recording = cloud["MCAP_MAGIC"] + b"0" * 16 + cloud["MCAP_MAGIC"]
                            data = request("POST", api, 201, body=recording,
                                           headers={"Content-Type":"application/octet-stream", "X-Traxis-Filename":"no-decoder.mcap"})
                            mcap = json.loads(data)["id"]
                        legacy, manual, empty = ids
                        self.assertCountEqual(listing()["thumbnailBackfill"]["candidates"], [*ids, mcap])
                        self.assertEqual(listing("other")["thumbnailBackfill"]["candidates"], [])
                        self.assertCountEqual(listing("admin")["thumbnailBackfill"]["candidates"], [*ids, mcap])
                        submit([legacy], 403, "r")
                        submit([legacy], 403, None)
                        self.assertEqual(submit([legacy, "a" * 32], 200, "other")["skipped"], 2)
                        submit(["../../recording"], 400)
                        submit([legacy] * 17, 400)
                        submit([mcap], 202)
                        wait_for([mcap], "unavailable")

                        if objects:
                            objects.incomplete = True
                            submit([legacy], 202)
                            wait_for([legacy], "retry")
                            objects.incomplete = False
                        else:
                            server.backfill.quota = 0
                            submit([legacy], 202)
                            wait_for([legacy], "retry")
                            server.backfill.quota = cloud["THUMB_QUOTA"]

                        build = cloud_thumbnail.generate

                        def blocking_generate(path, kind, cli):
                            if path.name.endswith(manual):
                                entered.set()
                                if not release.wait(5):
                                    raise OSError("Timed out waiting for manual thumbnail")
                            return build(path, kind, cli)

                        with patch.object(cloud_thumbnail, "generate", side_effect=blocking_generate):
                            self.assertEqual(submit([manual, manual, legacy, empty], 202, "admin")["queued"], 3)
                            self.assertTrue(entered.wait(5))
                            wait_for(ids, "pending")
                            self.assertEqual(submit(ids, 200)["skipped"], 3)
                            manual_image = png()
                            request("POST", api + "/" + manual + "/thumbnail", 204, body=manual_image,
                                    headers={"Content-Type":"image/png"})
                            release.set()
                            wait_for([legacy, manual], None)
                            wait_for([empty], "unavailable")

                        self.assertEqual(request("GET", api + "/" + manual + "/thumbnail", 200, "r"), manual_image)
                        image = request("GET", api + "/" + legacy + "/thumbnail", 200, "r")
                        self.assertEqual(image[16:24], b"\0\0\x01\x40\0\0\0\xb4")
                        request("GET", api + "/" + empty + "/thumbnail", 404)
                        self.assertEqual(submit(ids, 200)["skipped"], 3)
                        with closing(server.database()) as db:
                            self.assertEqual(db.execute("SELECT actor,recording FROM audit WHERE action='thumbnail-backfill'").fetchall(),
                                             [("admin", legacy)])
                        if objects:
                            self.assertEqual(objects.reads, [legacy, manual, legacy, empty])
                        request("DELETE", api + "/" + empty, 204, "admin")
                        self.assertNotIn(empty, listing()["thumbnailBackfill"]["states"])
                    finally:
                        release.set()
                        server.shutdown()
                        worker.join()
                self.assertEqual(list((root / "thumbnail-work").iterdir()), [])


if __name__ == "__main__":
    unittest.main()
