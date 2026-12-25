"""Loopback team index for use behind a same-origin authenticated reverse proxy."""
import argparse
import hashlib
import json
import sqlite3
from http.server import BaseHTTPRequestHandler, HTTPServer

LIMIT = 2 * 1024 * 1024
PATH = "/team/recordings.json"
EMPTY = b'{"format":"xvdata-recordings/1","recordings":[]}'


def etag(body):
    return '"' + hashlib.sha256(body).hexdigest() + '"'


class Index(BaseHTTPRequestHandler):
    def reply(self, status, data=b"", version=None):
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        if version:
            self.send_header("ETag", version)
        self.end_headers()
        if data:
            self.wfile.write(data)

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def do_GET(self):
        if self.path != PATH:
            return self.reply(404)
        data = self.server.db.execute("SELECT body FROM catalog WHERE id=1").fetchone()[0]
        self.reply(200, data, etag(data))

    def do_PUT(self):
        if self.path != PATH:
            return self.reply(404)
        if self.headers.get_content_type() != "application/json":
            return self.reply(415)
        if not self.headers.get("If-Match"):
            return self.reply(428)
        try:
            size = int(self.headers.get("Content-Length", "-1"))
            if not 0 < size <= LIMIT:
                return self.reply(413)
            body = self.rfile.read(size)
            value = json.loads(body.decode())
            if (len(body) != size or not isinstance(value, dict) or value.get("format") != "xvdata-recordings/1"
                    or not isinstance(value.get("recordings"), list) or len(value["recordings"]) > 1000):
                return self.reply(400)
        except (ValueError, RecursionError):
            return self.reply(400)
        with self.server.db as db:
            db.execute("BEGIN IMMEDIATE")
            old = db.execute("SELECT body FROM catalog WHERE id=1").fetchone()[0]
            if self.headers["If-Match"] != etag(old):
                return self.reply(412)
            db.execute("UPDATE catalog SET body=? WHERE id=1", (body,))
        self.reply(204, version=etag(body))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    with HTTPServer(("127.0.0.1", args.port), Index) as server:
        server.db = sqlite3.connect(args.database)
        with server.db as db:
            db.execute("CREATE TABLE IF NOT EXISTS catalog (id INTEGER PRIMARY KEY, body BLOB NOT NULL)")
            db.execute("INSERT OR IGNORE INTO catalog VALUES(1, ?)", (EMPTY,))
        server.serve_forever()
