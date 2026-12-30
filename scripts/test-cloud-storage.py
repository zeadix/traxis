"""Exercise the private library against a deterministic S3 client double."""
from contextlib import contextmanager
from http.client import HTTPConnection
from io import BytesIO
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
import unittest

from cloud_storage import S3Objects


cloud = runpy.run_path(str(Path(__file__).with_name("cloud-recordings.py")))
API = cloud["API"]
DATA = cloud["MCAP_MAGIC"] + b"0123456789" * 4 + cloud["MCAP_MAGIC"]
FILE_HEADERS = {"Content-Type": "application/octet-stream", "X-Traxis-Filename": "fixture.mcap"}


class StoreError(OSError):
    def __init__(self, status, code):
        self.response = {"ResponseMetadata": {"HTTPStatusCode": status}, "Error": {"Code": code}}


class MemoryS3:
    meta = SimpleNamespace(endpoint_url="https://s3.example.invalid")

    def __init__(self):
        self.objects = {}
        self.calls = []
        self.body = None
        self.bad_range = False
        self.fail_put = False
        self.fail_delete = False
        self.fail_read = False

    def upload_file(self, *, Filename, Bucket, Key, Config, ExtraArgs):
        self.calls.append(("put", Bucket, Key))
        self.objects[Key] = (Path(Filename).read_bytes(), ExtraArgs["Metadata"])
        if self.fail_put:
            raise StoreError(503, "ServiceUnavailable")

    def head_object(self, *, Bucket, Key):
        self.calls.append(("head", Bucket, Key))
        if self.fail_read:
            raise StoreError(503, "ServiceUnavailable")
        if Key not in self.objects:
            raise StoreError(404, "NoSuchKey")
        data, metadata = self.objects[Key]
        return {"ContentLength": len(data), "Metadata": metadata}

    def get_object(self, *, Bucket, Key, Range=None):
        self.calls.append(("get", Bucket, Key, Range))
        if self.fail_read:
            raise StoreError(503, "ServiceUnavailable")
        if Key not in self.objects:
            raise StoreError(404, "NoSuchKey")
        data, metadata = self.objects[Key]
        values = {"Metadata": metadata, "ResponseMetadata": {"HTTPStatusCode": 206 if Range else 200}}
        if Range:
            start, end = map(int, Range.removeprefix("bytes=").split("-"))
            values["ContentRange"] = "bytes 0-0/1" if self.bad_range else f"bytes {start}-{end}/{len(data)}"
            data = data[start:end + 1]
        self.body = BytesIO(data)
        return {**values, "Body": self.body, "ContentLength": len(data)}

    def delete_object(self, *, Bucket, Key):
        self.calls.append(("delete", Bucket, Key))
        if self.fail_delete:
            raise StoreError(503, "ServiceUnavailable")
        self.objects.pop(Key, None)


class StorageTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.roles = self.root / "roles.json"
        self.roles.write_text('{"admin":"admin","editor":"editor","reader":"reader"}')
        self.client = MemoryS3()
        self.remote = S3Objects(self.client, "private-recordings", "workcell")

    def create_server(self, backend, copies=4):
        return cloud["RecordingServer"](("127.0.0.1", 0), self.root, self.roles, "s" * 32,
                                        len(DATA), len(DATA) * copies, backend)

    @contextmanager
    def serve(self, backend, copies=4):
        server = self.create_server(backend, copies)
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": .01})
        thread.start()
        try:
            yield server
        finally:
            server.shutdown()
            thread.join()
            server.server_close()

    def request(self, server, method, path, status, user="reader", data=None, headers=None):
        metadata = dict(headers or {})
        if user:
            metadata.update({"X-Traxis-Proxy": "s" * 32, "X-Traxis-User": user})
        connection = HTTPConnection(*server.server_address, timeout=3)
        try:
            connection.request(method, path, data, metadata)
            response = connection.getresponse()
            self.assertEqual(response.status, status)
            self.assertEqual(response.headers["Cache-Control"], "private, no-store")
            return response.headers, response.read()
        finally:
            connection.close()

    def upload(self, server, status=201, data=DATA):
        _, response = self.request(server, "POST", API, status, "editor", data, FILE_HEADERS)
        return json.loads(response) if response else None

    def test_range_auth_and_legacy_objects(self):
        with self.serve(None) as server:
            local = self.upload(server)
        with self.serve(self.remote) as server:
            with self.assertRaisesRegex(ValueError, "active service"):
                self.create_server(self.remote)
            self.assertEqual(self.request(server, "GET", local["url"], 200)[1], DATA)
            self.assertEqual(self.client.calls, [])
            self.upload(server, 415, b"x" * len(DATA))
            self.assertEqual(self.client.calls, [])
            remote = self.upload(server)
            key = "workcell/" + remote["id"]
            self.assertIn(key, self.client.objects)
            self.assertEqual(sorted(path.name for path in (self.root / "objects").iterdir()), [local["id"]])
            _, response = self.request(server, "GET", API, 200)
            self.assertEqual({row["id"] for row in json.loads(response)["recordings"]},
                             {local["id"], remote["id"]})

            self.request(server, "GET", remote["url"], 403, user=None)
            self.assertEqual(len(self.client.calls), 2)  # SDK put and post-upload head
            header, body = self.request(server, "HEAD", remote["url"], 200)
            self.assertEqual(body, b"")
            etag = header["ETag"]
            header, body = self.request(server, "GET", remote["url"], 206, headers={"Range": "bytes=-8"})
            self.assertEqual(header["Content-Range"], f"bytes {len(DATA)-8}-{len(DATA)-1}/{len(DATA)}")
            self.assertEqual(body, cloud["MCAP_MAGIC"])
            self.assertEqual(self.client.calls[-1], ("get", "private-recordings", key, f"bytes={len(DATA)-8}-{len(DATA)-1}"))
            self.assertTrue(self.client.body.closed)
            self.request(server, "GET", remote["url"], 304, headers={"If-None-Match": etag})
            self.request(server, "GET", remote["url"], 416, headers={"Range": "bytes=1000-"})
            self.assertEqual(self.request(server, "GET", remote["url"], 200,
                                          headers={"Range": "bytes=1-2", "If-Range": '"old"'})[1], DATA)
            self.assertEqual(self.client.calls[-1], ("get", "private-recordings", key, None))

            self.client.bad_range = True
            self.request(server, "GET", remote["url"], 409, headers={"Range": "bytes=1-2"})
            self.assertTrue(self.client.body.closed)
            self.client.bad_range = False
            self.client.fail_read = True
            self.request(server, "GET", remote["url"], 503)
            self.client.fail_read = False
            self.client.objects[key][1]["traxis-sha256"] = "wrong"
            self.request(server, "HEAD", remote["url"], 409)
            self.request(server, "DELETE", API + "/" + remote["id"], 204, user="admin")
            self.assertNotIn(key, self.client.objects)
        with self.serve(None) as server:
            self.assertEqual(self.request(server, "GET", local["url"], 200)[1], DATA)

    def test_failed_upload_and_deletion_recover_without_publication(self):
        with self.serve(self.remote, copies=2) as server:
            uploaded = self.upload(server)
            self.client.fail_put = self.client.fail_delete = True
            self.upload(server, 503)
            self.assertEqual(len(self.client.objects), 2)
            self.assertEqual(list((self.root / "objects").iterdir()), [])
            self.client.fail_put = False
            self.upload(server, 507)
            self.request(server, "DELETE", API + "/" + uploaded["id"], 202, user="admin")
            self.request(server, "GET", uploaded["url"], 404)
            _, response = self.request(server, "GET", API, 200)
            self.assertEqual(json.loads(response)["recordings"], [])
            self.upload(server, 507)

        with self.assertRaisesRegex(ValueError, "already associated"):
            self.create_server(S3Objects(self.client, "other-recordings", "workcell"))
        with self.assertRaisesRegex(ValueError, "already associated"):
            self.create_server(None)
        self.client.fail_delete = False
        with self.serve(self.remote, copies=2) as server:
            self.assertEqual(self.client.objects, {})
            visible = self.upload(server)
            self.assertEqual(self.request(server, "GET", visible["url"], 200)[1], DATA)


if __name__ == "__main__":
    unittest.main()
