"""Scale explicit camera intrinsics. Keep the original message untouched."""
import math
import struct
from typing import NamedTuple

from camera_input import RosReader, fields
from sources import descriptor


class Calibration(NamedTuple):
    stamp: int
    frame_id: bytes
    width: int
    height: int
    model: bytes
    d: tuple
    k: tuple
    r: tuple
    p: tuple


def is_calibration(desc):
    return desc.get("schemaName","").replace("/msg/", "/") in (
        "sensor_msgs/CameraInfo", "foxglove.CameraCalibration")


def calibration(desc, data):
    """Decline unknown, cropped or ambiguous inputs instead of guessing K."""
    try:
        if desc.get("encoding") in ("cdr", "ros1"):
            r = RosReader(data, desc["encoding"] == "cdr")
            height, width = r.u32(), r.u32()
            model = r.string()
            n = r.u32()
            if n > 32:
                return None
            if r.cdr:
                r.read(-(r.pos-4) % 8)
            values = struct.unpack(r.endian+str(30+n)+"d", r.read((30+n)*8))
            bin_x, bin_y, x, y, roi_h, roi_w = struct.unpack(r.endian+"6I",r.read(24))
            rectify = r.read(1)[0]
            if (max(bin_x,bin_y) > 1 or x or y or rectify or
                    roi_w not in (0,width) or roi_h not in (0,height)):
                return None
            c = Calibration(r.header_ns,r.frame_id,width,height,model,values[:n],
                            values[n:n+9],values[n+9:n+18],values[n+18:])
        elif desc.get("encoding") == "protobuf":
            f = fields(data)
            if isinstance(f.get(2),int):
                wi,hi,model,d,frame_id = 2,3,4,5,9
            else:
                wi,hi,model,d,frame_id = 3,4,5,6,2
            def doubles(key):
                value = f.get(key,b"")
                if isinstance(value,int) or len(value)>256:
                    raise ValueError("invalid packed doubles")
                return struct.unpack("<%dd" % (len(value)//8),value)
            if isinstance(f.get(frame_id),int) or isinstance(f.get(model),int):
                return None
            stamp=fields(f[1])
            c = Calibration(stamp.get(1,0)*1_000_000_000+stamp.get(2,0),bytes(f[frame_id]),
                            f[wi],f[hi],bytes(f[model]),*(doubles(d+i) for i in range(4)))
        else:
            return None
        if (not c.frame_id or not 0<=c.stamp<2**31*1_000_000_000 or not 0<c.width<=65535 or
                not 0<c.height<=65535 or len(c.d)>32 or len(c.k)!=9 or len(c.r)!=9 or
                len(c.p)!=12 or c.k[0]<=0 or c.k[4]<=0 or
                not all(map(math.isfinite,c.d+c.k+c.r+c.p))):
            return None
        return c
    except (ValueError, OverflowError, TypeError, IndexError, KeyError, struct.error):
        return None


ROS2_INFO = """std_msgs/Header header
uint32 height
uint32 width
string distortion_model
float64[] d
float64[9] k
float64[9] r
float64[12] p
uint32 binning_x
uint32 binning_y
sensor_msgs/RegionOfInterest roi
================================================================================
MSG: std_msgs/Header
builtin_interfaces/Time stamp
string frame_id
================================================================================
MSG: builtin_interfaces/Time
int32 sec
uint32 nanosec
================================================================================
MSG: sensor_msgs/RegionOfInterest
uint32 x_offset
uint32 y_offset
uint32 height
uint32 width
bool do_rectify
"""


def derived(topic, c, width, height):
    """ROS2 CameraInfo, CDR little endian. Scale rows in K and P only."""
    sx, sy = width/c.width, height/c.height
    k = [v*(sx,sy,1)[i//3] for i,v in enumerate(c.k)]
    p = [v*(sx,sy,1)[i//4] for i,v in enumerate(c.p)]
    def string(value):
        return struct.pack("<I",len(value)+1) + value + b"\0" + bytes(-(len(value)+1)%4)
    payload = bytearray(b"\0\1\0\0")
    payload.extend(struct.pack("<II", *divmod(c.stamp,1_000_000_000)))
    payload.extend(string(c.frame_id))
    payload.extend(struct.pack("<II",height,width))
    payload.extend(string(c.model))
    payload.extend(struct.pack("<I",len(c.d)))
    payload.extend(bytes(-(len(payload)-4)%8))
    payload.extend(struct.pack("<%dd" % (30+len(c.d)), *c.d,*k,*c.r,*p))
    payload.extend(bytes(25))
    return descriptor(topic,"sensor_msgs/msg/CameraInfo","cdr",ROS2_INFO,"ros2msg"),bytes(payload)
