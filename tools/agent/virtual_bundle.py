"""Serve a seekable ZIP-store view of a sealed XVP directory without a data copy."""
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import struct
import threading
import zlib

CHUNK = 256 * 1024
LIMIT = 0xffffffff
_lock = threading.Lock()


def identity(path):
    s = path.stat(follow_symlinks=False)
    return s.st_dev, s.st_ino, s.st_mtime_ns, s.st_ctime_ns, s.st_size


def read_part(path, signature, pos, count):
    if path.is_symlink() or identity(path) != signature:
        raise OSError("segment changed")
    with path.open("rb") as stream:
        stream.seek(pos)
        while count:
            data = stream.read(min(count, CHUNK))
            if not data:
                raise OSError("truncated recording")
            count -= len(data)
            yield data


@lru_cache(maxsize=256)
def checksum(path, signature):
    crc = 0
    for data in read_part(path, signature, 0, signature[-1]):
        crc = zlib.crc32(data, crc)
    if identity(path) != signature:
        raise OSError("recording changed while hashing")
    return crc


def headers(name, size, offset, crc):
    """Match xv-bundle local header sizes, including ZIP64 at the 4 GiB boundary."""
    name = name.encode("ascii")
    length = min(size, LIMIT)
    version = 45 if max(size, offset) >= LIMIT else 20
    sizes = struct.pack("<QQ", size, size) if size >= LIMIT else b""
    local_extra = struct.pack("<HH", 1, len(sizes)) + sizes if sizes else b""
    ext = sizes + (struct.pack("<Q", offset) if offset >= LIMIT else b"")
    central_extra = struct.pack("<HH", 1, len(ext)) + ext if ext else b""
    common = (version, 0, 0, 0, 33, crc, length, length, len(name))
    local = struct.pack("<I5H3I2H", 0x04034b50, *common, len(local_extra))
    central = struct.pack("<I6H3I5H2I", 0x02014b50, version, *common, len(central_extra),
                          0, 0, 0, 0, min(offset, LIMIT))
    return local + name + local_extra, central + name + central_extra


class Bundle:
    def __init__(self, root, files):
        self.parts = []
        self.size = 0
        central = bytearray()
        for name in files:
            path = root / name
            signature = identity(path)
            if name == "manifest.json":
                meta = json.loads(path.read_bytes())
                meta["shell"] = "bundle"
                part = json.dumps(meta, separators=(",", ":")).encode()
                length, crc = len(part), zlib.crc32(part)
            else:
                part = path
                length = signature[-1]
                # Deduplicate concurrent first downloads. Only the CRC is cached.
                with _lock:
                    crc = checksum(path, signature)
            local, record = headers(name, length, self.size, crc)
            self.parts.append((self.size, len(local), local, None))
            self.size += len(local)
            self.parts.append((self.size, length, part, signature))
            self.size += length
            central += record
        offset, n, count = self.size, len(central), len(files)
        if max(n, offset) >= LIMIT or count >= 0xffff:
            central += struct.pack("<IQHHIIQQQQ", 0x06064b50, 44, 45, 45, 0, 0, count, count, n, offset)
            central += struct.pack("<IIQI", 0x07064b50, 0, offset + n, 1)
        central += struct.pack("<I4H2IH", 0x06054b50, 0, 0, min(count, 0xffff), min(count, 0xffff), min(n, LIMIT), min(offset, LIMIT), 0)
        self.parts.append((self.size, len(central), bytes(central), None))
        self.size += len(central)
        # Sealed files only. Bind retries to the same bytes, ordering and file identities.
        version = hashlib.sha256(central)
        for _, _, part, signature in self.parts:
            version.update(repr(signature).encode() if isinstance(part, Path) else part)
        self.etag = '"' + version.hexdigest() + '"'

    def chunks(self, first, stop):
        for start, length, part, signature in self.parts:
            a, b = max(0, first-start), min(length, stop-start)
            if b <= a:
                continue
            if isinstance(part, Path):
                yield from read_part(part, signature, a, b-a)
            else:
                yield part[a:b]
