#!/usr/bin/env python3
"""Self-contained Traxis workshops. Only synthetic inputs, new temp paths and loopback sockets."""
import argparse
import asyncio
import base64
import json
import math
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
T0 = 1_700_000_000_000_000_000
STEP = 100_000_000
WIDTH, HEIGHT = 320, 180


def binary(name):
    path = ROOT / "target/debug" / (name + (".exe" if os.name == "nt" else ""))
    if not path.is_file():
        raise SystemExit("Build the local tools first: cargo build -p xv-cli -p xvp-agent")
    return str(path)


def capture(directory, name, warn_at=None):
    from mcap.writer import Writer, CompressionType
    path = directory / (name + ".mcap")
    with path.open("xb") as file:
        writer = Writer(file, compression=CompressionType.NONE)
        writer.start()
        ros = writer.register_schema("practice/msg/State", "ros2msg", b"float32 temperature\nuint32 serial\n")
        cdr = writer.register_channel("/motor", "cdr", ros)
        status = writer.register_channel("/vehicle", "json", 0)
        for i in range(101):
            ns = T0 + i * STEP
            event = "BRAKE_WARN" if warn_at == i else "OK"
            state = dict(speed=round(36 + 15*math.sin(i/17), 2), event=event, driver="SYNTHETIC_ONLY")
            writer.add_message(status, ns, json.dumps(state).encode(), ns-5, i)
            payload = struct.pack("<4sfI", b"\0\1\0\0", 31 + i/10, 9101)
            writer.add_message(cdr, ns, payload, ns-5, i)
        writer.finish()
    cli = binary("xvdata")
    package = directory / name
    bundle = directory / (name + ".xvp")
    subprocess.run([cli,"convert",path,"-o",package],check=True, stdout=subprocess.DEVNULL)
    subprocess.run([cli,"bundle",package,"-o",bundle],check=True, stdout=subprocess.DEVNULL)
    return path, bundle


def convert(directory):
    from mcap.reader import make_reader
    source, bundle = capture(directory,"braking",40)
    policy = directory / "allowlist.json"
    policy.write_text(json.dumps({"/vehicle":["/speed","/event"],"/motor":["/temperature"]}))
    result = directory / "share.mcap"
    subprocess.run([binary("xvdata"),"export-mcap",bundle,"-o",result,"--redact-fields",policy],check=True)
    with result.open("rb") as file:
        rows = list(make_reader(file).iter_messages())
        if len(rows) != 202:
            raise RuntimeError("Expected 202 messages")
        for schema, channel, message in rows:
            fields = {"/vehicle":{"speed","event"}, "/motor":{"temperature"}}[channel.topic]
            if (schema or channel.message_encoding != "json" or set(json.loads(message.data)) != fields or
                    message.log_time-message.publish_time != 5 or message.log_time != T0+STEP*message.sequence):
                raise RuntimeError("Export changed timestamps or included fields outside the allowlist")
    print("Verified 202 messages, original timestamps, no driver or serial fields.")
    print("MCAP → single XVP → redacted MCAP:", source.name, bundle.name, result.name)


def test_pattern(count, compressed=False):
    args = ["ffmpeg","-nostdin","-v","error","-f","lavfi","-i",
            f"testsrc2=s={WIDTH}x{HEIGHT}:r=10","-frames:v",str(count),"-threads:v","1"]
    if compressed:
        args += ["-c:v","mjpeg","-f","mjpeg"]
    else:
        args += ["-pix_fmt","rgb24","-f","rawvideo"]
    return subprocess.check_output([*args,"pipe:1"], timeout=20)


