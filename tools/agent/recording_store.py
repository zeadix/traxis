"""Lifecycle of managed Linux recorder segments. Existing captures are read-only."""
import collections
import contextlib
import fcntl
import json
import os
import re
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

    def sealed_segment(self, path):
        if not self.keep:
            return
        try:
            signature = fingerprint(path)
            if not signature or not re.fullmatch(NAME, path.stem):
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
