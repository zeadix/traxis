import argparse
import importlib.util
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from mcap.reader import make_reader
from xvimport import convert


class Import(unittest.TestCase):
    def setUp(self):
        td = TemporaryDirectory()
        self.addCleanup(td.cleanup)
        self.dir = Path(td.name)

    def read(self, source, **kwargs):
        output = self.dir / (source.name+".mcap")
        args = argparse.Namespace(source=source, output=output, time="time_ns", unit="ns",
                                  xvp=None, topic="/test", signal=None, dbc=kwargs.get("dbc"))
        total = convert(args)
        with output.open("rb") as fp:
            records = list(make_reader(fp).iter_messages())
        self.assertEqual(total, len(records))
        with self.assertRaises(FileExistsError):
            convert(args)
        return records

    def test_csv(self):
        path = self.dir / "test.csv"
        path.write_text("time_ns,speed,unit\n1700000000000000001,13.2,m/s\n")
        [(schema, channel, msg)] = self.read(path)
        self.assertEqual(msg.log_time, 1700000000000000001)
        self.assertEqual(json.loads(msg.data)["speed"], 13.2)

    def test_out_of_order(self):
        path = self.dir / "bad.csv"
        path.write_text("time_ns,a\n2,1\n1,2\n")
        with self.assertRaises(ValueError):
            self.read(path)
        self.assertFalse((self.dir/"bad.csv.mcap").exists())

    def test_db3(self):
        for idx, timestamp in enumerate([300, 100]):
            with sqlite3.connect(self.dir/f"part_{idx}.db3") as db:
                db.executescript("""
                    CREATE TABLE topics(id, name, type, serialization_format);
                    INSERT INTO topics VALUES(1,'/status','std_msgs/msg/Int32','cdr');
                    CREATE TABLE messages(id,topic_id,timestamp,data);
                """)
                db.execute("INSERT INTO messages VALUES(1,1,?,?)", (timestamp, bytes([0,1,0,0,4,0,0,0])))
        records = self.read(self.dir)
        self.assertEqual([r[2].log_time for r in records], [100, 300])
        self.assertEqual(records[0][0].encoding, "ros2msg")
        self.assertEqual(records[0][1].message_encoding, "cdr")

    def test_arrow_and_parquet(self):
        import pyarrow as pa
        import pyarrow.parquet as pq
        table = pa.table({"time_ns":pa.array([10,20], type=pa.timestamp("us")), "speed":[3,5]})
        path = self.dir/"test.parquet"
        pq.write_table(table, path)
        self.assertEqual(self.read(path)[1][2].log_time, 20000)
        path = self.dir/"test.arrow"
        with pa.ipc.new_file(str(path), table.schema) as writer:
            writer.write_table(table)
        self.assertEqual(json.loads(self.read(path)[1][2].data)["speed"], 5)

    def test_can(self):
        import can
        dbc = self.dir/"test.dbc"
        dbc.write_text('VERSION ""\nNS_ :\nBS_:\nBU_: ECU\nBO_ 291 Wheel: 8 ECU\n SG_ Speed : 0|16@1+ (0.1,0) [0|6553.5] "km/h" ECU\n')
        for suffix in ["asc","blf"]:
            path = self.dir/("bus."+suffix)
            with can.Logger(str(path)) as writer:
                writer(can.Message(timestamp=1700000000, arbitration_id=291, is_extended_id=False,
                                   data=[100,0,0,0,0,0,0,0], channel=0))
            rows = self.read(path, dbc=dbc)
            self.assertEqual(json.loads(rows[0][2].data)["signals"]["Speed"], 10)

    @unittest.skipUnless(importlib.util.find_spec("asammdf"), "asammdf unavailable")
    def test_mf4(self):
        from asammdf import MDF, Signal
        import numpy as np
        path = self.dir / "test.mf4"
        with MDF(version="4.10") as data:
            data.append(Signal(np.array([3.,5.]), np.array([0.,.5]), name="speed", unit="m/s"))
            data.save(path)
        records = self.read(path)
        self.assertEqual(records[1][2].log_time, 500000000)
        self.assertEqual(json.loads(records[1][2].data)["value"], 5)


if __name__ == "__main__":
    unittest.main()
