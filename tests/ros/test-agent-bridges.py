"""Local, synthetic Foxglove/rosbridge publishers. Requires websockets >= 12."""
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import threading
import time
from websockets.sync.server import serve
from websockets.exceptions import ConnectionClosed


def source(ws):
    try:
        fox = bool(ws.subprotocol)
        if fox:
            ws.send(json.dumps(dict(op="advertise",channels=[
                dict(id=7, topic="/demo", encoding="json", schemaName="Demo", schema="{}")])))
        else:
            req = json.loads(ws.recv(timeout=3))
            assert req["service"]=="/rosapi/topics"
            ws.send(json.dumps(dict(op="service_response",id=req["id"],
                                    values=dict(topics=["/demo"],types=["Demo"]))))
        assert json.loads(ws.recv(timeout=3))["op"]=="subscribe"
        for i in range(10):
            if fox:
                ws.send(struct.pack("<BIQ",1,7,time.time_ns())+json.dumps({"seq":i}).encode())
            else:
                ws.send(json.dumps(dict(op="publish",topic="/demo",msg={"seq":i})))
            time.sleep(.02)
    except ConnectionClosed:
        pass


for name in ("rosbridge","foxglove"):
    with tempfile.TemporaryDirectory() as root, serve(source,"127.0.0.1",0,
            subprotocols=["foxglove.websocket.v1"] if name=="foxglove" else None) as server:
        thread=threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        try:
            result = subprocess.check_output([sys.executable,"tools/agent/traxis_agent.py",
                  "record","--source",name,"--topics","/demo","--connect",
                  f"ws://127.0.0.1:{server.socket.getsockname()[1]}","--seconds","2","-o",root],
                  timeout=15)
            state=json.loads(result)
            assert state["reconnects"]>=1 and state["messages"]>=20 and not state["dropped"],state
            subprocess.run([os.environ.get("TRAXIS_CLI","xvdata"),"validate",*Path(root).glob("*.xvp")],check=True)
            print("OK",name,"reconnected")
        finally:
            server.shutdown()
            thread.join(timeout=3)
