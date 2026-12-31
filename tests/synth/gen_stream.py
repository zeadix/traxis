#!/usr/bin/env python3
"""Build local-only, single-file camera-wall samples, never a tracked fixture.

All four profiles share a timed synthetic highway. Each camera projects the
same cars from its own heading. The LiDAR is a surface sampler, not a raw
scanner simulation. No image assets, system timestamps or sensor files.
"""
import argparse
from hashlib import sha256
import heapq
from math import cos, pi, sin, tau
from pathlib import Path
import subprocess
import tempfile

import numpy as np
from PIL import Image, ImageDraw
from mcap.writer import CompressionType, Writer

import gen_drive as g

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "apps/web/.dev-samples/showcase"
SECONDS = 12
# width, height, cameras, points per scan, frames/s, scans/s
PROFILES = {"light": (1280, 720, 4, 10_000, 15, 5), "standard": (1920, 1080, 9, 10_000, 15, 5),
            "smooth": (1920, 1080, 9, 10_000, 30, 10), "stress": (1920, 1080, 9, 100_000, 15, 5)}
YAW = (0, pi, pi/2, -pi/2, pi/4, -pi/4, 3*pi/4, -3*pi/4, 0)
TRAFFIC = ((15, 0, 3, 0, "#0b9fac"), (4, -3.6, 10, 0, "#f38941"), (-4, 3.6, 9, 2, "#659cdb"),
           (-15, 0, 3, 1, "#997cca"), (22, 3.6, 5, -1, "#e85c57"), (-21, -3.6, 7, 2, "#edc55f"))
POINT_TYPE = "sensor_msgs/msg/PointCloud2"


def station(t):
    # 96 metres between the loop boundaries, exactly eight roadside cells.
    return 8*t + 12/pi*(1-cos(t*pi/6))


def cars(t):
    return [(x+a*sin(t*tau/SECONDS+phase), y, fill) for x,y,a,phase,fill in TRAFFIC]


def rgb(color):
    return tuple(bytes.fromhex(color[1:]))


