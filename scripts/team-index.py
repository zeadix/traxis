"""Loopback metadata index. Serve behind an authenticated same-origin proxy."""
import argparse
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import sqlite3
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlsplit

LIMIT = 2 * 1024 * 1024
PATH = "/team/recordings.json"
EMPTY = b'{"format":"xvdata-recordings/1","recordings":[]}'
ROLES = ("reader", "editor", "admin")


def etag(body, generation):
    return '"%s-%s"' % (generation, hashlib.sha256(body).hexdigest())


def current(db):
    return db.execute("SELECT body,generation FROM catalog WHERE id=1").fetchone()


def initialize(db):
    with db:
        db.execute("CREATE TABLE IF NOT EXISTS catalog (id INTEGER PRIMARY KEY, body BLOB NOT NULL)")
        if "generation" not in {x[1] for x in db.execute("PRAGMA table_info(catalog)")}:
            db.execute("ALTER TABLE catalog ADD COLUMN generation INTEGER NOT NULL DEFAULT 1")
        db.execute("INSERT OR IGNORE INTO catalog(id,body) VALUES(1, ?)", (EMPTY,))
        db.execute("CREATE TABLE IF NOT EXISTS history (revision INTEGER PRIMARY KEY, body BLOB NOT NULL, "
                   "saved TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)")


def valid(body):
    def text(value):
        return isinstance(value, str) and len(value) <= 16384

    def time(value):
        return type(value) is int and 0 <= value <= 2 ** 64

    data = json.loads(body.decode())
    json.dumps(data, ensure_ascii=False, allow_nan=False).encode()
    if (not isinstance(data, dict) or data.get("format") != "xvdata-recordings/1"
            or not isinstance(data.get("recordings"), list) or len(data["recordings"]) > 1000):
        return False
    seen = set()
    for item in data["recordings"]:
        if not isinstance(item, dict):
            return False
        url = item.get("url")
        if not text(url) or re.search(r"[\\?#\x00-\x20\x7f]", url) or url in seen:
            return False
        loc = urlsplit(url)
        if not (re.match(r"^/[^/]", url) or (loc.scheme in ("http", "https") and loc.hostname
                                           and loc.username is None and loc.password is None)):
            return False
        seen.add(url)
        start, end = item.get("start"), item.get("end")
        if (not text(item.get("tag")) or not isinstance(item.get("topics"), list)
                or not all(map(text, item["topics"])) or not time(start) or not time(end)
                or start > end or not isinstance(item.get("events", []), list)):
            return False
        for event in item.get("events", []):
            if not isinstance(event, dict) or not text(event.get("note")):
                return False
            a = event.get("timeNs")
            b = event.get("t1Ns", a)
            if not time(a) or not time(b) or not start <= a <= b <= end:
                return False
    return True


def extends(body, old):
    # Editors contribute new recordings and annotations. They cannot silently
    # revoke or overwrite an existing recording or another member's event.
    incoming = {r["url"]: r for r in json.loads(body)["recordings"]}
    for row in json.loads(old)["recordings"]:
        new = incoming.get(row["url"])
        if not new or any(row[k] != new[k] for k in ("start", "end", "topics")):
            return False
        if row["tag"] and new["tag"] != row["tag"]:
            return False
        events = {json.dumps(e, sort_keys=True) for e in new.get("events", [])}
        if any(json.dumps(e, sort_keys=True) not in events for e in row.get("events", [])):
            return False
    return True


def delta(previous, version, latest):
    """Only send changed rows. Index references preserve order and deletions."""
    rows = json.loads(previous)["recordings"]
    lookup = {r["url"]: i for i, r in enumerate(rows)}
    sequence = []
    for row in json.loads(latest)["recordings"]:
        i = lookup.get(row["url"])
        sequence.append(i if i is not None and rows[i] == row else row)
    return json.dumps(dict(format="traxis-delta/1", base=version, sequence=sequence),
                      separators=(",", ":"), ensure_ascii=False).encode()


