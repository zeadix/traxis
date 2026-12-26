"""Synthetic MCAP regression probes for Traxis. Needs Python mcap and an xvdata CLI.
Usage: python3 format/conformance/roundtrip.py /path/to/xvdata
Also needs ffmpeg with AVC encoding on PATH for the video case. All data
is created inside a new TemporaryDirectory, no external recordings are read.
Returns 1 for mismatches and 2 for test setup errors.
"""
from collections import Counter
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import shutil
import struct
import subprocess
import sys
from mcap.reader import make_reader
from mcap.writer import Writer


def varint(n):
    return bytes([n]) if n < 128 else bytes([128 | (n & 127)]) + varint(n >> 7)


def field(number, b):
    return varint(number << 3 | 2) + varint(len(b)) + b


def raw_image(w, h, i):
    # Legacy foxglove.RawImage, protobuf fixed32 width, height and step.
    pixels = bytes([128, 48 + i, 128, 96 + i]) * (w * h // 2)
    return (field(1, b'') + struct.pack('<BIBI', 21, w, 29, h) +
            field(4, b'uyvy') + struct.pack('<BI', 45, w * 2) +
            field(6, pixels) + field(7, b'cam'))


def create(src, case):
    t = 1700000000000000000
    with src.open("wb") as f:
        w = Writer(f, use_chunking=case != 'unchunked')
        w.start()
        if case == 'size_change':
            # Exercise the legacy wire decoder using a minimal schema label.
            s = w.register_schema('foxglove.RawImage', 'protobuf',
                b'message RawImage {fixed32 width=2;fixed32 height=3;string encoding=4;fixed32 step=5;bytes data=6;}')
            ch = w.register_channel('/camera/raw_image', 'protobuf', s)
            for i in range(12):
                ts = t + 66666667 * i
                resolution = (320, 180) if i == 4 else (640, 360)
                w.add_message(ch, ts, raw_image(*resolution, i), ts - 123, i + 5)
        else:
            meta = case == 'metadata'
            ch = w.register_channel('/speed', 'json', 0, {'unit': 'km/h', 'frame': 'vehicle'} if meta else {})
            if meta:
                w.add_metadata('test', {'project': 'synthetic'})
                w.add_attachment(t, t, 'calib.txt', 'text/plain', b'calibration')
            for i in range(5 if meta else 10):
                w.add_message(ch, t + i * 1000, b'{"speed":1}', t + i * 1000 - 123, i + 45)
        w.finish()


def snapshot(src):
    with src.open('rb') as f:
        r = make_reader(f)
        rows, channels = [], set()
        for s, c, m in r.iter_messages(log_time_order=False):
            rows.append((c.topic, m.log_time, m.publish_time, m.sequence, sha256(m.data).digest()))
            channels.add((c.topic, c.message_encoding, tuple(sorted(c.metadata.items())),
                          (s.name, s.encoding, sha256(s.data).digest()) if s else None))
        return {'messages': Counter(rows), 'channels': channels,
                'metadata': Counter((m.name, tuple(sorted(m.metadata.items()))) for m in r.iter_metadata()),
                'attachments': Counter((a.name, a.media_type, a.log_time, a.create_time, sha256(a.data).digest())
                                       for a in r.iter_attachments())}


def run(cli, case, root):
    src, pkg, rt = root/(case+'.mcap'), root/case, root/(case+'-roundtrip.mcap')
    create(src, case)
    inp = snapshot(src)
    expected = sum(inp['messages'].values())
    video = case == 'size_change'
    args = ['--video', '--codec', 'avc'] if video else []
    def call(*args):
        return subprocess.run([cli, *args], cwd=root, capture_output=True, text=True, timeout=60)
    result = call('convert', src, '-o', pkg, *args)
    if result.returncode:
        raise RuntimeError(case + ' conversion failed: ' + result.stderr[-400:])
    count = int(json.loads((pkg/'manifest.json').read_text())['message_count'])
    valid = call('validate', pkg, '--source', src).returncode == 0
    issues = [] if count == expected else ['message_count']
    if not valid:
        issues.append('validation')
    bundle = pkg.with_suffix('.xvp')
    if call('bundle', pkg, '-o', bundle).returncode or call('validate', bundle, '--source', src).returncode:
        issues.append('bundle')
    for package in [pkg, bundle]:
        output = call('export-mcap', package, '-o', rt)
        if output.returncode:
            issues.append('export')
        else:
            out = snapshot(rt)
            issues.extend(package.name + '/' + k for k in inp if inp[k] != out[k])
            rt.unlink()
    if case == 'metadata':
        auxiliary = pkg/'source-records.bin'
        original = auxiliary.read_bytes()
        report = json.loads((pkg/'manifest.json').read_text())['source']
        if report['auxiliary_sha256'] != sha256(original).hexdigest():
            issues.append('auxiliary digest')
        auxiliary.write_bytes(original[:-1])
        if not call('validate', pkg).returncode:
            issues.append('truncated auxiliary accepted')
        auxiliary.unlink()
        if not call('validate', pkg).returncode:
            issues.append('missing auxiliary accepted')
    print(json.dumps(dict(case=case, input=expected, manifest=count,
                          validate_ok=valid, mismatches=issues)))
    return bool(issues)


if __name__ == '__main__':
    if len(sys.argv) != 2 or not shutil.which(sys.argv[1]):
        sys.exit('Usage: python3 format/conformance/roundtrip.py /path/to/xvdata')
    cli = str(Path(shutil.which(sys.argv[1])).resolve())
    try:
        with TemporaryDirectory(prefix='traxis-probe-') as tmp:
            failures = [run(cli, c, Path(tmp)) for c in ('chunked','unchunked','metadata','size_change')]
        sys.exit(int(any(failures)))
    except Exception as e:
        print(str(e), file=sys.stderr)
        sys.exit(2)
