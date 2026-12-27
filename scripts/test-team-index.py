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

            def request(user, status, data=None, version="", query="", key=server.secret):
                client = HTTPConnection(*server.server_address, timeout=2)
                client.request("GET" if data is None else "PUT", team["PATH"]+query, data, {
                    "If-Match": version, "X-Traxis-User": user, "X-Traxis-Proxy": key,
                    "Content-Type": "application/json"})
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
            server.roles.write_text("{}")
            request("alex", 403)
            path = Path(d)/"backup.sqlite"
            team["backup"](server.db, path)
            with self.assertRaises(FileExistsError):
                team["backup"](server.db, path)
            with sqlite3.connect(path) as copy:
                self.assertEqual(team["current"](copy), (empty, 3))
            copy.close()


if __name__ == "__main__":
    unittest.main()
