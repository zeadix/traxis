"""Private recording body index. A single bounded worker handles native decoding."""
from contextlib import closing
from pathlib import Path
import json
import os
import re
import shutil
import sqlite3
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor

from cloud_thumbnail import bounded_exec

MAX_INPUT = 512 * 1024 * 1024
CAPACITY = 64 * 1024 * 1024
MAX_BYTES = 8 * 1024 * 1024
TIME = re.compile(r"[0-9]{1,20}")


def search_term(term):
    if not term or len(term) > 160 or not term.isprintable():
        raise ValueError("Invalid search query")
    return term.casefold()


def match_result(stamp, topic, body, position, origin):
    offset = (int(stamp) - int(origin)) / 1e9 if origin else None
    # Case folding can expand characters. Locate the start in the original.
    original, folded = 0, 0
    while original < len(body) and folded < position - 1:
        folded += len(body[original].casefold())
        original += 1
    start = max(0, original - 100)
    stop = min(len(body), original + 200)
    snippet = ("…" if start else "") + body[start:stop] + ("…" if stop < len(body) else "")
    return dict(topic=topic, time=str(int(stamp)), seconds=offset, snippet=snippet)


class MessageSearch:
    def __init__(self, server, cli):
        self.server = server
        self.cli = cli
        self.enabled = bool(cli and shutil.which("prlimit"))
        self.jobs = threading.BoundedSemaphore(2)
        self.library_queries = threading.BoundedSemaphore(2)
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="recording-index")
        self.directory = server.root / "analysis"
        self.directory.mkdir(mode=0o700, exist_ok=True)
        for stale in self.directory.glob(".input-*"):
            stale.unlink(missing_ok=True)
        with closing(server.database()) as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS message_index (
                    id TEXT PRIMARY KEY REFERENCES recordings(id) ON DELETE CASCADE,
                    status TEXT NOT NULL, origin TEXT, partial INTEGER NOT NULL DEFAULT 0,
                    omitted INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE IF NOT EXISTS indexed_messages (
                    id TEXT NOT NULL REFERENCES message_index(id) ON DELETE CASCADE,
                    stamp TEXT NOT NULL, topic TEXT NOT NULL, body TEXT NOT NULL,
                    normalized TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS indexed_recording ON indexed_messages(id);
                UPDATE message_index SET status='retry' WHERE status='pending';
            """)

    def close(self):
        self.executor.shutdown(wait=True)

    def schedule(self, ident, kind, size, source=None, remote=None):
        if not self.enabled:
            return "unavailable"
        if size > MAX_INPUT:
            return "too-large"
        if not self.jobs.acquire(blocking=False):
            return "busy"
        staged = None
        queued = False
        try:
            with closing(self.server.database()) as db, db:
                db.execute("BEGIN IMMEDIATE")
                previous = db.execute("SELECT status FROM message_index WHERE id=?", (ident,)).fetchone()
                if previous and previous[0] in ("ready", "pending"):
                    return previous[0]
                if not db.execute("SELECT 1 FROM recordings WHERE id=?", (ident,)).fetchone():
                    return "missing"
                db.execute("INSERT OR REPLACE INTO message_index(id,status) VALUES(?,'pending')", (ident,))
            staged = self.directory / (".input-" + ident)
            if source is not None:
                os.link(source, staged)
            self.executor.submit(self.index, ident, kind, size, staged, remote)
            queued = True
            return "pending"
        except (OSError, sqlite3.Error, RuntimeError):
            self.status(ident, "retry")
            return "retry"
        finally:
            if not queued:
                if staged is not None:
                    staged.unlink(missing_ok=True)
                self.jobs.release()

    def status(self, ident, value):
        with closing(self.server.database()) as db, db:
            db.execute("UPDATE message_index SET status=? WHERE id=?", (value, ident))

    def index(self, ident, kind, size, staged, remote):
        try:
            if remote:
                with closing(self.server.objects.get(ident, size, remote, None)) as stream, staged.open("xb") as file:
                    remaining = size
                    while remaining:
                        data = stream.read(min(remaining, 1024 * 1024))
                        if not data or len(data) > remaining:
                            raise ValueError("Incomplete object")
                        file.write(data)
                        remaining -= len(data)
            with tempfile.TemporaryFile(dir=self.directory) as output:
                if not bounded_exec([self.cli, "__cloud-text", kind, str(staged)], stdout=output):
                    self.status(ident, "retry")
                    return
                self.publish(ident, output)
        except Exception:
            self.status(ident, "retry")
        finally:
            try:
                staged.unlink(missing_ok=True)
            finally:
                self.jobs.release()

    def publish(self, ident, output):
        size = output.tell()
        if not 0 < size <= MAX_BYTES:
            raise ValueError("Invalid message index size")
        output.seek(0)
        with closing(self.server.database()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM message_index WHERE id=?", (ident,)).fetchone():
                return  # Deleted while the worker was running.
            used = db.execute("SELECT coalesce(sum(size),0) FROM message_index").fetchone()[0]
            if used + size > CAPACITY:
                db.execute("UPDATE message_index SET status='quota' WHERE id=?", (ident,))
                return
            summary = None
            for raw in output:
                if summary is not None or len(raw) > 48 * 1024:
                    raise ValueError("Invalid message index stream")
                value = json.loads(raw)
                if set(value) == {"start", "partial", "omitted"}:
                    origin, partial, omitted = value["start"], value["partial"], value["omitted"]
                    if ((origin is not None and not TIME.fullmatch(origin)) or
                            type(partial) is not bool or type(omitted) is not int or omitted < 0):
                        raise ValueError("Invalid message index coverage")
                    summary = (origin, partial, omitted)
                    continue
                if set(value) != {"time", "topic", "body"} or not all(isinstance(v, str) for v in value.values()):
                    raise ValueError("Invalid message index row")
                stamp, topic, body = value["time"], value["topic"], value["body"]
                if not TIME.fullmatch(stamp) or len(body.encode()) > 4096 or len(topic.encode()) > 512:
                    raise ValueError("Invalid message index field")
                db.execute("INSERT INTO indexed_messages VALUES(?,?,?,?,?)",
                           (ident, stamp.zfill(20), topic, body, body.casefold()))
            if summary is None:
                raise ValueError("Missing message index coverage")
            db.execute("UPDATE message_index SET status='ready',origin=?,partial=?,omitted=?,size=? WHERE id=?",
                       (*summary, size, ident))

    def query(self, ident, size, term):
        term = search_term(term)
        with closing(self.server.database()) as db:
            indexed = db.execute("SELECT status,origin,partial,omitted FROM message_index WHERE id=?", (ident,)).fetchone()
            if not indexed:
                status = "unavailable" if not self.enabled else "too-large" if size > MAX_INPUT else "missing"
                return dict(status=status, results=[])
            status, origin, partial, omitted = indexed
            if status != "ready":
                return dict(status=status, results=[])
            rows = db.execute("""SELECT stamp,topic,body,instr(normalized,?) AS position
                               FROM indexed_messages WHERE id=? AND position>0
                               ORDER BY stamp,rowid LIMIT 51""", (term, ident)).fetchall()
        results = [match_result(*row, origin) for row in rows[:50]]
        return dict(status="ready", results=results, partial=bool(partial), omitted=omitted, truncated=len(rows) > 50)

    def query_library(self, term, recording_filter):
        term = search_term(term)
        if len(recording_filter) > 160 or (recording_filter and not recording_filter.isprintable()):
            raise ValueError("Invalid recording filter")
        words = tuple(recording_filter.casefold().split())
        predicates = " AND ".join("instr(r.search,?) > 0" for _ in words) or "1"
        if not self.library_queries.acquire(blocking=False):
            return dict(status="busy", results=[])
        try:
            with closing(self.server.database()) as db:
                # Counts and matches describe the same SQLite read snapshot,
                # even if an upload, removal or background index commits.
                db.execute("BEGIN")
                total, ready, partial, omitted = db.execute(f"""
                    SELECT count(*), count(CASE WHEN i.status='ready' THEN 1 END),
                           coalesce(sum(CASE WHEN i.status='ready' THEN i.partial END),0),
                           coalesce(sum(CASE WHEN i.status='ready' THEN i.omitted END),0)
                      FROM recordings r LEFT JOIN message_index i ON r.id=i.id
                     WHERE {predicates}""", words).fetchone()
                rows = db.execute(f"""
                    SELECT m.stamp,m.topic,m.body,instr(m.normalized,?) AS position,
                           i.origin,r.id,r.name,r.kind
                      FROM indexed_messages m JOIN message_index i ON m.id=i.id
                      JOIN recordings r ON m.id=r.id
                     WHERE i.status='ready' AND position>0 AND ({predicates})
                     ORDER BY m.stamp,r.id,m.rowid LIMIT 51""", (term,*words)).fetchall()
        finally:
            self.library_queries.release()
        results = []
        for stamp, topic, body, position, origin, ident, name, kind in rows[:50]:
            results.append(dict(match_result(stamp, topic, body, position, origin),
                                recording=dict(id=ident, name=name, kind=kind)))
        return dict(status="ready", results=results, truncated=len(rows)>50, omitted=omitted,
                    coverage=dict(recordings=total, indexed=ready, partial=partial))
