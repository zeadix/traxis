"""Lifecycle of managed Linux recorder segments. Existing captures are read-only."""
import collections
import contextlib
import fcntl
import json
import os
import re
import queue
import shutil
import sys
import stat
import subprocess
import tempfile
import threading
from pathlib import Path

NAME = r"[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}"
PACK = "tracks/track-000-pack-00000.bin"
FILES = ("index.bin", "manifest.json", ".build-complete", PACK, "recording.json")
JOURNAL = "live.xvidxs"


def regular(root, names):
    return (not root.is_symlink() and root.is_dir() and not (root/"tracks").is_symlink()
            and all(not (root/name).is_symlink() and (root/name).is_file() for name in names))


def complete(root):
    return regular(root, FILES)


def interrupted(root):
    for path in root.glob("*.xvp"):
        if (re.fullmatch(NAME, path.stem) and regular(path, (JOURNAL, PACK))
                and not complete(path)):
            yield path


@contextlib.contextmanager
def directory_lock(path, recovery=False):
    # Exclude batch recovery while record/manage supervisors are still writing.
    fd = os.open(path, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        mode = fcntl.LOCK_EX if recovery else fcntl.LOCK_SH
        try:
            fcntl.flock(fd, mode | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise RuntimeError("recording directory busy, stop the recorder or recovery first") from exc
        yield
    finally:
        os.close(fd)


def sync_dir(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish_metadata(path, metadata):
    temp = path / "recording.partial"
    with temp.open("x", encoding="utf-8") as dest:
        json.dump(metadata, dest, separators=(",", ":"))
        dest.write("\n")
        dest.flush()
        os.fsync(dest.fileno())
    temp.rename(path / "recording.json")
    sync_dir(path)


def recover_all(source, output, writer):
    """Recover incomplete journals into a fresh tree, never overwrite a destination."""
    if source.resolve() in output.resolve().parents:
        raise ValueError("recovery directory must be outside the capture directory")
    with directory_lock(source, recovery=True):
        output.mkdir()
        failed = 0
        for path in sorted(interrupted(source)):
            report = {"id": path.stem}
            try:
                with tempfile.TemporaryDirectory(dir=output) as work:
                    stage = Path(work) / "segment"
                    result = subprocess.run([writer, "recover", str(path), "-o", str(stage)],
                                            stderr=subprocess.PIPE, text=True)
                    if result.returncode:
                        raise ValueError(result.stderr.strip() or "writer failed")
                    manifest = json.loads((stage/"manifest.json").read_bytes())
                    # Missing supervisor metadata cannot be inferred from a partial journal.
                    publish_metadata(stage, {"recovered": True, "event": "", "originalMetadata": "unknown"})
                    stage.rename(output/path.name)
                    sync_dir(output)
                    report.update(recovered=True, messages=manifest["message_count"],
                                  warning=result.stderr.strip())
            except (OSError, ValueError) as exc:
                report.update(recovered=False, error=str(exc))
                failed += 1
            print(json.dumps(report), flush=True)
        return 1 if failed else 0


def fingerprint(path):
    """Only recognize the exact unmodified layout the live writer created."""
    if not complete(path) or not regular(path, (JOURNAL,)):
        return None
    names = FILES + (JOURNAL,)
    if (set(p.name for p in path.iterdir()) != (set(names)-{PACK}) | {"tracks"}
            or list((path/"tracks").iterdir()) != [path/PACK]):
        return None
    result = []
    for name in ("", "tracks") + names:
        s = (path/name).lstat()
        if name in names and (not stat.S_ISREG(s.st_mode) or s.st_nlink != 1):
            return None
        result.append((s.st_dev, s.st_ino, s.st_ctime_ns, s.st_mtime_ns, s.st_size))
    return tuple(result)


class Retention:
    """Opt-in FIFO of ordinary segments sealed during this process only."""

    def __init__(self, keep):
        self.keep = keep
        self.sealed = collections.deque()
        self.readers = collections.Counter()
        self.lock = threading.Lock()
        self.removed = self.protected = 0

    @contextlib.contextmanager
    def reading(self, path):
        with self.lock:
            self.readers[path] += 1
        try:
            yield
        finally:
            with self.lock:
                self.readers[path] -= 1
                if not self.readers[path]:
                    del self.readers[path]

    def sealed_segment(self, path, original=None):
        if not self.keep:
            return
        try:
            signature = fingerprint(path)
            if (not signature or original is not None and signature != original
                    or not re.fullmatch(NAME, path.stem)):
                self.protected += 1
                return
            self.sealed.append((path, signature))
            if len(self.sealed) <= self.keep:
                return
            old, expected = self.sealed.popleft()
            with self.lock:
                if self.readers[old] or fingerprint(old) != expected:
                    self.protected += 1
                    return
                # No glob or recursive deletion. Unknown entries are never removed.
                for name in FILES + (JOURNAL,):
                    (old/name).unlink()
                (old/"tracks").rmdir()
                old.rmdir()
                self.removed += 1
        except OSError:
            # Preserve the remaining files and rely on the normal low-disk stop.
            self.protected += 1


def archive_segment(path, destination, reserve=0):
    """Publish the download view as a regular file, never replacing an existing target."""
    from virtual_bundle import Bundle, identity

    if (not complete(path) or not re.fullmatch(NAME, path.stem) or path.suffix != ".xvp"
            or destination.is_symlink() or path.resolve() in destination.resolve().parents
            or destination.resolve() == path.resolve()):
        raise ValueError("expected a sealed managed segment and a separate archive directory")
    destination.mkdir(parents=True, exist_ok=True)
    target = destination / path.name
    if target.is_symlink() or target.exists():
        raise FileExistsError(f"archive already exists: {target}")
    snapshot = [identity(path/name) for name in FILES]
    bundle = Bundle(path, FILES)
    with tempfile.NamedTemporaryFile(dir=destination, prefix=".sealing-", suffix=".partial") as out:
        checkpoint = 0
        for data in bundle.chunks(0, bundle.size):
            if out.tell() >= checkpoint:
                if shutil.disk_usage(destination).free - reserve <= bundle.size - out.tell():
                    raise OSError("archive disk reserve reached")
                checkpoint = out.tell() + (16 << 20)
            out.write(data)
        out.flush()
        os.fsync(out.fileno())
        if (out.tell() != bundle.size or not complete(path)
                or [identity(path/name) for name in FILES] != snapshot):
            raise OSError("segment changed during archival")
        # Atomic, no replace. Source and destination may be on different volumes.
        os.link(out.name, target)
    sync_dir(destination)
    return target


class Archiver:
    """One bounded worker. Failed and pending segments are excluded from retention."""

    def __init__(self, destination, reserve, retention, keep=0):
        self.keep = keep
        self.retained = collections.deque()
        self.removed = self.protected = self.pending_bytes = 0
        self.destination = destination
        self.reserve = reserve
        self.retention = retention
        self.pending = queue.Queue(maxsize=8)
        self.thread = None
        self.lock = threading.Lock()
        self.submitted = self.completed = self.failed = 0
        self.error = ""

    def submit(self, path, ordinary, reserve=0):
        if not self.thread:
            self.thread = threading.Thread(target=self.run, name="xvp-archive")
            self.thread.start()
        with self.lock:
            self.submitted += 1
        try:
            # Remember the original layout before any asynchronous work.
            original = fingerprint(path) if ordinary and self.retention.keep else None
            # Stat only. Computing the ZIP CRC here would stall the writer.
            size = sum((path/name).stat().st_size for name in FILES) + 4096
            with self.lock:
                self.pending.put_nowait((path, ordinary, original, max(self.reserve, reserve), size))
                self.pending_bytes += size
        except queue.Full:
            self.failure(path, "archive queue full")
        except OSError as exc:
            self.failure(path, exc)

    def failure(self, path, exc):
        with self.lock:
            self.failed += 1
            self.error = f"{path.name}: {exc}"
            print(self.error, file=sys.stderr, flush=True)

    @staticmethod
    def signature(path):
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise OSError("unexpected archive")
        return info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns, info.st_size

    def retain(self, target):
        # Never enumerate the destination or enroll events / historical files.
        try:
            self.retained.append((target, self.signature(target)))
            if len(self.retained) <= self.keep:
                return
            path, expected = self.retained.popleft()
            if self.destination.is_symlink() or self.signature(path) != expected:
                self.protected += 1
                return
            path.unlink()
            self.removed += 1
            sync_dir(self.destination)
        except OSError:
            self.protected += 1

    def capacity(self, source, free, reserve, rate, opened):
        # Until publication, budget a complete copy even for the in-flight item.
        with self.lock:
            outstanding = self.pending_bytes + opened
        try:
            dest = self.destination
            while not dest.exists() and dest != dest.parent and not dest.is_symlink():
                dest = dest.parent
            if not dest.is_dir() or dest.is_symlink():
                raise OSError("unavailable destination")
            shared = source.stat().st_dev == dest.stat().st_dev
            space = shutil.disk_usage(dest).free
            available = max(0, space - max(reserve, self.reserve) - outstanding)
            budget = min(available, free-outstanding)//2 if shared else min(available, free)
        except OSError:
            space = shared = budget = None
        return dict(archiveFree=space, archiveShared=shared, archiveOutstanding=outstanding,
                    storageRate=rate*2 if rate else None,
                    remainingSeconds=max(0, budget)//rate if rate and budget is not None else None)

    def run(self):
        while True:
            item = self.pending.get()
            if item is None:
                return
            path, ordinary, original, reserve, size = item
            try:
                target = archive_segment(path, self.destination, reserve)
                if ordinary and self.keep:
                    self.retain(target)
                if ordinary and self.retention.keep:
                    if original:
                        self.retention.sealed_segment(path, original)
                    else:
                        self.retention.protected += 1
            except Exception as exc:
                self.failure(path, exc)
            else:
                with self.lock:
                    self.completed += 1
            finally:
                with self.lock:
                    self.pending_bytes -= size

    def status(self):
        with self.lock:
            return dict(removedArchives=self.removed, protectedArchives=self.protected,
                        archivePending=self.submitted-self.completed-self.failed,
                        archived=self.completed, archiveFailed=self.failed, archiveError=self.error)

    def finish(self):
        if self.thread:
            self.pending.put(None)
            self.thread.join()
            self.thread = None