def project(frame, index, i, t):
    """Pinhole projection in base_link with clipping at the near plane."""
    width, height = frame.size
    side, ahead = sin(YAW[index]), cos(YAW[index])
    focal = width*.53
    horizon = height*(.16 if index==8 else .415)
    elevation = 5.0 if index==8 else 1.8
    draw=ImageDraw.Draw(frame)

    def face(vertices, color):
        p=[(x*ahead+y*side, x*side-y*ahead, elevation-z) for x,y,z in vertices]
        if max(r[0] for r in p)<.3:
            return
        points=[]
        prev=p[-1]
        for cur in p:
            if (prev[0]<.3) != (cur[0]<.3):
                a=(.3-prev[0])/(cur[0]-prev[0])
                u=prev[1]+a*(cur[1]-prev[1])
                v=prev[2]+a*(cur[2]-prev[2])
                points.append((width/2+focal*u/.3,horizon+focal*v/.3))
            if cur[0]>=.3:
                points.append((width/2+focal*cur[1]/cur[0],horizon+focal*cur[2]/cur[0]))
            prev=cur
        if points:
            draw.polygon(points, fill=color)

    def road(x,y,l,w,color,z=0):
        face([(x,y,z),(x+l,y,z),(x+l,y+w,z),(x,y+w,z)],color)

    def sidewall(x,y,l,z,h,color):
        face([(x,y,z),(x+l,y,z),(x+l,y,z+h),(x,y,z+h)],color)

    def gate(x,y,l,z,h,color):
        face([(x,y,z),(x,y+l,z),(x,y+l,z+h),(x,y,z+h)],color)

    for k in range(22):
        x=k*width/22
        h=height*(.02+.018*((k*k+index*3+k)%7))
        draw.rectangle((x,horizon-h,x+width/21,horizon), fill="#b4cbd9" if k%3 else "#c0d3e0")
    draw.rectangle((0,horizon,width,height),fill="#b8cad0")
    road(-130,-5.6,260,11.2,"#53677c")
    shift=station(t)
    for side_sign in (-1,1):
        y=side_sign*5.35
        road(-120,y-.06,240,.12,"#fff7e1")
        for k in range(-10,11):
            x=k*12-shift%12
            road(x,side_sign*1.8-.08,4,.16,"#f1f6ff")
        for cell in sorted(range(-5,6), key=lambda k:-abs(k*12-shift%12)):
            x=cell*12-shift%12
            k=(cell+int(shift//12)+side_sign)%4
            y=side_sign*12
            if k!=1:
                h=[5,0,8,4][k]
                sidewall(x,y,10,0,h,"#93aabb")
                sidewall(x,y,10,h-.22,.22,"#dee9ef")
                sidewall(x+.6,y,8.8,1.2,1.6,"#54778e")
                if h>4:
                    sidewall(x+.6,y,8.8,3.6,.8,"#668aa2")
            y=side_sign*8
            sidewall(x-.12,y,.24,0,2.4,"#516068")
            face([(x-1.4,y,1.8),(x,y,4.9),(x+1.4,y,1.8)],"#38918a")
            face([(x,y,1.8),(x,y,4.9),(x+1.4,y,1.8)],"#297977")
        sidewall(-95,side_sign*5.8,190,0,.36,"#f5f5f8")
        sidewall(-95,side_sign*5.8,190,0,.13,"#8097a7")

    for x,y,body in sorted(cars(t),key=lambda c:c[0]*ahead+c[1]*side,reverse=True):
        if x*ahead+y*side < -2.5:
            continue
        road(x-2.4,y-1.05,4.8,2.1,"#374559")
        edge=x-2.15 if x>0 else x+2.15
        near=y-.92 if y>0 else y+.92
        sidewall(x-2.15,near,4.3,.22,.7,body)
        gate(edge,y-.92,1.84,.22,.7,body)
        for wheel in (x-1.45,x+1.45):
            for radius,color in ((.34,"#1e3043"),(.18,"#809cb3")):
                face([(wheel+radius*cos(n*tau/12),near,.34+radius*sin(n*tau/12)) for n in range(12)], color)
        road(x-2.15,y-.92,4.3,1.84,body,.92)
        for offset in (-.8,.35):
            gate(edge,y+offset,.45,.61,.18,"#ffdfbe" if x<0 else "#ff434c")
        gate(edge,y-.25,.5,.34,.15,"#dee9ef")
        face([(x-1.5,near,.92),(x-1,near,1.5),(x+1,near,1.5),(x+1.5,near,.92)],"#244256")
        sidewall(x-.08,near,.15,.92,.58,body)
        for end in ((1,-1) if x>0 else (-1,1)):
            face([(x+end*d,y+r,z) for d,r,z in ((1.5,-.92,.92),(1,-.92,1.5),(1,.92,1.5),(1.5,.92,.92))], "#365470")
        road(x-1,y-.92,2,1.84,body,1.5)
    # An optical frame counter. It repeats in sync across all cameras.
    unit=width//240
    draw.rectangle((width//2-18*unit, height-8*unit, width//2+18*unit, height-2*unit),fill="#1d3045")
    bits=(g.CAM_FPS*SECONDS-1).bit_length()
    for bit in range(bits):
        x=width//2+(4*bit-2*bits+1)*unit
        draw.rectangle((x,height-7*unit,x+2*unit,height-3*unit),fill="#8bf2d2" if i & (1<<(bits-1-bit)) else "#496680")


def cameras(count):
    sky=Image.new("RGB",(g.CAM_W,g.CAM_H))
    draw=ImageDraw.Draw(sky)
    for y in range(g.CAM_H):
        f=min(1.,y/(g.CAM_H*.42))
        draw.line((0,y,g.CAM_W,y),fill=(int(103+126*f),int(171+69*f),int(218+25*f)))
    for ts,t,i in g.ticks(g.CAM_FPS, SECONDS):
        for index in range(count):
            image=sky.copy()
            project(image,index,i,t)
            y,u,v=image.convert("YCbCr").split()
            shape=g.CAM_W//2,g.CAM_H//2
            raw=y.tobytes()+u.resize(shape, Image.Resampling.BOX).tobytes()+v.resize(shape, Image.Resampling.BOX).tobytes()
            yield ts,index,g.rawimage(raw,"camera_"+g.CAM_NAMES[index],ts)


def scene(t, _):
    entities=[]
    for index,(x,y,color) in enumerate(cars(t)):
        box={"pose":g.pose(x,y,.75,0),"size":{"x":4.3,"y":1.84,"z":1.5},
             "color":g.rgba(*(n/255 for n in rgb(color)))}
        entities.append({"frame_id":"base_link","id":"car-"+str(index),"timestamp":g.stamp(t),"cubes":[box]})
    return g.js({"entities":entities})


def lanes(t, _):
    lines=[{"type":0,"thickness":.08,"scale_invariant":False,"color":g.rgba(.8,.87,.93),
            "points":[{"x":x,"y":y,"z":.03} for x in (-40,40)]} for y in (-5.35,-1.8,1.8,5.35)]
    return g.js({"entities":[{"frame_id":"base_link","timestamp":g.stamp(t),"id":"lanes","lines":lines}]})


def signals(t, _):
    return g.js({"speed_mps":8+2*sin(t*pi/6),"front_distance_m":cars(t)[0][0]-4.3,"station_m":station(t)})


def points(t, count):
    """Grid returns on the road, both curbs, walls and moving vehicle roofs."""
    col=count//200
    points=np.empty((200,col,4),dtype="<f4")
    points[:,:,0]=(np.arange(col)-col//2)*62.5/col
    points[:96,:,1]=np.linspace(-5.5,5.5,96)[:,None]
    points[:96,:,2]=0
    points[:96,:,3]=28
    points[[1,32,63,94],:,3]=220
    for side,base in ((-1,96),(1,130)):
        wall=points[base:base+34]
        wall[:,:,1]=side*12
        wall[:,:,2]=np.linspace(.1,4,34)[:,None]
        wall[:,:,3]=60
        wall[:3,:,1]=side*5.8
        wall[:3,:,3]=180
        wall[:,(wall[0,:,0]+station(t))%12>10,1]=side*14
    for n,(x,y,_) in enumerate(cars(t)):
        roof=points[164+6*n:170+6*n]
        roof[:,:,0]=x+np.linspace(-1,1,col)
        roof[:,:,1]=y+np.linspace(-.92,.92,6)[:,None]
        roof[:,:,2]=1.5
        roof[:,:,3]=254
    fields=[g.T["sensor_msgs/msg/PointField"](name=name,offset=n*4,datatype=7,count=1)
            for n,name in enumerate(("x","y","z","intensity"))]
    msg=g.T[POINT_TYPE](header=g.header("base_link",t),height=200,width=col,fields=fields,is_bigendian=False,
                        point_step=16,row_step=16*col,data=points.view(np.uint8).reshape(-1),is_dense=True)
    return g.TS.serialize_cdr(msg,POINT_TYPE)


def recording(file, profile):
    g.CAM_W,g.CAM_H,count,size,g.CAM_FPS,lidar_hz=PROFILES[profile]
    with file.open("xb") as out:
        w=Writer(out,compression=CompressionType.ZSTD)
        w.start(profile="ros2",library="traxis synth")
        sid=w.register_schema("foxglove.RawImage","protobuf",
            b"message RawImage { Time timestamp = 1; string frame_id = 2; uint32 width = 3; uint32 height = 4; string encoding = 5; uint32 step = 6; bytes data = 7; }")
        ids=[w.register_channel("/sensors/cameras/"+name+"/raw_image","protobuf",sid) for name in g.CAM_NAMES[:count]]
        streams=[((ts,ids[index],raw) for ts,index,raw in cameras(count))]
        for topic,name,hz,make in [
            ("/vehicle/state","json",30,signals),
            ("/planning/scene/objects","foxglove.SceneUpdate",10,scene),
            ("/map/lane_lines","foxglove.SceneUpdate",1,lanes),
        ]:
            sid=w.register_schema(name,"json",b"")
            cid=w.register_channel(topic,"json",sid)
            streams.append(g.tagged(cid,g.timed(hz,SECONDS,make)))
        sid=w.register_schema(POINT_TYPE,"ros2msg",g.TS.generate_msgdef(POINT_TYPE)[0].encode())
        cid=w.register_channel("/sensors/lidar/points","cdr",sid)
        streams.append(g.tagged(cid,g.timed(lidar_hz,SECONDS,lambda t,i:points(t,size))))
        for ts,cid,data in heapq.merge(*streams,key=lambda item:item[0]):
            w.add_message(cid,log_time=ts,publish_time=ts,data=data)
        w.finish()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only",choices=PROFILES)
    parser.add_argument("--missing",action="store_true", help="Skip previously generated bundles")
    parser.add_argument("--out",type=Path,default=OUT)
    parser.add_argument("--cli",type=Path,default=ROOT/"target/release/xvdata")
    args=parser.parse_args()
    out=args.out.resolve()
    if out.is_relative_to(ROOT) and out!=OUT:
        parser.error("In-repository output is restricted to apps/web/.dev-samples/showcase")
    out.mkdir(exist_ok=True,parents=True)
    for profile in ([args.only] if args.only else PROFILES):
        name="stream-"+profile
        dest=out/(name+".xvp")
        if args.missing and dest.is_file() and not dest.is_symlink():
            subprocess.run([args.cli,"validate",dest],check=True)
            continue
        if dest.exists():
            parser.error(f"Already exists: {dest}. Choose a fresh --out location.")
        with tempfile.TemporaryDirectory(prefix="traxis-stream-") as folder:
            folder=Path(folder)
            source=folder/(name+".mcap")
            recording(source,profile)
            pkg=folder/name
            subprocess.run([args.cli,"convert",source,"-o",pkg,"--video","--codec","avc","--crf","29",
                            "--max-width","0","--compression","compact"],check=True)
            bundle=folder/dest.name
            subprocess.run([args.cli,"bundle",pkg,"-o",bundle],check=True)
            subprocess.run([args.cli,"validate",bundle,"--source",source],check=True)
            subprocess.run(["node",ROOT/"tests/synth/check-distinct-cameras.mjs",pkg,profile],check=True)
            with dest.open("xb") as fp:
                data=bundle.read_bytes()
                fp.write(data)
            print(f"{name} {len(data)} bytes SHA256 {sha256(data).hexdigest()}")


if __name__=="__main__":
    main()
