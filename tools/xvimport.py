#!/usr/bin/env python3
"""Normalize time-stamped files to MCAP. Does not overwrite existing output."""
from __future__ import annotations

import argparse
import base64
import csv
from decimal import Decimal
import heapq
import json
import math
from pathlib import Path
import sqlite3
import subprocess
import tempfile

from mcap.writer import Writer


def normalize(value):
    if isinstance(value, (list, tuple)):
        return [normalize(x) for x in value]
    if isinstance(value, dict):
        return {str(k): normalize(v) for k, v in value.items()}
    if isinstance(value, bytes):
        return base64.b64encode(value).decode()
    if isinstance(value, Decimal):
        value = float(value)
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return value


def json_bytes(payload):
    return json.dumps(normalize(payload), ensure_ascii=False, allow_nan=False,
                      separators=(",", ":")).encode()


def csv_value(text):
    if text is None or not text.strip():
        return None
    try:
        return json.loads(text)
    except ValueError:
        return text


def records(path, args):
    if path.suffix.lower() == ".csv":
        with path.open(encoding="utf-8-sig", newline="") as fp:
            reader = csv.DictReader(fp)
            if not reader.fieldnames or len(set(reader.fieldnames)) != len(reader.fieldnames):
                raise ValueError("CSV requires unique column headers")
            for row in reader:
                if None in row:
                    raise ValueError(f"Extra CSV fields at line {reader.line_num}")
                yield {k: v if k == args.time else csv_value(v) for k, v in row.items()}
        return
    import pyarrow as pa
    if path.suffix.lower() in (".parquet", ".pq"):
        import pyarrow.parquet as pq
        batches = pq.ParquetFile(path).iter_batches(batch_size=8192)
    else:
        source = pa.memory_map(str(path), "r")
        try:
            file = pa.ipc.open_file(source)
            batches = (file.get_batch(i) for i in range(file.num_record_batches))
        except pa.ArrowInvalid:
            batches = pa.ipc.open_stream(source)
    for batch in batches:
        if args.time in batch.schema.names and pa.types.is_timestamp(batch.column(args.time).type):
            idx = batch.schema.get_field_index(args.time)
            stamp = batch.column(idx)
            stamp = stamp.cast(pa.timestamp("ns", tz=stamp.type.tz)).cast(pa.int64())
            batch = batch.set_column(idx, args.time, stamp)
            if args.unit != "ns":
                raise ValueError("Arrow timestamp columns already have units. Use --unit ns.")
        yield from batch.to_pylist()


def telemetry(path, args):
    factor = {"s": 10**9, "ms": 10**6, "us": 1000, "ns": 1}[args.unit]
    for row in records(path, args):
        if args.time not in row or row[args.time] is None:
            raise ValueError(f"Missing time field {args.time}")
        time = round(Decimal(str(row.pop(args.time))) * factor)
        yield time, args.topic, "json", "json", b"", json_bytes(row)


def can_records(path, args):
    import can
    database = None
    if args.dbc:
        import cantools
        database = cantools.database.load_file(args.dbc)
    with can.LogReader(str(path)) as reader:
        for msg in reader:
            if msg.is_error_frame or msg.is_remote_frame:
                continue
            address = msg.arbitration_id
            packet = {"id": address, "extended": msg.is_extended_id, "bus": msg.channel,
                      "data_hex": msg.data.hex()}
            name = ("ext_" if msg.is_extended_id else "std_") + format(address, "X")
            if database:
                try:
                    definition = database.get_message_by_frame_id(address | (0x80000000 if msg.is_extended_id else 0))
                except KeyError:
                    pass
                else:
                    if definition.is_extended_frame == msg.is_extended_id:
                        name = definition.name
                        packet["signals"] = definition.decode(msg.data, decode_choices=False)
            yield round(Decimal(str(msg.timestamp))*10**9), args.topic + "/" + name, "json", "json", b"", json_bytes(packet)


def mdf_records(path, args):
    from asammdf import MDF

    def signal_rows(signal, group, index):
        name = signal.name.strip("/").replace(" ", "_")
        for second, sample in zip(signal.timestamps, signal.samples):
            value = sample.tolist() if hasattr(sample, "tolist") else sample
            yield round(float(second)*1e9), f"{args.topic}/{group}/{index}/{name}", "json", "json", b"", json_bytes({"value": value, "unit": signal.unit})

    with MDF(path) as data:
        streams = []
        for group, info in enumerate(data.groups):
            for index, channel in enumerate(info.channels):
                if data.masters_db.get(group) == index or args.signal and channel.name not in args.signal:
                    continue
                signal = data.get(group=group, index=index)
                streams.append(signal_rows(signal, group, index))
        yield from heapq.merge(*streams, key=lambda row: row[0])