def record(root, width):
    sys.path.insert(0,str(ROOT/"tools/agent"))
    os.environ["TRAXIS_WRITER"] = binary("xvp-agent")
    from camera_input import inspect_image
    from traxis_agent import Segment
    from sources import descriptor
    count = 40
    pixels = test_pattern(count)
    frame_size = WIDTH*HEIGHT*3
    desc = descriptor("/camera/image","sensor_msgs/Image","ros1")
    header = (struct.pack("<I",3)+b"cam"+struct.pack("<III",HEIGHT,WIDTH,4)+
              b"rgb8\0"+struct.pack("<II",WIDTH*3,frame_size))
    if len(pixels) != frame_size*count:
        raise RuntimeError("Truncated synthetic camera")
    print("Same 40 frames at 10 Hz. Bytes include the recording index and metadata.")
    for codec, encoder in (("raw",None),("jpeg","mjpeg"),("h264","libx264")):
        folder = root / codec
        folder.mkdir()
        cfg = SimpleNamespace(source="synthetic",device="bench",output=folder,serve=None,origin=[])
        segment = Segment(cfg)
        policy = dict(codec=codec,encoder=encoder,width=width,fps=10,gop=1,quality=85) if encoder else None
        if codec == "h264":
            policy.pop("quality")
            policy["crf"] = 23
        info = dict(hz=10,encoded=0,skipped=0,outputBytes=0,dropped=0)
        try:
            for i in range(count):
                stamp = T0+i*STEP
                payload = (struct.pack("<III",i,*divmod(stamp,10**9))+header+
                           pixels[i*frame_size:(i+1)*frame_size])
                segment.record((0,desc,payload,stamp,stamp,i),policy,info,inspect_image(desc,payload))
        finally:
            segment.close()
        meta = json.loads((segment.path/"manifest.json").read_text())
        if int(meta["message_count"]) != count or info["skipped"] or info["dropped"]:
            raise RuntimeError("Incomplete camera capture")
        size = sum(p.stat().st_size for p in segment.path.rglob("*") if p.is_file())
        print(codec, "width",width if encoder else WIDTH, size,"bytes",segment.path)


async def live(check):
    from websockets.asyncio.server import serve
    from websockets.asyncio.client import connect
    import time
    frames = test_pattern(40,True).split(b"\xff\xd9")[:-1]
    if len(frames)!=40:
        raise RuntimeError("Truncated synthetic preview")
    images = [base64.b64encode(data+b"\xff\xd9").decode() for data in frames]
    types = {"/speed":"std_msgs/Float64", "/camera/image/compressed":"sensor_msgs/CompressedImage"}

    async def handler(socket):
        topics=set()

        async def publish():
            i=0
            while True:
                sec, ns = divmod(time.time_ns(),10**9)
                for topic in tuple(topics):
                    msg = (dict(data=36+15*math.sin(i/17)) if topic=="/speed" else
                           dict(header=dict(frame_id="cam",seq=i,stamp=dict(secs=sec,nsecs=ns)),
                                format="jpeg",data=images[i%len(images)]))
                    await socket.send(json.dumps(dict(op="publish",topic=topic,type=types[topic],msg=msg)))
                i+=1
                await asyncio.sleep(.1)

        task = asyncio.create_task(publish())
        try:
            async for text in socket:
                data=json.loads(text)
                topic=data.get("topic")
                if data.get("op")=="subscribe" and topic in types:
                    topics.add(topic)
                elif data.get("op")=="unsubscribe":
                    topics.discard(topic)
                elif data.get("service")=="/rosapi/topics":
                    await socket.send(json.dumps(dict(op="service_response",id=data.get("id"),result=True,
                        service="/rosapi/topics",values=dict(topics=list(types),types=list(types.values())))))
        finally:
            task.cancel()
            await asyncio.gather(task,return_exceptions=True)

    async with serve(handler,"127.0.0.1",0 if check else 9099,max_size=65536) as server:
        address="ws://127.0.0.1:"+str(server.sockets[0].getsockname()[1])
        print("ROSBridge",address,types,flush=True)
        if not check:
            return await asyncio.Future()
        async with connect(address) as client:
            for topic in types:
                await client.send(json.dumps(dict(op="subscribe",topic=topic)))
            seen=set()
            for _ in range(4):
                result=json.loads(await asyncio.wait_for(client.recv(),3))
                seen.add(result["topic"])
            if seen!=set(types):
                raise RuntimeError("Missing stream")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("task",choices=["record","convert","cloud","live"])
    parser.add_argument("--width",type=int,choices=[160,320],default=320,help="Encoded width. Raw stays 320×180.")
    parser.add_argument("--role",choices=["reader","editor","admin"],default="editor")
    parser.add_argument("--check",action="store_true",help="Verify, stop services and discard temporary outputs")
    args=parser.parse_args()
    if args.task=="live":
        return asyncio.run(live(args.check))
    if args.task=="cloud":
        from practice_cloud import library
        with tempfile.TemporaryDirectory(prefix="traxis-library-") as temp:
            return library(Path(temp),binary("xvdata"),capture,args.role,args.check)
    if args.check:
        with tempfile.TemporaryDirectory(prefix="traxis-check-") as temp:
            return convert(Path(temp)) if args.task=="convert" else record(Path(temp),args.width)
    out=Path(tempfile.mkdtemp(prefix="traxis-"+args.task+"-"))
    print("New practice folder:",out,flush=True)
    convert(out) if args.task=="convert" else record(out,args.width)


if __name__=="__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
