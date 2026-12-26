#!/usr/bin/env python3
"""合成一份可以公开的行车录制：drive.mcap。

相机画面是 ffmpeg 的测试图，其余话题都是按时间算出来的数，话题名全部是通用名。里面没有任何真实数据，
生成的录制和转换产物仅保存在仓库外，不要提交。

    python3 tests/synth/gen_drive.py out.mcap [--seconds 30] [--cameras 4] [--camera-noise 60]

要 python 包 rosbags、mcap、numpy，PATH 上有 ffmpeg。同样的参数产出逐字节相同的文件：
帧号定时间，位置和数值都是时间的函数，没有随机数、没有当前时间。

录制内容（默认 30 秒）：
  相机    foxglove.RawImage（标准字段布局，yuv420p，640x360，15 fps），画面是 testsrc2 / testsrc / rgbtestsrc / smptebars
  场景    foxglove.SceneUpdate（JSON）：自车、别的车、行人、车道线、规划轨迹、各类图元
  TF      foxglove.FrameTransform（JSON）：/tf 10 Hz、/tf_static 一条
  日志    foxglove.Log（protobuf）：/system/events 1 Hz
  ROS 2   CDR：里程计、位姿、路径、点云、雷达、栅格图、速度、IMU、关节、Marker、诊断、日志、GPS、图像
  数值    JSON：车速、转向、轮速、电量、定位、轨迹、感知统计、IMU、系统健康、制动
  其它    JSON：日志、系统信息、配置
"""
import argparse
import heapq
import json
import math
import os
import struct
import subprocess
import sys
import zlib

import numpy as np

try:
    from mcap.writer import CompressionType, Writer
    from rosbags.typesys import Stores, get_typestore
except ImportError:
    print("需要 rosbags 与 mcap：python3 -m pip install rosbags mcap", file=sys.stderr)
    sys.exit(1)

T0 = 1_700_000_000_000_000_000  # 固定起点（纳秒）
CAM_W, CAM_H, CAM_FPS = 640, 360, 15
CAM_NAMES = ["front", "rear", "left", "right", "front_left", "front_right", "rear_left", "rear_right", "roof"]
CAM_SOURCES = ["testsrc2", "testsrc", "rgbtestsrc", "smptebars"]
# Independent motion graphs for the nine-camera HTTP benchmark. Preserve
# the default repeating and static patterns used by the existing fixtures.
MOTION_GRAPHS = {
    "front": "testsrc2={size}",
    "rear": "testsrc={size},format=yuv420p,scroll=h=-0.013:v=0.002",
    "left": "smptehdbars={size},rotate=0.29*t+0.5:fillcolor=darkblue",
    "right": "rgbtestsrc={size},format=yuv420p,scroll=h=0.005:v=0.027",
    "front_left": "testsrc2={size},hflip,vflip,lenscorrection=k1=-0.62:k2=0.32:i=bilinear",
    "front_right": "yuvtestsrc={size},format=yuv420p,drawgrid=w=110:h=72:t=3:c=white,scroll=h=-0.008:v=-0.011",
    "rear_left": "pal75bars={size},format=yuv420p,scroll=h=0.017,lenscorrection=k1=0.52:k2=-0.18:i=bilinear",
    "rear_right": "testsrc={size},format=yuv420p,hflip,rotate=-0.14*t-0.6:fillcolor=indigo",
    "roof": "gradients={size}:seed=17:n=4:c0=blue:c1=orange:c2=cyan:c3=purple:speed=0.056,"
            "format=yuv420p,drawgrid=w=80:h=80:t=4:c=black@0.6,rotate=0.08*t:fillcolor=teal",
}
IMG_W, IMG_H = 320, 180
TS = get_typestore(Stores.ROS2_HUMBLE)
T = TS.types


# ======================================================== 小工具
def ns(t):
    return T0 + round(t * 1e9)


def ticks(hz, seconds):
    """固定频率的时间序列：(绝对时间, 第几秒, 序号)。"""
    n = int(round(seconds * hz))
    return ((ns(i / hz), i / hz, i) for i in range(n))


def timed(hz, seconds, make):
    """(绝对时间, make(秒, 序号))。make 是参数：循环里直接写生成器表达式会晚绑定，所有通道都变成最后一个。"""
    return ((at, make(t, i)) for at, t, i in ticks(hz, seconds))


def tagged(cid, payloads):
    return ((at, cid, data) for at, data in payloads)


def varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def pb_bytes(field, data):
    return varint(field << 3 | 2) + varint(len(data)) + data


def pb_varint(field, value):
    return varint(field << 3 | 0) + varint(value)


