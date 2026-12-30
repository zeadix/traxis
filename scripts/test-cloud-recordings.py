from binascii import crc32
import io
import struct
import zlib
import json
from http.client import HTTPConnection
from pathlib import Path
import runpy
import tempfile
import threading
import unittest
from urllib.parse import quote
from zipfile import ZipFile

cloud = runpy.run_path(str(Path(__file__).with_name("cloud-recordings.py")))
API = cloud["API"]
MAGIC = cloud["MCAP_MAGIC"]
DATA = MAGIC + b"0123456789" * 4 + MAGIC


def png_chunk(kind, payload):
    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", crc32(kind + payload))


def make_png(text=False, width=1):
    return b"".join([cloud["PNG"], png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, 1, 8, 2, 0, 0, 0)),
                     png_chunk(b"tEXt", b"Comment\x00hidden") if text else b"",
                     png_chunk(b"IDAT", zlib.compress(b"\0\xff\0\0")), png_chunk(b"IEND", b"")])


class RecordingsTest(unittest.TestCase):
    def test_type_and_ranges(self):
        span = cloud["byte_range"]
        self.assertEqual(span("bytes=-3", 10), (7, 9))
        self.assertEqual(span("bytes=3-18", 10), (3, 9))
        self.assertEqual(span("bytes=3-", 10), (3, 9))
        for invalid in ("bytes=1-2,3-4", "bytes=-0", "bytes=10-", "bytes=3-2"):
            with self.assertRaises(ValueError):
                span(invalid, 10)
        verify = cloud["validate_recording"]
        self.assertTrue(verify(io.BytesIO(DATA), "mcap", len(DATA)))
        self.assertFalse(verify(io.BytesIO(DATA[:-1]), "mcap", len(DATA)-1))
        buffer = io.BytesIO()
        with ZipFile(buffer, "w") as archive:
            archive.writestr("manifest.json", "{}")
            archive.writestr("index.bin", b"XVIDX002")
        self.assertTrue(verify(buffer, "xvp", buffer.getbuffer().nbytes))
        with self.assertRaises(ValueError):
            cloud["clean_name"]("%2e%2e%2Fsecret.mcap")

    def test_private_library(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            roles = root / "roles.json"
            roles.write_text('{"manager":"admin","a":"editor","b":"editor","reader":"reader"}')
            server = cloud["RecordingServer"](("127.0.0.1", 0), root, roles, "a" * 32, 100, 100)
            thread = threading.Thread(target=server.serve_forever)
            thread.start()

            def request(method, path, user, status, data=None, headers=(), authenticate=True):
                connection = HTTPConnection(*server.server_address, timeout=2)
                try:
                    auth = {"X-Traxis-Proxy": "a" * 32, "X-Traxis-User": user} if authenticate else {}
                    connection.request(method, path, data, {**dict(headers), **auth})
                    response = connection.getresponse()
                    self.assertEqual(response.status, status)
                    self.assertEqual(response.headers["Cache-Control"], "private, no-store")
                    return response, response.read()
                finally:
                    connection.close()

            file_headers = {
                "Content-Type": "application/octet-stream",
                "X-Traxis-Filename": quote("Essai-四足.mcap"),
                "X-Traxis-Tags": quote('["Quadruped", " field "]'),
            }
            json_headers = {"Content-Type": "application/json"}
            try:
                request("GET", API, "reader", 403, authenticate=False)
                request("POST", API, "reader", 403, DATA, file_headers)
                request("POST", API, "a", 415, b"broken", file_headers)
                request("POST", API, "a", 413, b"x" * 101, file_headers)
                _, record_body = request("POST", API, "a", 201, DATA, file_headers)
                record = json.loads(record_body)
                url = record["url"]
                self.assertEqual(record["tags"], ["Quadruped", "field"])
                self.assertEqual(record["name"], "Essai-四足.mcap")
                self.assertEqual(record["bytes"], len(DATA))
                request("POST", API, "a", 507, DATA, file_headers)
                self.assertEqual(len(list((root/"objects").iterdir())), 1)

                _, found = request("GET", API + "?q=QUAD+%E5%9B%9B%E8%B6%B3", "reader", 200)
                self.assertEqual(json.loads(found)["recordings"], [{**record, "hasThumbnail": False}])
                request("GET", url, "reader", 403, authenticate=False)
                head, empty = request("HEAD", url, "reader", 200)
                self.assertEqual(head.headers["Content-Length"], str(len(DATA)))
                self.assertEqual(empty, b"")
                tag = head.headers["ETag"]
                response, ranged = request("GET", url, "reader", 206, headers={"Range": "bytes=-8"})
                self.assertEqual(response.headers["Content-Range"], f"bytes {len(DATA)-8}-{len(DATA)-1}/{len(DATA)}")
                self.assertEqual(ranged, MAGIC)
                request("GET", url, "reader", 416, headers={"Range": "bytes=1000-"})
                request("GET", url, "reader", 304, headers={"If-None-Match": tag})
                _, complete = request("GET", url, "reader", 200, headers={"Range": "bytes=1-2", "If-Range": '"old"'})
                self.assertEqual(complete, DATA)

                same = API + "/" + record["id"]
                image_url = same+"/thumbnail"
                png_headers = {"Content-Type": "image/png"}
                request("POST", image_url, "b", 403, make_png(), png_headers)
                request("POST", image_url, "a", 400, make_png(width=1025), png_headers)
                request("POST", image_url, "a", 204, make_png(text=True), png_headers)
                request("GET", image_url, "reader", 403, authenticate=False)
                response, image = request("GET", image_url, "reader", 200)
                self.assertEqual(response.headers["Content-Type"], "image/png")
                self.assertEqual(image, make_png())
                records = json.loads(request("GET", API, "reader", 200)[1])["recordings"]
                self.assertTrue(records[0]["hasThumbnail"])
                request("POST", same+"/clips", "reader", 403, b'{"start":1,"end":2}', json_headers)
                request("POST", same+"/clips", "b", 400, b'{"start":2,"end":1}', json_headers)
                request("POST", same+"/clips", "b", 400, b'null', json_headers)
                _, clip_data = request("POST", same+"/clips", "b", 201, b'{"start":1,"end":2.5}', json_headers)
                clip = json.loads(clip_data)
                address = cloud["CLIPS"] + "/" + clip["id"]
                self.assertEqual((clip["url"], clip["start"], clip["end"]), (url, 1, 2.5))
                request("GET", address, "reader", 403, authenticate=False)
                self.assertEqual(json.loads(request("GET", address, "reader", 200)[1]), clip)
                request("DELETE", address, "a", 403)
                with server.database() as db:
                    db.execute("UPDATE clips SET expires=0 WHERE id=?", (clip["id"],))
                request("GET", address, "reader", 404)
                request("DELETE", address, "manager", 204)
                request("PATCH", same, "b", 403, b'{"tags":[]}', json_headers)
                _, patched = request("PATCH", same, "a", 200, b'{"tags":["rain"]}', json_headers)
                self.assertEqual(json.loads(patched)["tags"], ["rain"])
                request("DELETE", same, "a", 403)
                roles.write_text('{"manager":"admin","a":"editor"}')
                request("GET", url, "reader", 403)
                request("DELETE", same, "manager", 204)
                request("GET", url, "manager", 404)
                self.assertEqual(list((root/"objects").iterdir()), [])
                with server.database() as db:
                    events = db.execute("SELECT actor,action FROM audit ORDER BY id").fetchall()
                self.assertEqual(events, [("a", "upload"), ("reader", "head"), ("reader", "read"),
                                          ("reader", "read"), ("a", "thumbnail-save"), ("reader", "thumbnail-read"), ("b", "clip-create"), ("reader", "clip-open"),
                                          ("manager", "clip-delete"), ("a", "tag"), ("manager", "delete")])

                roles.write_text('{"manager":"admin","a":"editor","b":"editor","reader":"reader"}')
                endpoint = cloud["LAYOUTS"]
                layout = {"version": 2, "outerTree": "workspace", "outerWindows": {},
                          "source": "file:///secret/data.mcap", "inner": {"version": 1, "tree": "plot", "windows": {
                              "plot": {"id": "plot", "type": "plot", "bindId": 1,
                                       "settings": {"view": "time", "apiKey": "hidden", "payload": "private bytes",
                                                    "series": [{"channelId": 1, "path": "motion.speed", "filter": "removed"}]}}}},
                          "bindingSources": [{"id": 1, "topic": "/vehicle/state", "encoding": "json"}]}

                def layout_body(value):
                    return json.dumps({"name": "Drive review", "layout": value}).encode()

                request("GET", endpoint, "reader", 403, authenticate=False)
                request("POST", endpoint, "reader", 403, layout_body(layout), json_headers)
                request("POST", endpoint, "a", 413, b"x" * (128 * 1024 + 1), json_headers)
                request("POST", endpoint, "a", 400, layout_body({**layout, "outerTree": "ghost"}), json_headers)
                request("POST", endpoint, "a", 400, layout_body({**layout, "bindingSources": [
                    {"id": 1, "topic": "https://private.invalid/?key=x", "encoding": "json"}]}), json_headers)
                _, created = request("POST", endpoint, "a", 201, layout_body(layout), json_headers)
                shared = json.loads(created)
                self.assertEqual(shared["name"], "Drive review")
                listing = json.loads(request("GET", endpoint, "reader", 200)[1])
                self.assertEqual(listing["role"], "reader")
                self.assertEqual(listing["layouts"], [{**shared, "canRemove": False}])
                self.assertNotIn("layout", listing["layouts"][0])
                path = endpoint + "/" + shared["id"]
                response, download = request("GET", path, "reader", 200)
                self.assertIn("attachment", response.headers["Content-Disposition"])
                self.assertNotIn(b"hidden", download)
                self.assertNotIn(b"private bytes", download)
                self.assertNotIn(b"secret/data", download)
                clean = json.loads(download)
                self.assertEqual(clean["inner"]["windows"]["plot"]["bindId"], 1)
                self.assertEqual(clean["inner"]["windows"]["plot"]["settings"], {
                    "view": "time", "series": [{"channelId": 1, "path": "motion.speed", "filter": ""}]})
                request("DELETE", path, "b", 403)
                roles.write_text('{"manager":"admin","a":"editor"}')
                request("GET", path, "reader", 403)
                request("DELETE", path, "manager", 204)
                request("GET", path, "a", 404)
                with server.database() as db:
                    events = db.execute("SELECT actor,action FROM audit WHERE recording=? ORDER BY id",
                                        (shared["id"],)).fetchall()
                self.assertEqual(events, [("a", "layout-publish"), ("reader", "layout-download"), ("manager", "layout-delete")])
            finally:
                server.shutdown()
                thread.join()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
