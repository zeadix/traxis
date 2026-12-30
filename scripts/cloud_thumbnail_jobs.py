"""Bounded private thumbnail backfill for recordings without a saved image."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import hashlib
import os
import shutil
import sqlite3
import threading

import cloud_thumbnail

BATCH_SIZE = 16
MAX_REMOTE_BYTES = 512 * 1024 * 1024
COPY_BLOCK = 1024 * 1024


class ThumbnailBackfill:
    def __init__(self, server, sanitize, audit, quota):
        self.server = server
        self.sanitize = sanitize
        self.audit = audit
        self.quota = quota
        self.camera_enabled = bool(server.analysis_cli and shutil.which("ffmpeg") and shutil.which("prlimit"))
        self.directory = server.root / "thumbnail-work"
        self.directory.mkdir(mode=0o700, exist_ok=True)
        for stale in self.directory.glob(".input-*"):
            stale.unlink(missing_ok=True)
        with closing(server.database()) as db, db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS thumbnail_backfill (
                    id TEXT PRIMARY KEY REFERENCES recordings(id) ON DELETE CASCADE,
                    status TEXT NOT NULL);
                UPDATE thumbnail_backfill SET status='retry' WHERE status='pending';
            """)
            if self.camera_enabled:
                db.execute("UPDATE thumbnail_backfill SET status='retry' WHERE status='missing-decoder'")
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="recording-thumbnail")
        self.slots = threading.BoundedSemaphore(BATCH_SIZE)
        self.stopped = threading.Event()

    def close(self):
        self.stopped.set()
        self.executor.shutdown(wait=True)

    @staticmethod
    def allowed(actor, role, owner):
        return role == "admin" or (role == "editor" and actor == owner)

    def schedule(self, actor, role, ids):
        counts = {"queued": 0, "skipped": 0, "busy": 0}
        for ident in dict.fromkeys(ids):
            counts[self.enqueue(actor, role, ident)] += 1
        return counts

    def enqueue(self, actor, role, ident):
        with closing(self.server.database()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("""SELECT owner,kind,bytes,digest,
                        EXISTS(SELECT 1 FROM s3_recordings WHERE id=r.id),
                        EXISTS(SELECT 1 FROM thumbnails WHERE recording=r.id), status
                        FROM recordings r LEFT JOIN thumbnail_backfill b ON b.id=r.id WHERE r.id=?""", (ident,)).fetchone()
            if not row:
                return "skipped"
            owner, kind, size, digest, remote, saved, status = row
            if saved or status in ("pending", "unavailable", "missing-decoder") or not self.allowed(actor, role, owner):
                return "skipped"
            if remote and size > MAX_REMOTE_BYTES:
                db.execute("INSERT OR REPLACE INTO thumbnail_backfill VALUES(?,'unavailable')", (ident,))
                return "skipped"
            if not self.slots.acquire(blocking=False):
                return "busy"
            try:
                db.execute("INSERT OR REPLACE INTO thumbnail_backfill VALUES(?,'pending')", (ident,))
                # Submit only after the reservation is visible. The worker may run immediately.
                db.commit()
                self.executor.submit(self.generate, ident, actor, owner, kind, size, digest, remote)
            except (RuntimeError, sqlite3.Error):
                self.slots.release()
                raise
        return "queued"

    def stage_remote(self, ident, size, digest, path):
        checksum = hashlib.sha256()
        with closing(self.server.objects.get(ident, size, digest, None)) as stream, path.open("xb") as target:
            remaining = size
            while remaining:
                if self.stopped.is_set():
                    raise OSError("Thumbnail worker stopped")
                data = stream.read(min(remaining, COPY_BLOCK))
                if not data or len(data) > remaining:
                    raise OSError("Incomplete stored recording")
                target.write(data)
                checksum.update(data)
                remaining -= len(data)
            if stream.read(1) or checksum.hexdigest() != digest:
                raise OSError("Stored recording changed")

    def generate(self, ident, actor, owner, kind, size, digest, remote):
        image, status = None, "retry"
        staged = self.directory / (".input-" + ident)
        try:
            if self.stopped.is_set() or not self.allowed(actor, self.server.role_for(actor), owner):
                return
            with closing(self.server.database()) as db:
                missing = db.execute("""SELECT 1 FROM recordings WHERE id=? AND NOT EXISTS
                                   (SELECT 1 FROM thumbnails WHERE recording=?)""", (ident, ident)).fetchone()
            if not missing:
                return
            if kind == "mcap" and not self.camera_enabled:
                status = "missing-decoder"
                return
            if remote:
                self.stage_remote(ident, size, digest, staged)
            else:
                os.link(self.server.path_for(ident), staged)
            if staged.stat().st_size != size:
                return
            with self.server.posters:
                if self.stopped.is_set():
                    return
                raw = cloud_thumbnail.generate(staged, kind, self.server.analysis_cli)
            if raw:
                image = self.sanitize(raw)
            else:
                status = "unavailable"
        except Exception:
            # SDK body reads can fail after the object request succeeds. The next batch can retry.
            pass
        finally:
            try:
                staged.unlink(missing_ok=True)
            finally:
                try:
                    self.finish(ident, actor, owner, image, status)
                finally:
                    self.slots.release()

    def finish(self, ident, actor, owner, image, status):
        with closing(self.server.database()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            pending = db.execute("SELECT 1 FROM thumbnail_backfill WHERE id=? AND status='pending'", (ident,)).fetchone()
            if not pending:
                return
            saved = db.execute("SELECT 1 FROM thumbnails WHERE recording=?", (ident,)).fetchone()
            if not saved and image is not None and self.allowed(actor, self.server.role_for(actor), owner):
                used = db.execute("SELECT coalesce(sum(length(image)),0) FROM thumbnails").fetchone()[0]
                if used + len(image) <= self.quota:
                    db.execute("INSERT INTO thumbnails VALUES(?,?)", (ident, image))
                    self.audit(db, actor, "thumbnail-backfill", ident)
                    saved = True
            if saved:
                db.execute("DELETE FROM thumbnail_backfill WHERE id=?", (ident,))
            else:
                db.execute("UPDATE thumbnail_backfill SET status=? WHERE id=?", (status, ident))