def db3_records(path, args):
    from rosbags.typesys import Stores, get_typestore
    store = get_typestore(Stores.ROS2_HUMBLE)

    def segment(file):
        db = sqlite3.connect(file.resolve().as_uri()+"?mode=ro", uri=True)
        try:
            db.execute("PRAGMA trusted_schema=OFF")
            embedded = {}
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='message_definitions'").fetchone():
                embedded = dict(db.execute("SELECT topic_type, encoded_message_definition FROM message_definitions WHERE encoding='ros2msg'"))
            channels = {}
            for id_, name, type_, encoding in db.execute("SELECT id,name,type,serialization_format FROM topics"):
                if encoding != "cdr":
                    raise ValueError(f"Unsupported ROS serialization {encoding}")
                definition = embedded.get(type_)
                if not definition:
                    definition = store.generate_msgdef(type_, ros_version=2)[0]
                channels[id_] = (name, type_, "cdr", definition.encode() if isinstance(definition, str) else definition)
            for ns, channel, blob in db.execute("SELECT timestamp,topic_id,data FROM messages ORDER BY timestamp,id"):
                yield ns, *channels[channel], blob
        finally:
            db.close()
    parts = sorted(path.glob("*.db3")) if path.is_dir() else [path]
    if not parts:
        raise ValueError("No db3 segments")
    yield from heapq.merge(*(segment(p) for p in parts), key=lambda row: row[0])


def convert(args):
    path = args.source
    ext = path.suffix.lower()
    if path.is_dir() or ext == ".db3":
        stream = db3_records(path, args)
    elif ext in (".asc", ".blf", ".log", ".trc") or ext == ".mf4" and args.dbc:
        stream = can_records(path, args)
    elif ext in (".mf4", ".mdf"):
        stream = mdf_records(path, args)
    elif ext in (".csv", ".parquet", ".pq", ".arrow", ".feather", ".ipc"):
        stream = telemetry(path, args)
    else:
        raise ValueError(f"Unsupported format {ext}")
    if args.output.exists() or args.xvp and args.xvp.exists():
        raise FileExistsError("Output already exists")
    channels, definitions = {}, {}
    previous = -1
    count = 0
    with tempfile.NamedTemporaryFile(dir=args.output.parent, suffix=".mcap") as fp:
        writer = Writer(fp)
        writer.start()
        for ns, topic, schema, encoding, text, payload in stream:
            if not previous <= ns < 2**64 or ns < 0:
                raise ValueError(f"Invalid or out-of-order time at row {count+1}")
            previous = ns
            if (schema, text) not in definitions:
                definitions[schema, text] = writer.register_schema(schema, "ros2msg" if encoding == "cdr" else "json", text)
            sid = definitions[schema, text]
            if (topic, sid) not in channels:
                channels[topic, sid] = writer.register_channel(topic, encoding, sid)
            writer.add_message(channels[topic, sid], ns, payload, ns)
            count += 1
        if not count:
            raise ValueError("No messages matched")
        writer.finish()
        fp.flush()
        args.output.hardlink_to(fp.name)
    if args.xvp:
        subprocess.run([args.cli, "convert", str(args.output), "-o", str(args.xvp)], check=True)
    return count


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("-o", "--output", required=True, type=Path)
    parser.add_argument("--xvp", type=Path, help="Also build this XVP directory")
    parser.add_argument("--cli", default="xvdata", help="Path to xvdata")
    parser.add_argument("--topic", default="/import")
    parser.add_argument("--time", default="time_ns")
    parser.add_argument("--unit", choices=["ns","us","ms","s"], default="ns")
    parser.add_argument("--dbc", type=Path)
    parser.add_argument("--signal", action="append", help="Select MDF channels by name")
    args = parser.parse_args()
    try:
        print(f"MCAP: {convert(args)} messages")
    except (OSError, ValueError, ImportError, KeyError, subprocess.CalledProcessError) as err:
        parser.error(str(err))


if __name__ == "__main__":
    main()
