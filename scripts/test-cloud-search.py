from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
import runpy
import shutil
import sys
import tempfile
import threading
import time
import unittest

cloud = runpy.run_path(str(Path(__file__).with_name("cloud-recordings.py")))


@unittest.skipUnless(shutil.which("prlimit"), "Native analysis requires prlimit")
class MessageSearchTest(unittest.TestCase):
    def test_index_permissions_unicode_and_recording_removal(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            roles = root / "roles.json"
            roles.write_text('{"u":"editor","r":"reader","a":"admin"}')
            helper = root / "native-worker"
            helper.write_text(f"#!{sys.executable}\n" + """
import json, sys
if sys.argv[1] == "__cloud-text":
    print(json.dumps({"time":"1510000000123000450","topic":"/operator",
        "body":"second job: loading Straße / 障碍物"}, ensure_ascii=False))
    print('{"start":"1510000000000000000","partial":true,"omitted":2}')
""")
            helper.chmod(0o700)
            data = cloud["MCAP_MAGIC"] + b"a" * 32 + cloud["MCAP_MAGIC"]
            api = cloud["API"]
            with cloud["RecordingServer"](("127.0.0.1", 0), root, roles, "k" * 32, 1024, 3096,
                                         analysis_cli=str(helper)) as server:
                thread = threading.Thread(target=server.serve_forever)
                thread.start()
                def request(method, path, body=None, role="u", headers=None, expected=200):
                    auth = {"X-Traxis-Proxy": "k" * 32, "X-Traxis-User": role} if role else {}
                    with closing(HTTPConnection(*server.server_address, timeout=4)) as http:
                        http.request(method, path, body, {**auth, **(headers or {})})
                        response = http.getresponse()
                        self.assertEqual(response.status, expected)
                        self.assertEqual(response.getheader("Cache-Control"), "private, no-store")
                        return response.read()
                try:
                    upload = request("POST", api, data, headers={
                        "Content-Type":"application/octet-stream", "X-Traxis-Filename":"search.mcap"
                    }, expected=201)
                    record = json.loads(upload)["id"]
                    route = api + "/" + record
                    endpoint = route + "/message-search"
                    wrapped = {"Content-Type":"application/json"}
                    query = lambda term: json.dumps({"q":term}).encode()
                    request("POST", endpoint, query("Straße"), role="", headers=wrapped, expected=403)
                    request("POST", route+"/messages", role="r", expected=403)
                    deadline = time.monotonic() + 5
                    while True:
                        linked = json.loads(request("POST", endpoint, query("STRASSE"), role="r", headers=wrapped))
                        if linked["status"] != "pending" or time.monotonic() > deadline:
                            break
                        time.sleep(.02)
                    self.assertEqual(linked["status"], "ready")
                    self.assertFalse(linked["canIndex"])
                    self.assertTrue(linked["partial"])
                    self.assertEqual(linked["omitted"], 2)
                    self.assertEqual(linked["results"][0]["topic"], "/operator")
                    self.assertEqual(linked["results"][0]["time"], "1510000000123000450")
                    self.assertAlmostEqual(linked["results"][0]["seconds"], .12300045)
                    chinese = json.loads(request("POST", endpoint, query("障碍"), role="r", headers=wrapped))
                    self.assertIn("障碍物", chinese["results"][0]["snippet"])
                    request("POST", endpoint, query(""), role="r", headers=wrapped, expected=400)
                    request("DELETE", route, role="a", expected=204)
                    request("POST", endpoint, query("Straße"), role="r", headers=wrapped, expected=404)
                    with closing(server.database()) as db:
                        self.assertEqual(db.execute("SELECT COUNT(*) FROM indexed_messages").fetchone()[0], 0)
                        self.assertNotIn("Straße", str(db.execute("SELECT details FROM audit").fetchall()))
                finally:
                    server.shutdown()
                    thread.join()


if __name__ == "__main__":
    unittest.main()
