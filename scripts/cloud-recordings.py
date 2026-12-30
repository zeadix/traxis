"""Optional private recording library. Bind to loopback behind a same-origin identity proxy."""
import argparse
from binascii import crc32
from contextlib import closing, nullcontext
from datetime import datetime, timezone
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import shutil
import struct
import tempfile
import threading
import time
from urllib.parse import parse_qs, unquote, urlsplit
import uuid
from zipfile import BadZipFile, ZIP_STORED, ZipFile

import cloud_layout
from cloud_search import MessageSearch
import cloud_thumbnail
from cloud_thumbnail_jobs import BATCH_SIZE, ThumbnailBackfill
from cloud_storage import ObjectChanged, S3Objects

API = "/cloud/api/recordings"
CLIPS = "/cloud/api/clips"
LAYOUTS = "/cloud/api/layouts"
MEDIA = "/cloud/media/"
ID = r"[0-9a-f]{32}"
CHUNK = 1024 * 1024
BODY_LIMIT = 4096
ROLES = {"reader", "editor", "admin"}
MCAP_MAGIC = b"\x89MCAP0\r\n"
CLIP_TTL = 7 * 24 * 3600
CLIP_MAX_SECONDS = 31 * 24 * 3600


def json_bytes(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()


def clean_name(value):
    name = unquote(value, errors="strict")
    ext = Path(name).suffix.lower()
    if (not name or len(name) > 180 or ext not in {".mcap", ".xvp"} or
            re.search(r"[/\\\x00-\x1f\x7f]", name)):
        raise ValueError("Expected an XVP or MCAP filename")
    return name, ext[1:]


def clean_tags(value):
    if not isinstance(value, list) or len(value) > 16:
        raise ValueError("Invalid tags")
    tags = []
    for tag in value:
        if not isinstance(tag, str) or not (tag := tag.strip()) or len(tag) > 64 or not tag.isprintable():
            raise ValueError("Invalid tag")
        if tag not in tags:
            tags.append(tag)
    return tags


def validate_recording(file, kind, size):
    if kind == "mcap":
        file.seek(0)
        if size < 32 or file.read(len(MCAP_MAGIC)) != MCAP_MAGIC:
            return False
        file.seek(-len(MCAP_MAGIC), os.SEEK_END)
        return file.read(len(MCAP_MAGIC)) == MCAP_MAGIC
    file.seek(0)
    if not file.read(4) == b"PK\x03\x04":
        return False
    file.seek(-min(size, 65557), os.SEEK_END)
    tail = file.read()
    end = tail.rfind(b"PK\x05\x06")
    if end < 0 or len(tail) - end < 22 or struct.unpack_from("<H", tail, end + 20)[0] != len(tail) - end - 22:
        return False
    limit = struct.unpack_from("<I", tail, end + 12)[0]
    locator = end - 20
    if locator >= 0 and tail[locator:locator + 4] == b"PK\x06\x07":
        offset = struct.unpack_from("<Q", tail, locator + 8)[0]
        if offset != size - len(tail) + locator - 56:
            return False
        file.seek(offset)
        record = file.read(56)
        if record[:4] != b"PK\x06\x06":
            return False
        limit = struct.unpack_from("<Q", record, 40)[0]
    if limit > 4 * CHUNK:
        return False
    try:
        with ZipFile(file) as package:
            entries = package.infolist()
            return (len(entries) <= 32768 and len({entry.filename for entry in entries}) == len(entries)
                    and all(entry.compress_type == ZIP_STORED for entry in entries)
                    and {"manifest.json", "index.bin"}.issubset(package.namelist()))
    except (BadZipFile, RuntimeError, NotImplementedError, OSError, ValueError, UnicodeError):
        return False


PNG = b"\x89PNG\r\n\x1a\n"
THUMB_MAX = 512 * 1024
THUMB_QUOTA = 20 * 1024 * 1024


def thumbnail_png(raw):
    # Keep the image and palette only. Strip EXIF, comments and profiles
    # from thumbnails without ever inflating an untrusted compressed image.
    if not raw.startswith(PNG) or len(raw) > THUMB_MAX:
        raise ValueError("Expected PNG")
    chunks = [PNG]
    offset = len(PNG)
    has_data = False
    while offset + 12 <= len(raw):
        size = int.from_bytes(raw[offset:offset + 4], "big")
        kind = raw[offset + 4:offset + 8]
        end = offset + 8 + size
        if end + 4 > len(raw) or crc32(raw[offset + 4:end]) != int.from_bytes(raw[end:end + 4], "big"):
            raise ValueError("Invalid PNG chunk")
        if offset == len(PNG):
            if kind != b"IHDR" or size != 13:
                raise ValueError("Missing PNG header")
            width = int.from_bytes(raw[offset + 8:offset + 12], "big")
            height = int.from_bytes(raw[offset + 12:offset + 16], "big")
            if not (0 < width <= 1024 and 0 < height <= 1024):
                raise ValueError("Thumbnail size")
        elif kind == b"IHDR":
            raise ValueError("Duplicate PNG header")
        if kind in (b"IHDR", b"IDAT", b"PLTE", b"tRNS", b"IEND"):
            chunks.append(raw[offset:end + 4])
        elif not kind[:1].islower():
            raise ValueError("Unknown critical PNG chunk")
        has_data |= kind == b"IDAT" and size > 0
        offset = end + 4
        if kind == b"IEND" and not size and has_data and offset == len(raw):
            return b"".join(chunks)
    raise ValueError("Incomplete PNG")


def byte_range(header, size):
    if header is None:
        return 0, size - 1
    match = re.fullmatch(r"bytes=(\d{0,18})-(\d{0,18})", header, re.ASCII)
    if not match or not any(match.groups()):
        raise ValueError("Invalid range")
    first, last = match.groups()
    if not first:
        suffix = int(last)
        if suffix <= 0:
            raise ValueError("Invalid suffix")
        return max(0, size - suffix), size - 1
    start = int(first)
    end = min(int(last), size - 1) if last else size - 1
    if start > end:
        raise ValueError("Unsatisfiable range")
    return start, end


def initialize(db):
    db.executescript("""PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS recordings (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, tags TEXT NOT NULL,
      bytes INTEGER NOT NULL, digest TEXT NOT NULL, owner TEXT NOT NULL, created TEXT NOT NULL,
      search TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS s3_configuration (
      id INTEGER PRIMARY KEY CHECK (id=1), identity TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS s3_recordings (
      id TEXT PRIMARY KEY REFERENCES recordings(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS s3_pending (
      id TEXT PRIMARY KEY, bytes INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, actor TEXT NOT NULL,
      action TEXT NOT NULL, recording TEXT NOT NULL, details TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS clips (
      id TEXT PRIMARY KEY, recording TEXT NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
      owner TEXT NOT NULL, start REAL NOT NULL, end REAL NOT NULL, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS clips_for_recording ON clips(recording);
    CREATE INDEX IF NOT EXISTS clips_expiry ON clips(expires);
    CREATE TABLE IF NOT EXISTS thumbnails (
      recording TEXT PRIMARY KEY REFERENCES recordings(id) ON DELETE CASCADE,
      image BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS layouts (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, layout TEXT NOT NULL,
      bytes INTEGER NOT NULL, owner TEXT NOT NULL, created TEXT NOT NULL);""")


def public(row):
    ident, name, kind, tags, length, _, _, created, _ = row
    return dict(id=ident, name=name, tags=json.loads(tags), bytes=length, createdAt=created,
                url=MEDIA + ident + "/recording." + kind)


def audit(db, actor, action, ident, details=""):
    db.execute("INSERT INTO audit(actor,action,recording,details) VALUES(?,?,?,?)",
               (actor, action, ident, details))


def clip_seconds(value):
    return type(value) in (int, float) and 0 <= value <= CLIP_MAX_SECONDS and math.isfinite(value)


def clip_record(id_, recording, start, end, expires):
    expiry = datetime.fromtimestamp(expires, timezone.utc).isoformat()
    return dict(id=id_, url=public(recording)["url"], start=start, end=end, expiresAt=expiry)


class RecordingServer(ThreadingHTTPServer):
    # Close the library lock only after in-flight requests finish.
    daemon_threads = False

    def __init__(self, address, root, roles, secret, max_upload_bytes, quota_bytes, objects=None, analysis_cli=None):
        self.root = root
        self.roles = roles
        self.secret = secret
        self.max_upload_bytes = max_upload_bytes
        self.quota_bytes = quota_bytes
        self.storage_lock = threading.Lock()
        self.reserved = 0
        self.uploads = threading.BoundedSemaphore(2)
        self.objects = objects
        self.analysis_cli = analysis_cli
        self.posters = threading.BoundedSemaphore(1)
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        (root / "objects").mkdir(mode=0o700, exist_ok=True)
        self.service_lock = sqlite3.connect(root / "service-lock.sqlite", timeout=0)
        try:
            # Recovery must never treat another running service's upload as
            # abandoned, even when it binds to a different port.
            try:
                self.service_lock.execute("BEGIN EXCLUSIVE")
            except sqlite3.OperationalError as error:
                raise ValueError("Could not lock the private library; check for an active service") from error
            with closing(self.database()) as db:
                initialize(db)
                self.configure_storage(db)
            super().__init__(address, Recordings)
            self.search = MessageSearch(self, analysis_cli)
            self.backfill = ThumbnailBackfill(self, thumbnail_png, audit, THUMB_QUOTA)
        except Exception:
            self.service_lock.close()
            raise

    def server_close(self):
        try:
            super().server_close()
            self.backfill.close()
            self.search.close()
        finally:
            self.service_lock.close()

    def database(self):
        db = sqlite3.connect(self.root / "recordings.sqlite", timeout=5)
        db.execute("PRAGMA foreign_keys=ON")
        return db

    def path_for(self, ident):
        return self.root / "objects" / ident

    def role_for(self, user):
        try:
            roles = json.loads(self.roles.read_bytes())
            role = roles.get(user) if isinstance(roles, dict) else None
            return role if role in ROLES else ""
        except (OSError, ValueError, TypeError, RecursionError):
            return ""

    def configure_storage(self, db):
        saved = db.execute("SELECT identity FROM s3_configuration WHERE id=1").fetchone()
        identity = self.objects.identity if self.objects else None
        pending = db.execute("SELECT id FROM s3_pending ORDER BY id").fetchall()
        active = db.execute("SELECT 1 FROM s3_recordings LIMIT 1").fetchone()
        if (pending or active) and (saved is None or saved[0] != identity):
            raise ValueError("Use the S3 bucket, prefix and endpoint already associated with this library")
        if identity is not None:
            with db:
                db.execute("INSERT OR REPLACE INTO s3_configuration VALUES(1,?)", (identity,))
            for ident, in pending:
                for path in self.path_for(ident).parent.glob(f".upload-{ident}-*"):
                    path.unlink(missing_ok=True)
                if not self.clean_s3(ident):
                    break

    def clean_s3(self, ident, delete_object=True):
        """Clear an abandoned upload or finish a committed deletion."""
        with closing(self.database()) as db:
            if not db.execute("SELECT 1 FROM s3_pending WHERE id=?", (ident,)).fetchone():
                return True
            if delete_object:
                try:
                    self.objects.delete(ident)
                except OSError:
                    return False  # The quota stays reserved until deletion can be retried.
            with db:
                db.execute("DELETE FROM s3_pending WHERE id=?", (ident,))
        return True


class Recordings(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(30)

    def log_message(self, _format, *_args):
        pass  # Never write labels, search terms, filenames or assertion headers to stdout.

    def identity(self):
        key = self.headers.get("X-Traxis-Proxy", "")
        user = self.headers.get("X-Traxis-User", "")
        if not key.isascii() or not hmac.compare_digest(key, self.server.secret):
            return "", ""
        if not user or len(user) > 128 or not user.isprintable():
            return "", ""
        role = self.server.role_for(user)
        return (user, role) if role else ("", "")

    def reply(self, status, value=None, headers=(), *, image=None):
        data = image if image is not None else json_bytes(value) if value is not None else b""
        self.send_response(status)
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Referrer-Policy", "no-referrer")
        if data and image is None:
            self.send_header("Content-Type", "application/json")
        if status not in (204, 304) and not any(key == "Content-Length" for key, _ in headers):
            self.send_header("Content-Length", str(len(data)))
        for key, val in headers:
            self.send_header(key, val)
        self.end_headers()
        if data and self.command != "HEAD":
            self.wfile.write(data)

    def list_recordings(self, user, role, query):
        raw = parse_qs(query, max_num_fields=4)
        search = raw.get("q", [""])[0].strip().casefold()
        if len(search) > 256:
            return self.reply(400)
        with closing(self.server.database()) as db:
            args = tuple(search.split())
            predicates = " AND ".join("instr(search,?) > 0" for _ in args) or "1"
            rows = db.execute(f"""SELECT recordings.*, EXISTS(SELECT 1 FROM thumbnails WHERE recording=recordings.id),
                              status FROM recordings LEFT JOIN thumbnail_backfill ON thumbnail_backfill.id=recordings.id
                              WHERE {predicates} ORDER BY created DESC,recordings.id LIMIT 201""", args).fetchall()
        recordings, candidates, retries, states = [], [], [], {}
        for *row, has_thumbnail, status in rows[:200]:
            recordings.append(dict(public(row), hasThumbnail=bool(has_thumbnail)))
            if not has_thumbnail:
                if status:
                    states[row[0]] = "unavailable" if status == "missing-decoder" else status
                if status in (None, "retry") and self.server.backfill.allowed(user, role, row[6]):
                    (candidates if status is None else retries).append(row[0])
        self.reply(200, dict(role=role, recordings=recordings, truncated=len(rows) > 200,
                             thumbnailBackfill=dict(candidates=candidates + retries, states=states, batchSize=BATCH_SIZE)))

    def read(self, user, ident, kind):
        with closing(self.server.database()) as db:
            row = db.execute("""SELECT bytes,digest,EXISTS(SELECT 1 FROM s3_recordings WHERE id=recordings.id)
                              FROM recordings WHERE id=? AND kind=?""", (ident, kind)).fetchone()
        if not row:
            return self.reply(404)
        size, digest, remote = row
        etag = '"' + digest + '"'
        headers = [("ETag", etag), ("Accept-Ranges", "bytes"), ("Content-Type", "application/octet-stream"),
                   ("Content-Disposition", 'attachment; filename="recording.' + kind + '"')]
        status = 304 if self.headers.get("If-None-Match") == etag else 200
        requested = self.headers.get("Range") if self.headers.get("If-Range", etag) == etag and status == 200 else None
        try:
            start, end = byte_range(requested, size)
            if requested:
                status = 206
                headers.append(("Content-Range", f"bytes {start}-{end}/{size}"))
        except ValueError:
            status = 416
            headers.append(("Content-Range", f"bytes */{size}"))
        read_body = self.command != "HEAD" and status in (200, 206)
        body = None
        try:
            if remote:
                store = self.server.objects
                if read_body:
                    body = store.get(ident, size, digest, (start, end) if requested else None)
                else:
                    store.head(ident, size, digest)
            else:
                body = self.server.path_for(ident).open("rb")
                if os.fstat(body.fileno()).st_size != size:
                    raise ObjectChanged("Local object size differs from the recording index")
                if read_body:
                    body.seek(start)
        except OSError as error:
            if body is not None:
                body.close()
            if isinstance(error, FileNotFoundError):
                return self.reply(404)
            if isinstance(error, ObjectChanged):
                return self.reply(409)
            raise
        with (closing(body) if body is not None else nullcontext()):
            if status in (304, 416):
                return self.reply(status, headers=headers)
            length = end - start + 1
            headers.append(("Content-Length", str(length)))
            with closing(self.server.database()) as db, db:
                audit(db, user, "head" if self.command == "HEAD" else "read", ident, f"{start}-{end}")
            self.reply(status, headers=headers)
            if read_body:
                try:
                    while length:
                        data = body.read(min(CHUNK, length))
                        if not data:
                            self.close_connection = True
                            break
                        self.wfile.write(data)
                        length -= len(data)
                except Exception:
                    # A broken SDK or client stream after headers cannot be
                    # replaced with a second HTTP response.
                    self.close_connection = True

    def read_thumbnail(self, user, ident):
        with closing(self.server.database()) as db, db:
            row = db.execute("SELECT image FROM thumbnails WHERE recording=?", (ident,)).fetchone()
            if not row:
                return self.reply(404)
            audit(db, user, "thumbnail-read", ident)
        self.reply(200, headers=[("Content-Type", "image/png")], image=row[0])

    def save_thumbnail(self, user, role, ident):
        length = self.length()
        if not 0 < length <= THUMB_MAX:
            return self.reply(413)
        if self.headers.get_content_type() != "image/png":
            return self.reply(415)
        with closing(self.server.database()) as db:
            row = db.execute("SELECT owner FROM recordings WHERE id=?", (ident,)).fetchone()
        if not row:
            return self.reply(404)
        if role != "admin" and row[0] != user:
            return self.reply(403)
        data = self.rfile.read(length)
        if len(data) != length:
            return self.reply(400)
        image = thumbnail_png(data)
        with closing(self.server.database()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM recordings WHERE id=?", (ident,)).fetchone():
                return self.reply(404)
            used = db.execute("SELECT coalesce(sum(length(image)),0) FROM thumbnails WHERE recording<>?", (ident,)).fetchone()[0]
            if used + len(image) > THUMB_QUOTA:
                return self.reply(507)
            db.execute("INSERT OR REPLACE INTO thumbnails VALUES(?,?)", (ident, image))
            db.execute("DELETE FROM thumbnail_backfill WHERE id=?", (ident,))
            audit(db, user, "thumbnail-save", ident)
        self.reply(204)

    def backfill_thumbnails(self, user, role):
        body = self.json_body()
        if body is None:
            return
        ids = body.get("ids")
        if (set(body) != {"ids"} or not isinstance(ids, list) or not 1 <= len(ids) <= BATCH_SIZE or
                any(not isinstance(ident, str) or not re.fullmatch(ID, ident) for ident in ids)):
            return self.reply(400)
        result = self.server.backfill.schedule(user, role, ids)
        self.reply(202 if result["queued"] else 200, result)

    def search_library(self):
        user, role = self.identity()
        if not role:
            return self.reply(403)
        query = self.json_body()
        if query is None:
            return
        term, recording_filter = query.get("q"), query.get("recordings", "")
        if set(query) - {"q", "recordings"} or not isinstance(term, str) or not isinstance(recording_filter, str):
            return self.reply(400)
        report = self.server.search.query_library(term.strip(), recording_filter.strip())
        for row in report["results"]:
            recording = row["recording"]
            recording["url"] = MEDIA + recording["id"] + "/recording." + recording.pop("kind")
        if report["status"] == "ready":
            with closing(self.server.database()) as db, db:
                audit(db, user, "library-message-search", "")
        self.reply(200, report)

    def search_messages(self, user, role, ident, rebuild=False):
        with closing(self.server.database()) as db:
            row = db.execute("""SELECT kind,bytes,digest,owner,
                              EXISTS(SELECT 1 FROM s3_recordings WHERE id=recordings.id)
                              FROM recordings WHERE id=?""", (ident,)).fetchone()
        if not row:
            return self.reply(404)
        kind, size, digest, owner, remote = row
        if rebuild:
            if role != "admin" and owner != user:
                return self.reply(403)
            status = self.server.search.schedule(ident, kind, size,
                None if remote else self.server.path_for(ident), digest if remote else None)
            return self.reply(200, dict(status=status))
        query = self.json_body()
        if query is None:
            return
        if set(query) != {"q"} or not isinstance(query["q"], str):
            return self.reply(400)
        term = query["q"].strip()
        response = self.server.search.query(ident, size, term)
        response["canIndex"] = role == "admin" or (role == "editor" and owner == user)
        if response["status"] == "ready":
            with closing(self.server.database()) as db, db:
                audit(db, user, "message-search", ident)
        self.reply(200, response)

    def get(self):
        user, role = self.identity()
        if not role:
            return self.reply(403)
        request = urlsplit(self.path)
        if request.path == API and self.command == "GET":
            return self.list_recordings(user, role, request.query)
        if request.path == LAYOUTS and self.command == "GET" and not request.query:
            return self.list_layouts(user, role)
        layout = re.fullmatch(LAYOUTS + f"/({ID})", request.path)
        if layout and self.command == "GET" and not request.query:
            return self.download_layout(user, layout[1])
        thumbnail = re.fullmatch(API + f"/({ID})/thumbnail", request.path)
        if thumbnail and self.command == "GET" and not request.query:
            return self.read_thumbnail(user, thumbnail[1])
        clip = re.fullmatch(CLIPS + f"/({ID})", request.path)
        if clip and self.command == "GET" and not request.query:
            return self.resolve_clip(user, clip[1])
        match = re.fullmatch(MEDIA + f"({ID})/recording\\.(xvp|mcap)", request.path)
        if match and not request.query:
            return self.read(user, *match.groups())
        self.reply(404)

    def do_GET(self):
        self.run_request(self.get)

    def do_HEAD(self):
        self.run_request(self.get)

    def length(self):
        raw = self.headers.get("Content-Length", "")
        if self.headers.get("Transfer-Encoding") or not re.fullmatch(r"[0-9]{1,18}", raw):
            return 0
        return int(raw)

    def upload(self, user):
        length = self.length()
        if not 0 < length <= self.server.max_upload_bytes:
            return self.reply(413)
        if self.headers.get_content_type() != "application/octet-stream":
            return self.reply(415)
        name, kind = clean_name(self.headers.get("X-Traxis-Filename", ""))
        tags = clean_tags(json.loads(unquote(self.headers.get("X-Traxis-Tags", "%5B%5D"), errors="strict")))
        server = self.server
        if not server.uploads.acquire(blocking=False):
            return self.reply(429)
        try:
            self.store_upload(user, name, kind, tags, length)
        finally:
            server.uploads.release()

    def json_body(self, limit=BODY_LIMIT):
        length = self.length()
        if not 0 < length <= limit:
            self.reply(413)
        elif self.headers.get_content_type() != "application/json":
            self.reply(415)
        else:
            data = self.rfile.read(length)
            if len(data) != length:
                raise ValueError("Incomplete request")
            payload = json.loads(data)
            if not isinstance(payload, dict):
                raise ValueError("Expected a JSON object")
            return payload
        return None

    def list_layouts(self, user, role):
        with closing(self.server.database()) as db:
            rows = db.execute("SELECT id,name,bytes,owner,created FROM layouts ORDER BY created DESC,id").fetchall()
        self.reply(200, dict(role=role, layouts=[dict(id=ident, name=name, bytes=size, createdAt=created,
                                                    canRemove=role == "admin" or (role == "editor" and owner == user))
                                                 for ident, name, size, owner, created in rows]))

    def create_layout(self, user):
        body = self.json_body(cloud_layout.MAX_BYTES)
        if body is None:
            return
        if set(body) != {"name", "layout"} or not isinstance(body["name"], str):
            return self.reply(400)
        name = cloud_layout.text(body["name"].strip(), 96)
        payload = json_bytes(cloud_layout.passive_layout(body["layout"]))
        size = len(payload)
        if size > cloud_layout.MAX_BYTES:
            return self.reply(413)
        ident = uuid.uuid4().hex
        created = datetime.now(timezone.utc).isoformat()
        with closing(self.server.database()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            items, stored = db.execute("SELECT count(*),coalesce(sum(bytes),0) FROM layouts").fetchone()
            if items >= cloud_layout.MAX_ITEMS or stored + size > cloud_layout.QUOTA:
                return self.reply(507)
            db.execute("INSERT INTO layouts VALUES(?,?,?,?,?,?)", (ident, name, payload.decode(), size, user, created))
            audit(db, user, "layout-publish", ident, str(size))
        self.reply(201, dict(id=ident, name=name, bytes=size, createdAt=created, canRemove=True))

    def download_layout(self, user, ident):
        with closing(self.server.database()) as db, db:
            row = db.execute("SELECT layout FROM layouts WHERE id=?", (ident,)).fetchone()
            if row is None:
                return self.reply(404)
            audit(db, user, "layout-download", ident)
        self.reply(200, json.loads(row[0]), headers=[("Content-Disposition", 'attachment; filename="team-layout.xvlayout.json"')])

    def delete_layout(self, user, role, ident):
        with closing(self.server.database()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT owner FROM layouts WHERE id=?", (ident,)).fetchone()
            if row is None:
                return self.reply(404)
            if role != "admin" and row[0] != user:
                return self.reply(403)
            db.execute("DELETE FROM layouts WHERE id=?", (ident,))
            audit(db, user, "layout-delete", ident)
        self.reply(204)

    def create_clip(self, user, recording):
        body = self.json_body()
        if body is None:
            return
        if set(body) != {"start", "end"}:
            return self.reply(400)
        start, end = body["start"], body["end"]
        if not clip_seconds(start) or not clip_seconds(end) or start >= end:
            return self.reply(400)
        id_ = uuid.uuid4().hex
        now = int(time.time())
        expires = now + CLIP_TTL
        with closing(self.server.database()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM recordings WHERE id=?", (recording,)).fetchone()
            if not row:
                return self.reply(404)
            db.execute("DELETE FROM clips WHERE expires<=?", (now,))
            if (db.execute("SELECT count(*) FROM clips WHERE recording=?", (recording,)).fetchone()[0] >= 256 or
                    db.execute("SELECT count(*) FROM clips").fetchone()[0] >= 10000):
                return self.reply(429)
            db.execute("INSERT INTO clips VALUES(?,?,?,?,?,?)", (id_, recording, user, start, end, expires))
            audit(db, user, "clip-create", recording, id_)
        self.reply(201, clip_record(id_, row, start, end, expires))

    def resolve_clip(self, user, id_):
        with closing(self.server.database()) as db, db:
            clip = db.execute("SELECT recording,start,end,expires FROM clips WHERE id=? AND expires>?",
                              (id_, int(time.time()))).fetchone()
            if not clip:
                return self.reply(404)
            row = db.execute("SELECT * FROM recordings WHERE id=?", (clip[0],)).fetchone()
            if not row:
                return self.reply(404)
            audit(db, user, "clip-open", clip[0], id_)
        self.reply(200, clip_record(id_, row, *clip[1:]))

    def delete_clip(self, user, role, id_):
        with closing(self.server.database()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            clip = db.execute("SELECT recording,owner FROM clips WHERE id=?", (id_,)).fetchone()
            if not clip:
                return self.reply(404)
            if user != clip[1] and role != "admin":
                return self.reply(403)
            db.execute("DELETE FROM clips WHERE id=?", (id_,))
            audit(db, user, "clip-delete", clip[0], id_)
        self.reply(204)

    def store_upload(self, user, name, kind, tags, length):
        server = self.server
        ident = uuid.uuid4().hex
        target = server.path_for(ident)
        objects = server.objects
        with server.storage_lock, closing(server.database()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            stored = db.execute("""SELECT
                (SELECT coalesce(sum(bytes),0) FROM recordings) +
                (SELECT coalesce(sum(bytes),0) FROM s3_pending)""").fetchone()[0]
            if stored + server.reserved + length > server.quota_bytes:
                return self.reply(507)
            if objects:
                # If the process stops after the PUT, the unlisted object can
                # still be found and removed by its generated identifier.
                db.execute("INSERT INTO s3_pending VALUES(?,?)", (ident, length))
            else:
                server.reserved += length
        temporary = None
        attempted = False
        try:
            fd, temporary = tempfile.mkstemp(prefix=f".upload-{ident}-", dir=target.parent)
            digest = hashlib.sha256()
            with os.fdopen(fd, "w+b") as file:
                remaining = length
                while remaining:
                    data = self.rfile.read(min(CHUNK, remaining))
                    if not data:
                        return self.reply(400)
                    file.write(data)
                    digest.update(data)
                    remaining -= len(data)
                if not validate_recording(file, kind, length):
                    return self.reply(415)
                file.flush()
                os.fsync(file.fileno())
            poster = None
            if server.posters.acquire(blocking=False):
                try:
                    candidate = cloud_thumbnail.generate(Path(temporary), kind, server.analysis_cli)
                    if candidate:
                        poster = thumbnail_png(candidate)
                except (OSError, ValueError):
                    pass  # A preview failure must never reject a recording.
                finally:
                    server.posters.release()
            created = datetime.now(timezone.utc).isoformat()
            searchable = " ".join([name, *tags]).casefold()
            row = (ident, name, kind, json_bytes(tags).decode(), length, digest.hexdigest(), user, created, searchable)
            if objects:
                attempted = True
                objects.put(temporary, ident, row[5])
                objects.head(ident, length, row[5])
            try:
                with server.storage_lock, closing(server.database()) as db, db:
                    if not objects:
                        os.replace(temporary, target)
                    db.execute("INSERT INTO recordings VALUES(?,?,?,?,?,?,?,?,?)", row)
                    if objects:
                        db.execute("INSERT INTO s3_recordings VALUES(?)", (ident,))
                        db.execute("DELETE FROM s3_pending WHERE id=?", (ident,))
                    if poster and db.execute("SELECT coalesce(sum(length(image)),0) FROM thumbnails").fetchone()[0] + len(poster) <= THUMB_QUOTA:
                        db.execute("INSERT INTO thumbnails VALUES(?,?)", (ident, poster))
                    audit(db, user, "upload", ident, str(length))
            except (OSError, sqlite3.Error):
                if not objects:
                    target.unlink(missing_ok=True)
                raise
            server.search.schedule(ident, kind, length, temporary if objects else target)
        finally:
            try:
                if temporary is not None:
                    Path(temporary).unlink(missing_ok=True)
            finally:
                if objects:
                    server.clean_s3(ident, attempted)
                else:
                    with server.storage_lock:
                        server.reserved -= length
        self.reply(201, public(row))

    def modify(self):
        user, role = self.identity()
        if role not in ("editor", "admin"):
            return self.reply(403)
        if self.path == API + "/thumbnail-backfill" and self.command == "POST":
            return self.backfill_thumbnails(user, role)
        thumbnail = re.fullmatch(API + f"/({ID})/thumbnail", self.path)
        if thumbnail and self.command == "POST":
            return self.save_thumbnail(user, role, thumbnail[1])
        search = re.fullmatch(API + f"/({ID})/messages", self.path)
        if search and self.command == "POST":
            return self.search_messages(user, role, search[1], rebuild=True)
        if self.command == "POST" and self.path == API:
            return self.upload(user)
        if self.command == "POST" and self.path == LAYOUTS:
            return self.create_layout(user)
        if self.command == "POST":
            clip = re.fullmatch(API + f"/({ID})/clips", self.path)
            return self.create_clip(user, clip[1]) if clip else self.reply(404)
        if self.command == "DELETE":
            clip = re.fullmatch(CLIPS + f"/({ID})", self.path)
            if clip:
                return self.delete_clip(user, role, clip[1])
            layout = re.fullmatch(LAYOUTS + f"/({ID})", self.path)
            if layout:
                return self.delete_layout(user, role, layout[1])
        match = re.fullmatch(API + f"/({ID})", self.path)
        if not match:
            return self.reply(404)
        ident = match[1]
        if self.command == "DELETE":
            if role != "admin":
                return self.reply(403)
            with self.server.storage_lock, closing(self.server.database()) as db:
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    row = db.execute("""SELECT bytes,EXISTS(SELECT 1 FROM s3_recordings WHERE id=recordings.id)
                                      FROM recordings WHERE id=?""", (ident,)).fetchone()
                    if row is None:
                        return self.reply(404)
                    size, remote = row
                    db.execute("DELETE FROM recordings WHERE id=?", (ident,))
                    if remote:
                        db.execute("INSERT INTO s3_pending VALUES(?,?)", (ident, size))
                    audit(db, user, "delete", ident)
                if not remote:
                    self.server.path_for(ident).unlink(missing_ok=True)
            return self.reply(202 if remote and not self.server.clean_s3(ident) else 204)
        raw = self.json_body()
        if raw is None:
            return
        if set(raw) != {"tags"}:
            return self.reply(400)
        tags = clean_tags(raw["tags"])
        with closing(self.server.database()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM recordings WHERE id=?", (ident,)).fetchone()
            if not row:
                return self.reply(404)
            if role != "admin" and user != row[6]:
                return self.reply(403)
            db.execute("UPDATE recordings SET tags=?,search=? WHERE id=?",
                       (json_bytes(tags).decode(), " ".join([row[1], *tags]).casefold(), ident))
            audit(db, user, "tag", ident)
            result = db.execute("SELECT * FROM recordings WHERE id=?", (ident,)).fetchone()
        self.reply(200, public(result))

    def run_request(self, action):
        try:
            action()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except TimeoutError:
            self.reply(408)
        except (ValueError, RecursionError):
            self.reply(400)
        except (OSError, sqlite3.Error):
            self.reply(503)

    def do_POST(self):
        if self.path == API + "/message-search":
            return self.run_request(self.search_library)
        search = re.fullmatch(API + f"/({ID})/message-search", self.path)
        if search:
            user, role = self.identity()
            if not role:
                return self.reply(403)
            return self.run_request(lambda: self.search_messages(user, role, search[1]))
        self.run_request(self.modify)

    def do_PATCH(self):
        self.run_request(self.modify)

    def do_DELETE(self):
        self.run_request(self.modify)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("root", type=Path, help="Private recording storage directory")
    cli.add_argument("--roles", type=Path, required=True, help="JSON mapping authenticated user IDs to roles")
    cli.add_argument("--port", type=int, default=8766)
    cli.add_argument("--max-upload-bytes", type=int, default=1024**3)
    cli.add_argument("--quota-bytes", type=int, default=20 * 1024**3)
    cli.add_argument("--s3-bucket", help="Store new recording bytes in this private S3-compatible bucket")
    cli.add_argument("--s3-prefix", default="traxis-private", help="Dedicated object key prefix")
    cli.add_argument("--s3-endpoint", help="Override the AWS endpoint for an S3-compatible service")
    cli.add_argument("--s3-region", help="Override the AWS SDK region, e.g. 'auto' for Cloudflare R2")
    cli.add_argument("--analysis-cli", default=shutil.which("xvdata"),
                     help="Use this installed xvdata executable for camera previews and recording analysis")
    args = cli.parse_args()
    secret = os.environ.get("TRAXIS_CLOUD_PROXY_SECRET", "")
    if len(secret) < 32 or not secret.isascii():
        cli.error("TRAXIS_CLOUD_PROXY_SECRET must be at least 32 ASCII characters")
    if not 0 < args.max_upload_bytes <= args.quota_bytes:
        cli.error("Upload and storage limits must be positive")
    if not args.s3_bucket and (args.s3_endpoint or args.s3_region or args.s3_prefix != "traxis-private"):
        cli.error("S3 options require --s3-bucket")
    try:
        objects = (S3Objects.connect(args.s3_bucket, args.s3_prefix, args.s3_endpoint, args.s3_region)
                   if args.s3_bucket else None)
        server = RecordingServer(("127.0.0.1", args.port), args.root, args.roles, secret,
                                 args.max_upload_bytes, args.quota_bytes, objects, args.analysis_cli)
    except ValueError as error:
        cli.error(str(error))
    with server:
        server.serve_forever()


if __name__ == "__main__":
    main()
