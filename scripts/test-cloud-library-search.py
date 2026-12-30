"""Synthetic index regression for authorized cross-recording search."""
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
from threading import Thread
import unittest

cloud = runpy.run_path(str(Path(__file__).with_name("cloud-recordings.py")))
API = cloud["API"]


class LibraryMessageSearchTest(unittest.TestCase):
    def test_coverage_and_authorization(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            roles = root / "roles.json"
            roles.write_text('{"reader":"reader","admin":"admin"}')
            with cloud["RecordingServer"](("127.0.0.1", 0), root, roles, "k" * 32, 1024, 4096) as server:
                requests = Thread(target=server.serve_forever)
                requests.start()
                try:
                    self.check_library(server, roles)
                finally:
                    server.shutdown()
                    requests.join()

    def check_library(self, server, roles):
        alpha, beta, pending = ("a"*32, "b"*32, "c"*32)
        with closing(server.database()) as db, db:
            for ident, name, tag in ((alpha,"Alpha","urban"),(beta,"Beta","interurban"),(pending,"Unindexed","urban")):
                row = (ident,name,"mcap",json.dumps([tag]),40,"digest","admin","2026-01-01",name.casefold()+" "+tag)
                db.execute("INSERT INTO recordings VALUES(?,?,?,?,?,?,?,?,?)",row)
            for ident, start, partial, omitted in ((alpha,"1000000000",0,0),(beta,"10000000000",1,3)):
                db.execute("INSERT INTO message_index(id,status,origin,partial,omitted,size) VALUES(?,?,?,?,?,?)",
                           (ident,"ready",start,partial,omitted,1024))
            db.execute("INSERT INTO message_index(id,status) VALUES(?,'pending')",(pending,))
            for ident, base, count in ((alpha,1_250_000_000,1),(beta,10_500_000_000,55)):
                for i in range(count):
                    db.execute("INSERT INTO indexed_messages VALUES(?,?,?,?,?)",
                               (ident,str(base+i).zfill(20),"/events","障碍物 Straße","障碍物 strasse"))

        def request(path=API+"/message-search", data=None, user="reader", status=200, method="POST"):
            headers = {"X-Traxis-Proxy":"k"*32,"X-Traxis-User":user} if user else {}
            body = json.dumps(data).encode() if data is not None else None
            if body is not None:
                headers["Content-Type"] = "application/json"
            with closing(HTTPConnection(*server.server_address,timeout=4)) as connection:
                connection.request(method,path,body,headers)
                response = connection.getresponse()
                self.assertEqual(response.status,status)
                self.assertEqual(response.getheader("Cache-Control"),"private, no-store")
                content = response.read()
                return json.loads(content) if content else None

        request(data={"q":"STRASSE"},user="",status=403)
        request(data={"q":"","recordings":""},status=400)
        request(data={"q":"STRASSE","unexpected":True},status=400)
        request(path=API+"/message-search?q=STRASSE",method="GET",status=404)

        all_hits = request(data={"q":"STRASSE"})
        self.assertEqual(all_hits["coverage"],dict(recordings=3,indexed=2,partial=1))
        self.assertEqual(all_hits["omitted"],3)
        self.assertTrue(all_hits["truncated"])
        self.assertEqual(len(all_hits["results"]),50)
        first, second = all_hits["results"][:2]
        self.assertEqual(first["recording"],dict(id=alpha,name="Alpha",url=cloud["MEDIA"]+alpha+"/recording.mcap"))
        self.assertEqual(first["seconds"],.25)
        self.assertEqual(second["recording"]["id"],beta)
        self.assertEqual(second["seconds"],.5)
        self.assertEqual(second["time"],"10500000000")
        self.assertIn("Straße",second["snippet"])

        filtered = request(data={"q":"障碍","recordings":"  ALPHA  urban  "})
        self.assertEqual(filtered["coverage"],dict(recordings=1,indexed=1,partial=0))
        self.assertEqual([r["recording"]["id"] for r in filtered["results"]],[alpha])
        self.assertEqual(request(data={"q":"障碍","recordings":"unknown"})["results"],[])

        request(path=API+"/"+alpha,user="admin",status=204,method="DELETE")
        self.assertTrue(all(r["recording"]["id"] == beta for r in request(data={"q":"STRASSE"})["results"]))
        with closing(server.database()) as db:
            audit = db.execute("SELECT action,recording,details FROM audit WHERE action='library-message-search'").fetchall()
        self.assertGreater(len(audit),0)
        self.assertTrue(all(row == ("library-message-search","","") for row in audit))
        roles.write_text('{"admin":"admin"}')
        request(data={"q":"STRASSE"},status=403)


if __name__ == "__main__":
    unittest.main()
