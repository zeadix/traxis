"""Temporary in-memory catalog and loopback proxy headers only."""
import json
from http.client import HTTPConnection
from pathlib import Path
import runpy
import sqlite3
import tempfile
import threading
from http.server import HTTPServer
import unittest


team = runpy.run_path(str(Path(__file__).with_name("team-index.py")))


class IndexTest(unittest.TestCase):
    def test_history(self):
        with tempfile.TemporaryDirectory() as d:
            server = HTTPServer(("127.0.0.1", 0), team["Index"])
            self.addCleanup(server.server_close)
            server.db = sqlite3.connect(":memory:", check_same_thread=False)
            server.roles, server.secret = Path(d)/"roles", "a"*32
            server.roles.write_text('{"alex":"admin","kai":"editor","lou":"reader"}')
            server.db.execute("CREATE TABLE catalog (id INTEGER PRIMARY KEY, body BLOB NOT NULL)")
            team["initialize"](server.db)
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            self.addCleanup(server.db.close)
            self.addCleanup(thread.join)
            self.addCleanup(server.shutdown)

            def request(user, status, data=None, version="", query="", key=server.secret, previous=""):
                client = HTTPConnection(*server.server_address, timeout=2)
                client.request("GET" if data is None else "PUT", team["PATH"]+query, data, {
                    "If-Match": version, "X-Traxis-User": user, "X-Traxis-Proxy": key,
                    "Content-Type": "application/json", "If-None-Match": previous, "X-Traxis-Delta": previous})
                response = client.getresponse()
                self.assertEqual(response.status, status)
                result = response.read(), response.headers.get("ETag")
                client.close()
                return result

            request("alex", 403, key="")
            request("unknown", 403)
            empty, tag = request("lou", 200)
            row = dict(url="/drive", start=0, end=10, tag="A", topics=["gps"])
            data = json.loads(empty)
            data["recordings"].append(row)
            body = json.dumps(data)
            request("lou", 403, body, tag)
            request("kai", 400, body.replace("/drive", "file:///private"), tag)
            _, second = request("kai", 204, body, tag)
            request("alex", 412, empty, tag)
            request("kai", 403, empty, second)
            request("lou", 403, query="?history")
            history, _ = request("alex", 200, query="?history")
            self.assertEqual(json.loads(history)[0]["id"], 1)
            saved, _ = request("alex", 200, query="?revision=1")
            self.assertEqual(saved, empty)
            _, restored = request("alex", 204, saved, second)
            self.assertNotEqual(restored, tag)
            request("kai", 412, body, tag)
            request("lou", 304, previous=restored)
            rows = [dict(row, url="/recording-"+str(i)) for i in range(12)]
            def write(rows, tag):
                return request("alex", 204, json.dumps(dict(data, recordings=rows)), tag)[1]
            base = write(rows, restored)
            changed = {**row, "tag":"new"}
            now = write([rows[10], changed, *rows[:9]], base)
            response, next_tag = request("lou", 200, previous=base)
            self.assertEqual(now, next_tag)
            self.assertEqual(json.loads(response), dict(format="traxis-delta/1", base=base,
                                                       sequence=[10, changed, *range(9)]))
            full, _ = request("lou", 200, previous='"4-'+'0'*64+'"')
            self.assertEqual(len(json.loads(full)["recordings"]), 11)
            request("alex", 204, empty, now)
            server.roles.write_text("{}")
            request("lou", 403, previous=restored)
            request("alex", 403)
            path = Path(d)/"backup.sqlite"
            team["backup"](server.db, path)
            with self.assertRaises(FileExistsError):
                team["backup"](server.db, path)
            with sqlite3.connect(path) as copy:
                self.assertEqual(team["current"](copy), (empty, 6))
            copy.close()
            destination = Path(d)/"restored.sqlite"
            team["restore"](path, destination)
            with self.assertRaises(FileExistsError):
                team["restore"](path, destination)
            with sqlite3.connect(destination) as copy:
                self.assertEqual(team["current"](copy), (empty, 6))
                self.assertEqual(copy.execute("SELECT count(*) FROM history").fetchone()[0], 5)
            copy.close()
            with sqlite3.connect(path) as broken:
                broken.execute("UPDATE history SET body=? WHERE revision=1", (b"{}",))
            broken.close()
            with self.assertRaises(ValueError):
                team["restore"](path, Path(d)/"invalid.sqlite")
            self.assertFalse((Path(d)/"invalid.sqlite").exists())


if __name__ == "__main__":
    unittest.main()