class Index(BaseHTTPRequestHandler):
    def role(self):
        if not self.server.roles:
            return "admin"  # standalone local mode
        key = self.headers.get("X-Traxis-Proxy", "")
        if not key.isascii() or not hmac.compare_digest(key, self.server.secret):
            return None
        try:
            # Re-read on every request so revoking access needs no restart.
            roles = json.loads(self.server.roles.read_text(encoding="utf-8"))
            user = self.headers.get("X-Traxis-User", "")
            role = roles.get(user) if user and isinstance(roles, dict) else None
            return role if role in ROLES else None
        except (OSError, ValueError, RecursionError):
            return None

    def reply(self, status, data=b"", version=None, role=None):
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json")
        if status not in (204, 304):
            self.send_header("Content-Length", str(len(data)))
        if version:
            self.send_header("ETag", version)
        if role:
            self.send_header("X-Traxis-Role", role)
        self.end_headers()
        if data:
            self.wfile.write(data)

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def do_GET(self):
        role = self.role()
        if not role:
            return self.reply(403)
        db = self.server.db
        if self.path == PATH:
            data, generation = current(db)
            tag = etag(data, generation)
            if self.headers.get("If-None-Match") == tag:
                return self.reply(304, version=tag, role=role)
            base = self.headers.get("X-Traxis-Delta", "")
            match = re.fullmatch(r'"([1-9][0-9]{0,17})-[0-9a-f]{64}"', base)
            if match:
                prior = db.execute("SELECT body FROM history WHERE revision=?", match.groups()).fetchone()
                if prior and etag(prior[0], match[1]) == base:
                    patch = delta(prior[0], base, data)
                    if len(patch) < len(data):
                        return self.reply(200, patch, tag, role)
            return self.reply(200, data, tag, role)
        if role != "admin":
            return self.reply(403)
        if self.path == PATH + "?history":
            rows = db.execute("SELECT revision,saved FROM history ORDER BY revision DESC")
            return self.reply(200, json.dumps([dict(id=i, saved=s) for i, s in rows]).encode())
        match = re.fullmatch(re.escape(PATH) + r"\?revision=([1-9][0-9]{0,17})", self.path)
        if match:
            row = db.execute("SELECT body FROM history WHERE revision=?", match.groups()).fetchone()
            if row:
                return self.reply(200, row[0])
        self.reply(404)

    def do_PUT(self):
        role = self.role()
        if role not in ("editor", "admin"):
            return self.reply(403)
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
            if len(body) != size or not valid(body):
                return self.reply(400)
        except (ValueError, RecursionError):
            return self.reply(400)
        with self.server.db as db:
            db.execute("BEGIN IMMEDIATE")
            old, generation = current(db)
            if self.headers["If-Match"] != etag(old, generation):
                return self.reply(412)
            if role != "admin" and not extends(body, old):
                return self.reply(403)
            db.execute("INSERT INTO history(revision,body) VALUES(?,?)", (generation, old))
            db.execute("DELETE FROM history WHERE revision<=?", (generation-32,))
            db.execute("UPDATE catalog SET body=?,generation=generation+1 WHERE id=1", (body,))
        self.reply(204, version=etag(body, generation+1))


def backup(db, destination):
    os.close(os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    with sqlite3.connect(destination) as copy:
        db.backup(copy)
    copy.close()


def restore(source, destination):
    """Accept only validated metadata rows, never copy triggers or replace a live DB."""
    with sqlite3.connect(source.resolve().as_uri()+"?mode=ro", uri=True) as original:
        original.execute("PRAGMA trusted_schema=OFF")
        original.execute("BEGIN")
        if original.execute("PRAGMA integrity_check(1)").fetchone() != ("ok",):
            raise ValueError("Backup integrity check failed")
        body, generation = current(original)
        history = original.execute("SELECT revision,body,saved FROM history ORDER BY revision DESC LIMIT 33").fetchall()
    original.close()
    if (type(generation) is not int or generation <= 0 or len(history) > 32 or
            any(type(i) is not int or i != generation-1-offset or i < 1 or
                not isinstance(saved, str) or len(saved) > 32
                for offset, (i, _, saved) in enumerate(history))):
        raise ValueError("Invalid revision history")
    for data in [body, *(r[1] for r in history)]:
        if not isinstance(data, bytes) or len(data) > LIMIT or not valid(data):
            raise ValueError("Invalid recording catalog")
    os.close(os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    try:
        with sqlite3.connect(destination) as result:
            initialize(result)
            result.executemany("INSERT INTO history(revision,body,saved) VALUES(?,?,?)", history)
            result.execute("UPDATE catalog SET body=?, generation=? WHERE id=1", (body, generation))
        result.close()
    except Exception:
        destination.unlink(missing_ok=True)
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--roles", type=Path, help="JSON mapping proxy user IDs to reader, editor or admin")
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument("--restore-from", type=Path, help="validate a backup and restore to a NEW database, then exit")
    actions.add_argument("--backup", type=Path, help="write a consistent snapshot to a new file and exit")
    args = parser.parse_args()
    secret = os.environ.get("TRAXIS_TEAM_PROXY_SECRET", "")
    if args.roles and not (args.backup or args.restore_from) and (len(secret) < 32 or not secret.isascii()):
        parser.error("--roles requires TRAXIS_TEAM_PROXY_SECRET (at least 32 ASCII characters)")
    if args.restore_from:
        restore(args.restore_from, Path(args.database))
    elif args.backup:
        with sqlite3.connect(Path(args.database).resolve().as_uri()+"?mode=ro", uri=True) as db:
            backup(db, args.backup)
    else:
        with HTTPServer(("127.0.0.1", args.port), Index) as server:
            server.roles, server.secret = args.roles, secret
            server.db = sqlite3.connect(args.database)
            initialize(server.db)
            server.serve_forever()