def rawimage(frame, frame_id, stamp_ns=T0):
    """标准的 foxglove.RawImage：1 timestamp / 2 frame_id / 3 width / 4 height / 5 encoding / 6 step / 7 data。"""
    sec, nsec = divmod(stamp_ns, 1_000_000_000)
    return (pb_bytes(1, pb_varint(1, sec) + pb_varint(2, nsec)) + pb_bytes(2, frame_id.encode())
            + pb_varint(3, CAM_W) + pb_varint(4, CAM_H) + pb_bytes(5, b"yuv420p")
            + pb_varint(6, CAM_W * 3 // 2) + pb_bytes(7, frame))


def js(obj):
    return json.dumps(obj, separators=(",", ":"), allow_nan=False).encode()


def png(width, height, rows):
    """最简 PNG（8 位真彩色、不做行过滤）。"""
    raw = b"".join(b"\x00" + bytes(v for px in row for v in px) for row in rows)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


# (来源, 级别, 正文)：级别是 foxglove.Log 的枚举，1 DEBUG / 2 INFO / 3 WARNING / 4 ERROR / 5 FATAL
FOXGLOVE_LOGS = [("planner", 1, "planner tick"), ("perception", 2, "perception tick"), ("camera", 3, "frame dropped")]


def foxglove_log(t, seconds, i):
    """foxglove.Log：1 timestamp / 2 level / 3 message / 4 name / 5 file / 6 line。第 6–9 秒与第 22 秒之后报错。"""
    bad = 6.0 <= t < 9.0 or t >= 22.0
    name, level, text = ("controller", 4, "controller timeout") if bad else FOXGLOVE_LOGS[i % 3]
    return (pb_bytes(1, pb_varint(1, T0 // 1_000_000_000) + pb_varint(2, round(t * 1e9) % 1_000_000_000)) + pb_varint(2, level)
            + pb_bytes(3, text.encode()) + pb_bytes(4, name.encode()) + pb_bytes(5, b"synth.cpp") + pb_varint(6, 100 + i))


def stamp(t):
    base = T0 // 1_000_000_000
    return {"sec": base + int(t), "nsec": round((t - int(t)) * 1e9)}


def rgba(r, g, b, a=1.0):
    return {"r": r, "g": g, "b": b, "a": a}


def quat_from_yaw(yaw):
    return {"x": 0.0, "y": 0.0, "z": math.sin(yaw / 2), "w": math.cos(yaw / 2)}


def pose(x, y, z, yaw):
    return {"position": {"x": x, "y": y, "z": z}, "orientation": quat_from_yaw(yaw)}


def header(frame_id, t):
    base = T0 // 1_000_000_000
    return T["std_msgs/msg/Header"](stamp=T["builtin_interfaces/msg/Time"](sec=base + int(t), nanosec=round((t - int(t)) * 1e9)), frame_id=frame_id)


# ======================================================== 车的运动：一条八字形环线
def pose_at(t, seconds):
    """(x, y, yaw, speed_mps)。"""
    w = 2 * math.pi / seconds
    x, y = 40.0 * math.sin(w * t), 22.0 * math.sin(2 * w * t)
    dx, dy = 40.0 * w * math.cos(w * t), 44.0 * w * math.cos(2 * w * t)
    return x, y, math.atan2(dy, dx), math.hypot(dx, dy)


def local_to_map(t, seconds, ahead, side, z=0.0):
    """车体坐标（前、左）→ map 坐标。"""
    x, y, yaw, _ = pose_at(t, seconds)
    return x + ahead * math.cos(yaw) - side * math.sin(yaw), y + ahead * math.sin(yaw) + side * math.cos(yaw), z


# ======================================================== JSON 通道：每个函数 (t, seconds, i) → bytes
def scene_objects(t, seconds, i):
    """自车、别的车、行人。car-7 第 10 秒才出现；car-3 第 20 秒被删掉，之后不再有。"""
    x, y, yaw, _ = pose_at(t, seconds)
    car = lambda cx, cy, color: {"pose": pose(cx, cy, 0.7, yaw), "size": {"x": 4.4, "y": 1.9, "z": 1.4}, "color": color}
    entities = [{"id": "ego", "timestamp": stamp(t), "frame_id": "map",
                 "cubes": [{"pose": pose(x, y, 0.75, yaw), "size": {"x": 4.6, "y": 2.0, "z": 1.5}, "color": rgba(0.20, 0.45, 0.95)}]}]
    for cid, ahead, side, gain in [("car-0", 12.0, -3.5, 0.9), ("car-1", -9.0, -3.5, 1.1), ("car-2", 18.0, 3.5, 1.05),
                                   ("car-3", 7.0, 3.5, 0.8), ("car-4", -16.0, -3.5, 1.0), ("car-5", 24.0, 3.5, 0.95),
                                   ("car-6", -24.0, 3.5, 1.1)]:
        if cid == "car-3" and t >= 20.0:
            continue
        cx, cy, _ = local_to_map(t, seconds, ahead * gain, side)
        entities.append({"id": cid, "timestamp": stamp(t), "frame_id": "map", "cubes": [car(cx, cy, rgba(0.85, 0.30, 0.25))]})
    if t >= 10.0:
        cx, cy, _ = local_to_map(t, seconds, 5.0, 7.0)
        entities.append({"id": "car-7", "timestamp": stamp(t), "lifetime": {"sec": 0, "nsec": 500_000_000}, "frame_id": "map",
                         "cubes": [car(cx, cy, rgba(0.95, 0.80, 0.20))]})
    for k in range(4):
        px, py, _ = local_to_map(t, seconds, 14.0 + 6.0 * k, -9.0 + 0.6 * math.sin(t + k))
        entities.append({"id": f"ped-{k}", "timestamp": stamp(t), "frame_id": "map",
                         "spheres": [{"pose": pose(px, py, 0.9, 0.0), "size": {"x": 0.5, "y": 0.5, "z": 1.8}, "color": rgba(0.95, 0.65, 0.15)}]})
    msg = {"entities": entities}
    if 20.0 <= t < 20.1:
        msg = {"deletions": [{"id": "car-3", "timestamp": stamp(t)}], "entities": entities}
    return js(msg)


def scene_primitives(t, seconds, i):
    """各类图元各一个，摆在自车周围。"""
    _, _, yaw, speed = pose_at(t, seconds)
    at = lambda ahead, side, z=0.0: pose(*local_to_map(t, seconds, ahead, side, z), yaw)
    entity = {
        "id": "primitives", "timestamp": stamp(t), "frame_id": "map",
        "arrows": [{"pose": at(6.0, 0.0, 0.2), "color": rgba(0.2, 0.9, 0.4), "shaft_diameter": 0.15, "head_length": 0.5, "head_diameter": 0.4}],
        "cylinders": [{"pose": at(3.0, -5.0, 0.6), "color": rgba(0.6, 0.4, 0.9), "size": {"x": 0.4, "y": 0.4, "z": 1.2}}],
        "triangles": [{"pose": at(-3.0, 5.0), "color": rgba(0.3, 0.8, 0.9, 0.8),
                       "points": [{"x": 0.0, "y": 0.0, "z": 0.0}, {"x": 2.0, "y": 0.0, "z": 0.0}, {"x": 0.0, "y": 2.0, "z": 0.0}]}],
        "texts": [{"pose": at(0.0, 0.0, 2.6), "color": rgba(1.0, 1.0, 1.0), "text": f"{speed * 3.6:.1f} km/h",
                   "billboard_target_size": {"x": 3.0, "y": 0.8, "z": 0.0}, "font_size": 28.0}],
        "spheres": [{"pose": at(-6.0, -4.0, 1.0), "color": rgba(0.95, 0.3, 0.7), "size": {"x": 1.0, "y": 1.0, "z": 1.0}}],
        "lines": [{"pose": at(0.0, 0.0), "color": rgba(1.0, 0.9, 0.2), "thickness": 0.08, "scale_invariant": False,
                   "points": [{"x": float(k), "y": 1.5 * math.sin(k * 0.8 + t), "z": 0.3} for k in range(25)]}],
    }
    return js({"entities": [entity]})


def lane_lines(t, seconds, i):
    """车道线：自车前后各 60 米，左右 1.9 米（黄）与 5.7 米（白）；frame_locked。"""
    _, _, yaw, _ = pose_at(t, seconds)
    lines = [{"pose": pose(*local_to_map(t, seconds, 0.0, side), yaw),
              "color": rgba(0.95, 0.95, 0.95, 0.9) if abs(side) > 3 else rgba(0.95, 0.85, 0.1),
              "thickness": 0.12, "scale_invariant": False, "points": [{"x": float(k), "y": 0.0, "z": 0.02} for k in range(-60, 61, 2)]}
             for side in (-5.7, -1.9, 1.9, 5.7)]
    return js({"entities": [{"id": "lanes", "timestamp": stamp(t), "frame_id": "map", "frame_locked": True, "lines": lines}]})


def scene_trajectory(t, seconds, i):
    """规划轨迹：自车前方 30 米的一条线（map 坐标），每 3 米一个点。"""
    yaw = pose_at(t, seconds)[2]
    pts = [{"x": px, "y": py, "z": 0.3} for px, py, _ in (local_to_map(t, seconds, 1.5 * k, 0.0) for k in range(20))]
    return js({"entities": [{"id": "trajectory", "timestamp": stamp(t), "frame_id": "map",
                            "lines": [{"pose": pose(0.0, 0.0, 0.0, yaw), "color": rgba(0.2, 0.95, 0.6), "thickness": 0.25,
                                       "scale_invariant": False, "points": pts}],
                            "spheres": [{"pose": pose(p["x"], p["y"], 0.3, 0.0), "size": {"x": 0.3, "y": 0.3, "z": 0.3}, "color": rgba(0.2, 0.95, 0.6)}
                                        for p in pts[2::3]]}]})


def tf_message(t, seconds, i):
    x, y, yaw, _ = pose_at(t, seconds)
    frames = [("map", "base_link", x, y, 0.0, yaw), ("base_link", "lidar", 0.0, 0.0, 1.65, 0.0),
              ("base_link", "camera_front", 1.9, 0.0, 1.2, 0.0), ("base_link", "camera_rear", -1.2, 0.0, 1.0, math.pi),
              ("base_link", "camera_left", 0.6, 0.9, 1.0, math.pi / 2), ("base_link", "camera_right", 0.6, -0.9, 1.0, -math.pi / 2)]
    # foxglove.FrameTransforms 的形状：{frameTransforms: [...]}（一条消息里一组变换）
    return js({"frameTransforms": [{"timestamp": stamp(t), "parent_frame_id": p, "child_frame_id": c,
                                    "translation": {"x": tx, "y": ty, "z": tz}, "rotation": quat_from_yaw(r)} for p, c, tx, ty, tz, r in frames]})


def tf_static(t, seconds, i):
    return js({"frameTransforms": [{"timestamp": stamp(t), "parent_frame_id": "base_link", "child_frame_id": "imu",
                                    "translation": {"x": 0.0, "y": 0.0, "z": 1.4}, "rotation": quat_from_yaw(0.0)}]})


def state(t, seconds, i):
    _, _, _, speed = pose_at(t, seconds)
    return js({"speed_kph": speed * 3.6, "steering_deg": 18.0 * math.sin(t * 0.7), "gear": 4 if speed > 2.0 else 1,
               "brake": max(0.0, math.sin(t * 1.3)) * 0.4, "throttle": 0.2 + 0.1 * math.cos(t * 0.9),
               "accel_mps2": 0.8 * math.cos(t * 1.1), "odometer_m": speed * t, "yaw_rate": 0.3 * math.sin(t * 0.5)})


def wheels(t, seconds, i):
    _, _, _, speed = pose_at(t, seconds)
    return js({"fl_rpm": speed / 0.33, "fr_rpm": speed / 0.33, "rl_rpm": speed / 0.33, "rr_rpm": speed / 0.33,
               "fl_temp_c": 45.0 + 5.0 * math.sin(t), "fr_temp_c": 45.0 + 5.0 * math.cos(t),
               "rl_temp_c": 40.0 + 4.0 * math.sin(t * 0.8), "rr_temp_c": 40.0 + 4.0 * math.cos(t * 0.8),
               "fl_pressure_kpa": 230.0, "fr_pressure_kpa": 231.0, "rl_pressure_kpa": 228.0, "rr_pressure_kpa": 229.0})


def power(t, seconds, i):
    _, _, _, speed = pose_at(t, seconds)
    current = 8.0 * speed
    return js({"soc_pct": 82.0 - t * 0.01, "voltage_v": 398.0 + 2.0 * math.sin(t * 0.3), "current_a": current,
               "power_kw": 0.398 * current, "motor_temp_c": 55.0 + 10.0 * (speed / 10.0)})


def localization(t, seconds, i):
    x, y, yaw, _ = pose_at(t, seconds)
    return js({"x": x, "y": y, "z": 0.0, "yaw": yaw, "pitch": 0.01 * math.sin(t), "roll": 0.02 * math.cos(t),
               "lat": 31.2304 + y * 9.0e-6, "lon": 121.4737 + x * 1.05e-5, "alt": 12.0 + 0.5 * math.sin(t * 0.2),
               "hdop": 0.8 + 0.2 * math.sin(t * 0.4), "status": 2, "satellites": 19})


def uncertainty(t, seconds, i):
    return js({"pos_std_x": 0.05 + 0.02 * math.sin(t), "pos_std_y": 0.06 + 0.02 * math.cos(t), "yaw_std": 0.004 + 0.002 * math.sin(t * 1.3)})


def trajectory(t, seconds, i):
    pts = []
    for k in range(20):
        px, py, _ = local_to_map(t, seconds, 1.5 * k, 0.0)
        pts.append({"x": px, "y": py, "v": 6.0 + 0.2 * k, "t": round(0.1 * k, 2)})
    return js({"points": pts, "length": len(pts), "comfort": 0.9})


def perception_stats(t, seconds, i):
    n = 11 if t < 20.0 else 10
    return js({"objects_total": n, "objects_moving": n - 4, "objects_static": 4, "range_m": 85.0 + 5.0 * math.sin(t),
               "closest_m": 7.0 + 2.0 * math.cos(t)})


def imu_json(t, seconds, i):
    return js({"ax": 0.4 * math.cos(t * 1.1), "ay": 2.5 * math.sin(t * 0.5), "az": 9.81,
               "gx": 0.01 * math.sin(t), "gy": 0.01 * math.cos(t), "gz": 0.3 * math.sin(t * 0.5)})


def health(t, seconds, i):
    return js({"cpu_pct": 35.0 + 15.0 * abs(math.sin(t * 0.4)), "mem_pct": 48.0 + t * 0.3, "gpu_temp_c": 62.0 + 8.0 * math.sin(t * 0.6),
               "disk_free_gb": 412.0 - t * 0.01, "mode": "AUTONOMOUS" if 5.0 <= t < 25.0 else "MANUAL", "uptime_s": 120.0 + t})


def brake(t, seconds, i):
    return js({"pedal": max(0.0, math.sin(t * 1.3)) * 0.5, "pressure_bar": 2.0 + 40.0 * max(0.0, math.sin(t * 1.3)),
               "enabled": True, "fault": 0 if t < 12.0 or t >= 12.5 else 1})


LOG_LEVELS = ["INFO", "WARN", "ERROR", "INFO", "DEBUG"]


def logs(t, seconds, i):
    level = LOG_LEVELS[i % len(LOG_LEVELS)]
    return js({"level": level, "msg": f"{level.lower()} tick {i:04d}", "code": 100 + i % len(LOG_LEVELS), "source": "planner" if i % 2 else "perception"})


def system_info(t, seconds, i):
    return js({"version": "0.2.0", "build": "synthetic", "mode": "drive", "features": ["video", "scene", "tf"],
               "flags": {"enable_planner": True, "enable_perception": True, "max_speed_kph": 30}, "counter": int(t)})


def config_flags(t, seconds, i):
    return js({"camera_fps": CAM_FPS, "lidar_hz": 10, "wheel_radius_m": 0.33, "vehicle_length_m": 4.6, "vehicle_width_m": 2.0})


# ======================================================== ROS 2 通道（CDR）：每个函数 (t, seconds, i) → dataclass
def _q(yaw):
    q = quat_from_yaw(yaw)
    return T["geometry_msgs/msg/Quaternion"](x=q["x"], y=q["y"], z=q["z"], w=q["w"])


def _v3(x, y, z):
    return T["geometry_msgs/msg/Vector3"](x=x, y=y, z=z)


def odom(t, seconds, i):
    x, y, yaw, speed = pose_at(t, seconds)
    return T["nav_msgs/msg/Odometry"](
        header=header("map", t), child_frame_id="base_link",
        pose=T["geometry_msgs/msg/PoseWithCovariance"](
            pose=T["geometry_msgs/msg/Pose"](position=T["geometry_msgs/msg/Point"](x=x, y=y, z=0.0), orientation=_q(yaw)),
            covariance=np.zeros(36, np.float64)),
        twist=T["geometry_msgs/msg/TwistWithCovariance"](twist=T["geometry_msgs/msg/Twist"](linear=_v3(speed, 0.0, 0.0), angular=_v3(0.0, 0.0, 0.3 * math.sin(t * 0.5))),
                                                          covariance=np.zeros(36, np.float64)))


def pose_stamped(t, seconds, i):
    x, y, yaw, _ = pose_at(t, seconds)
    return T["geometry_msgs/msg/PoseStamped"](header=header("map", t), pose=T["geometry_msgs/msg/Pose"](position=T["geometry_msgs/msg/Point"](x=x, y=y, z=0.0), orientation=_q(yaw)))


def path_msg(t, seconds, i):
    poses = [T["geometry_msgs/msg/PoseStamped"](header=header("map", t), pose=T["geometry_msgs/msg/Pose"](position=T["geometry_msgs/msg/Point"](x=px, y=py, z=0.0), orientation=_q(0.0)))
             for px, py, _ in (local_to_map(t, seconds, 1.5 * k, 0.0) for k in range(40))]
    return T["nav_msgs/msg/Path"](header=header("map", t), poses=poses)


CLOUD_COLUMNS = 180


def pointcloud(t, seconds, i):
    rings, count = 8, CLOUD_COLUMNS
    buf = bytearray(rings * count * 16)
    for r in range(rings):
        for k in range(count):
            ang = 2 * math.pi * k / count + t * 0.05
            dist = 6.0 + 14.0 * (0.5 + 0.5 * math.sin(3 * ang + r))
            struct.pack_into("<ffff", buf, (r * count + k) * 16, dist * math.cos(ang), dist * math.sin(ang), 0.4 * r, (k % 255) / 255.0)
    fields = [T["sensor_msgs/msg/PointField"](name=nm, offset=off, datatype=dt, count=1) for nm, off, dt in [("x", 0, 7), ("y", 4, 7), ("z", 8, 7), ("intensity", 12, 7)]]
    return T["sensor_msgs/msg/PointCloud2"](header=header("lidar", t), height=rings, width=count, fields=fields, is_bigendian=False,
                                            point_step=16, row_step=16 * count, data=np.frombuffer(bytes(buf), dtype=np.uint8), is_dense=True)


def laserscan(t, seconds, i):
    count = 360
    ranges = np.array([9.0 + 3.0 * math.sin(3 * (2 * math.pi * k / count) + t * 0.3) for k in range(count)], np.float32)
    return T["sensor_msgs/msg/LaserScan"](header=header("lidar", t), angle_min=-math.pi, angle_max=math.pi, angle_increment=2 * math.pi / count,
                                          time_increment=0.0, scan_time=0.0, range_min=0.2, range_max=40.0, ranges=ranges, intensities=np.zeros(count, np.float32))


def occupancy_grid(t, seconds, i):
    n = 80
    data = np.array([100 if (k % n in (0, n - 1) or k // n in (0, n - 1)) else 0 for k in range(n * n)], np.int8)
    return T["nav_msgs/msg/OccupancyGrid"](header=header("map", t), info=T["nav_msgs/msg/MapMetaData"](
        map_load_time=T["builtin_interfaces/msg/Time"](sec=0, nanosec=0), resolution=0.5, width=n, height=n,
        origin=T["geometry_msgs/msg/Pose"](position=T["geometry_msgs/msg/Point"](x=-20.0, y=-20.0, z=0.0), orientation=_q(0.0))), data=data)


def twist(t, seconds, i):
    _, _, _, speed = pose_at(t, seconds)
    return T["geometry_msgs/msg/Twist"](linear=_v3(speed, 0.0, 0.0), angular=_v3(0.0, 0.0, 0.3 * math.sin(t * 0.5)))


def imu_ros(t, seconds, i):
    return T["sensor_msgs/msg/Imu"](header=header("imu", t), orientation=_q(0.0), orientation_covariance=np.zeros(9, np.float64),
                                    angular_velocity=_v3(0.01 * math.sin(t), 0.01 * math.cos(t), 0.3 * math.sin(t * 0.5)),
                                    angular_velocity_covariance=np.zeros(9, np.float64),
                                    linear_acceleration=_v3(0.4 * math.cos(t * 1.1), 2.5 * math.sin(t * 0.5), 9.81),
                                    linear_acceleration_covariance=np.zeros(9, np.float64))


def joint_states(t, seconds, i):
    _, _, _, speed = pose_at(t, seconds)
    v = speed / 0.33
    return T["sensor_msgs/msg/JointState"](header=header("base_link", t), name=["fl", "fr", "rl", "rr"],
                                           position=np.array([v * t] * 4, np.float64), velocity=np.array([v] * 4, np.float64), effort=np.array([12.0, 12.0, 9.0, 9.0], np.float64))


def markers(t, seconds, i):
    def one(mid, mtype, x, y, z, scale, color):
        empty = T["sensor_msgs/msg/CompressedImage"](header=header("", t), format="", data=np.zeros(0, np.uint8))
        return T["visualization_msgs/msg/Marker"](
            header=header("base_link", t), ns="synth", id=mid, type=mtype, action=0,
            pose=T["geometry_msgs/msg/Pose"](position=T["geometry_msgs/msg/Point"](x=x, y=y, z=z), orientation=_q(0.0)),
            scale=T["geometry_msgs/msg/Vector3"](x=scale, y=scale, z=scale), color=T["std_msgs/msg/ColorRGBA"](r=color[0], g=color[1], b=color[2], a=1.0),
            lifetime=T["builtin_interfaces/msg/Duration"](sec=0, nanosec=0), frame_locked=False,
            points=[T["geometry_msgs/msg/Point"](x=float(k), y=math.sin(k * 0.6 + t), z=0.5) for k in range(12)], colors=[],
            texture_resource="", texture=empty, uv_coordinates=[], text="" if mtype != 9 else "synthetic", mesh_resource="",
            mesh_file=T["visualization_msgs/msg/MeshFile"](filename="", data=np.zeros(0, np.uint8)), mesh_use_embedded_materials=False)

    return T["visualization_msgs/msg/MarkerArray"](markers=[
        one(0, 1, 5.0, 0.0, 0.5, 1.0, (0.2, 0.6, 1.0)), one(1, 2, -4.0, 2.0, 0.5, 0.8, (1.0, 0.5, 0.1)),
        one(2, 4, 0.0, -4.0, 0.5, 0.1, (0.9, 0.9, 0.2)), one(3, 9, 3.0, 3.0, 2.2, 0.4, (1.0, 1.0, 1.0))])


def diagnostics(t, seconds, i):
    status = []
    for k, name in enumerate(["battery", "lidar", "camera_front", "planner"]):
        # camera_front 第 8–14 秒告警；lidar 第 18–21 秒报错
        if name == "camera_front" and 8.0 <= t < 14.0:
            level, msg = 1, "frame drops"
        elif name == "lidar" and 18.0 <= t < 21.0:
            level, msg = 2, "no returns"
        else:
            level, msg = 0, "ok"
        status.append(T["diagnostic_msgs/msg/DiagnosticStatus"](level=level, name=name, message=msg, hardware_id=f"synth-{k}",
                                                               values=[T["diagnostic_msgs/msg/KeyValue"](key="uptime_s", value=str(int(t)))]))
    return T["diagnostic_msgs/msg/DiagnosticArray"](header=header("", t), status=status)


def rosout(t, seconds, i):
    level, name = [(20, "planner"), (30, "perception"), (40, "lidar_driver"), (20, "system")][i % 4]  # INFO / WARN / ERROR
    base = T0 // 1_000_000_000
    return T["rcl_interfaces/msg/Log"](stamp=T["builtin_interfaces/msg/Time"](sec=base + int(t), nanosec=round((t - int(t)) * 1e9)),
                                      level=level, name=name, msg=f"{name} message {i:04d}", file="synth.cpp", line=100 + i, function="tick")


def navsat(t, seconds, i):
    x, y, _, _ = pose_at(t, seconds)
    return T["sensor_msgs/msg/NavSatFix"](header=header("gps", t), status=T["sensor_msgs/msg/NavSatStatus"](status=0, service=1),
                                           latitude=31.2304 + y * 9.0e-6, longitude=121.4737 + x * 1.05e-5, altitude=12.0,
                                           position_covariance=np.zeros(9, np.float64), position_covariance_type=0)


def image_color(t, seconds, i):
    """随时间横向滚动的四色竖带（红、绿、蓝、白）。"""
    row = bytearray()
    for x in range(IMG_W):
        row += bytes([(255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 255)][((x + int(t * 40)) // 80) % 4])
    return T["sensor_msgs/msg/Image"](header=header("camera_front", t), height=IMG_H, width=IMG_W, encoding="rgb8",
                                      is_bigendian=0, step=IMG_W * 3, data=np.frombuffer(bytes(row) * IMG_H, dtype=np.uint8))


def compressed_image(t, seconds, i):
    w, h = 160, 90
    pair = [(30, 144, 255), (255, 211, 0)]
    rows = [[pair[((x + int(t * 30)) // 40) % 2] for x in range(w)] for _ in range(h)]
    return T["sensor_msgs/msg/CompressedImage"](header=header("camera_rear", t), format="png", data=np.frombuffer(png(w, h, rows), dtype=np.uint8))


JSON_CHANNELS = [
    ("/planning/scene/objects", "foxglove.SceneUpdate", 10.0, scene_objects),
    ("/planning/scene/primitives", "foxglove.SceneUpdate", 2.0, scene_primitives),
    ("/map/lane_lines", "foxglove.SceneUpdate", 1.0, lane_lines),
    ("/planning/scene/trajectory", "foxglove.SceneUpdate", 10.0, scene_trajectory),
    ("/tf", "foxglove.FrameTransform", 10.0, tf_message),
    ("/tf_static", "foxglove.FrameTransform", 0.1, tf_static),
    ("/vehicle/state", "", 20.0, state),
    ("/vehicle/wheels", "", 10.0, wheels),
    ("/vehicle/power", "", 5.0, power),
    ("/localization/pose", "", 10.0, localization),
    ("/localization/uncertainty", "", 10.0, uncertainty),
    ("/planning/trajectory", "", 10.0, trajectory),
    ("/perception/stats", "", 2.0, perception_stats),
    ("/sensors/imu", "", 50.0, imu_json),
    ("/system/health", "", 1.0, health),
    ("/can/brake", "", 20.0, brake),
    ("/system/logs", "", 5.0, logs),
    ("/system/info", "", 1.0, system_info),
    ("/config/flags", "", 1.0, config_flags),
]

ROS_CHANNELS = [
    ("/vehicle/odom", "nav_msgs/msg/Odometry", 20.0, odom),
    ("/vehicle/pose", "geometry_msgs/msg/PoseStamped", 10.0, pose_stamped),
    ("/plan/path", "nav_msgs/msg/Path", 5.0, path_msg),
    ("/sensors/lidar/points", "sensor_msgs/msg/PointCloud2", 5.0, pointcloud),
    ("/sensors/lidar/scan", "sensor_msgs/msg/LaserScan", 10.0, laserscan),
    ("/map/grid", "nav_msgs/msg/OccupancyGrid", 1.0, occupancy_grid),
    ("/vehicle/cmd_vel", "geometry_msgs/msg/Twist", 10.0, twist),
    ("/sensors/imu/data", "sensor_msgs/msg/Imu", 50.0, imu_ros),
    ("/vehicle/joint_states", "sensor_msgs/msg/JointState", 10.0, joint_states),
    ("/visualization/markers", "visualization_msgs/msg/MarkerArray", 5.0, markers),
    ("/diagnostics", "diagnostic_msgs/msg/DiagnosticArray", 1.0, diagnostics),
    ("/rosout", "rcl_interfaces/msg/Log", 2.0, rosout),
    ("/vehicle/gps/fix", "sensor_msgs/msg/NavSatFix", 1.0, navsat),
    ("/sensors/cameras/front/image_color", "sensor_msgs/msg/Image", 5.0, image_color),
    ("/sensors/cameras/rear/image_color/compressed", "sensor_msgs/msg/CompressedImage", 2.0, compressed_image),
]


# ======================================================== 写 MCAP
def camera_frames(name, seconds, noise=0, distinct=False):
    """逐帧读 ffmpeg 的 rawvideo 输出：(时间, 字节)。"""
    frame_bytes = CAM_W * CAM_H * 3 // 2
    source = CAM_SOURCES[CAM_NAMES.index(name) % len(CAM_SOURCES)]
    size = f"size={CAM_W}x{CAM_H}:rate={CAM_FPS}"
    graph = MOTION_GRAPHS[name].format(size=size) if distinct else f"{source}={size}"
    if noise > 0:
        # 加时间噪声：测试图太光滑，转出来每秒才几十 KB；长录制尺子的底包要和真实行车录像一个量级的码率。
        # 种子写死，同样的参数还是逐字节相同的输出
        graph += f",noise=alls={noise}:allf=t:all_seed=7"
    proc = subprocess.Popen(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", graph,
                             "-t", str(seconds), "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], stdout=subprocess.PIPE)
    i = 0
    while True:
        buf = proc.stdout.read(frame_bytes)
        if len(buf) < frame_bytes:
            break
        at = ns(i / CAM_FPS)
        yield at, rawimage(buf, f"camera_{name}", at if distinct else T0)
        i += 1
    proc.stdout.close()
    if proc.wait() != 0:
        raise SystemExit(f"ffmpeg（{name}）异常退出")


def main():
    global CAM_W, CAM_H, CLOUD_COLUMNS
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("out")
    ap.add_argument("--seconds", type=float, default=30.0)
    ap.add_argument("--cameras", type=int, default=4, choices=range(len(CAM_NAMES) + 1))
    ap.add_argument("--distinct-cameras", action="store_true", help="为各路相机分别生成不同的动态测试画面")
    ap.add_argument("--camera-noise", type=int, default=0, help="给测试图加时间噪声的强度（0-100）；长录制尺子的底包用 60")
    ap.add_argument("--size", default="640x360", choices=["640x360", "832x640", "1920x1080", "3840x2160"])
    ap.add_argument("--cloud-columns", type=int, default=180, help="每帧点云列数（8 线，范围 1–32768）")
    args = ap.parse_args()
    if not 1 <= args.cloud_columns <= 32768:
        ap.error("--cloud-columns must be in [1, 32768]")
    CLOUD_COLUMNS = args.cloud_columns
    CAM_W, CAM_H = map(int, args.size.split("x"))
    seconds = args.seconds

    with open(args.out, "wb") as f:
        w = Writer(f, compression=CompressionType.ZSTD)
        w.start(profile="ros2", library="xvdata synth")
        gens = []

        raw_schema = w.register_schema("foxglove.RawImage", "protobuf",
                                       b"message RawImage { Time timestamp = 1; string frame_id = 2; uint32 width = 3; uint32 height = 4; string encoding = 5; uint32 step = 6; bytes data = 7; }")
        for name in CAM_NAMES[: args.cameras]:
            cid = w.register_channel(f"/sensors/cameras/{name}/raw_image", "protobuf", raw_schema)
            gens.append(tagged(cid, camera_frames(name, seconds, args.camera_noise, args.distinct_cameras)))

        log_schema = w.register_schema("foxglove.Log", "protobuf",
                                       b"message Log { Time timestamp = 1; Level level = 2; string message = 3; string name = 4; string file = 5; uint32 line = 6; }")
        cid = w.register_channel("/system/events", "protobuf", log_schema)
        gens.append(tagged(cid, timed(1.0, seconds, lambda t, i: foxglove_log(t, seconds, i))))

        plain_json = w.register_schema("json", "json", b"")
        for topic, schema, hz, fn in JSON_CHANNELS:
            sid = plain_json if not schema else w.register_schema(schema, "json", b"")
            cid = w.register_channel(topic, "json", sid)
            gens.append(tagged(cid, timed(hz, seconds, lambda t, i, fn=fn: fn(t, seconds, i))))

        for topic, typename, hz, fn in ROS_CHANNELS:
            # generate_msgdef 返回 (定义正文, 哈希)：MCAP 的 schema data 要的是正文
            sid = w.register_schema(typename, "ros2msg", TS.generate_msgdef(typename)[0].encode())
            cid = w.register_channel(topic, "cdr", sid)
            gens.append(tagged(cid, timed(hz, seconds, lambda t, i, fn=fn, tn=typename: TS.serialize_cdr(fn(t, seconds, i), tn))))

        count = 0
        for t, cid, data in heapq.merge(*gens, key=lambda e: e[0]):
            w.add_message(cid, log_time=t, data=data, publish_time=t)
            count += 1
        w.finish()
    print(f"{args.out}：{len(JSON_CHANNELS) + len(ROS_CHANNELS) + args.cameras + 1} 个通道，{count} 条消息，{os.path.getsize(args.out) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
