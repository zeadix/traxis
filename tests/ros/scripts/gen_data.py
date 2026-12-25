#!/usr/bin/env python3
"""用 rosbags 生成 ROS 测试数据（纯 Python，无需 ROS 运行时）。

产物：
  fixtures/simple.bag           ROS1，3 话题 × 100 条
  fixtures/simple_lz4.bag       ROS1，lz4 压缩
  fixtures/simple_bz2.bag       ROS1，bz2 压缩
  fixtures/simple.db3           ROS2，同 3 话题
  fixtures/pointcloud.db3       ROS2，PointCloud2（默认 10 万点）
  fixtures/markers.db3          ROS2，MarkerArray 全 11 类型
  fixtures/misc.db3             ROS2，LaserScan/Path/OccupancyGrid/TF（/tf 与 /tf_static）
  fixtures/images.db3           ROS2，sensor_msgs/Image（rgb8/bgr8/mono8/16UC1）与 CompressedImage（PNG）
  fixtures/large_pointcloud.db3 ROS2，1000 万点（--skip-large 跳过）

用法：python3 tests/ros/scripts/gen_data.py [--skip-large]
"""
import argparse
import math
import os
import struct
import sys

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "fixtures")
OUT = os.path.abspath(OUT)
os.makedirs(OUT, exist_ok=True)

import numpy as np

try:
    from rosbags.rosbag1 import Writer as W1
    from rosbags.rosbag2 import Writer as W2
    from rosbags.typesys import Stores, get_typestore
except ImportError:
    print("需要 rosbags：python3 -m pip install rosbags", file=sys.stderr)
    sys.exit(1)

TS1 = get_typestore(Stores.ROS1_NOETIC)
TS2 = get_typestore(Stores.ROS2_HUMBLE)

BASE_NS = 1_700_000_000_000_000_000  # 固定起始时间（确定性）


def flatten_db3(dirpath):
    """rosbags 写的是 bag 目录（metadata.yaml + *.db3）；拍平为单文件 .db3。"""
    import glob
    import shutil
    files = sorted(glob.glob(os.path.join(dirpath, "*.db3")))
    if not files:
        return
    out = dirpath.rstrip("/") + ".db3.tmp"
    shutil.copyfile(files[0], out)
    shutil.rmtree(dirpath)
    os.replace(out, dirpath)


def rm(path):
    if os.path.isdir(path):
        import shutil
        shutil.rmtree(path)
    elif os.path.exists(path):
        os.remove(path)


# ---------------- ROS1 简单三话题 ----------------
def gen_simple_bag(path, compression=None, n=100):
    rm(path)
    w = W1(path)
    if compression:
        w.set_compression(W1.CompressionFormat[compression])
    w.open()
    try:
        cs = {}
        for topic, typ in [("/test/int", "std_msgs/msg/Int32"),
                           ("/test/str", "std_msgs/msg/String"),
                           ("/test/pose", "geometry_msgs/msg/PoseStamped")]:
            cs[topic] = w.add_connection(topic, typ, typestore=TS1)
        for i in range(n):
            t = BASE_NS + i * 10_000_000
            w.write(cs["/test/int"], t, TS1.serialize_ros1(TS1.types["std_msgs/msg/Int32"](data=i), "std_msgs/msg/Int32"))
            w.write(cs["/test/str"], t,
                    TS1.serialize_ros1(TS1.types["std_msgs/msg/String"](data=f"msg-{i}"), "std_msgs/msg/String"))
            ps = TS1.types["geometry_msgs/msg/PoseStamped"](
                header=TS1.types["std_msgs/msg/Header"](
                    seq=i,
                    stamp=TS1.types["builtin_interfaces/msg/Time"](sec=i // 100, nanosec=(i % 100) * 10_000_000),
                    frame_id="map"),
                pose=TS1.types["geometry_msgs/msg/Pose"](
                    position=TS1.types["geometry_msgs/msg/Point"](x=float(i), y=float(i * 2), z=0.0),
                    orientation=TS1.types["geometry_msgs/msg/Quaternion"](x=0.0, y=0.0, z=0.0, w=1.0)))
            w.write(cs["/test/pose"], t, TS1.serialize_ros1(ps, "geometry_msgs/msg/PoseStamped"))
    finally:
        w.close()
    print(f"  ✓ {os.path.basename(path)}（{n}×3 条）")


# ---------------- ROS2 简单三话题 ----------------
def gen_simple_db3(path, n=100):
    rm(path)
    with W2(path, version=9) as w:
        cs = {}
        for topic, typ in [("/test/int", "std_msgs/msg/Int32"),
                           ("/test/str", "std_msgs/msg/String")]:
            cs[topic] = w.add_connection(topic, typ, typestore=TS2)
        for i in range(n):
            t = BASE_NS + i * 10_000_000
            w.write(cs["/test/int"], t, TS2.serialize_cdr(TS2.types["std_msgs/msg/Int32"](data=i), "std_msgs/msg/Int32"))
            w.write(cs["/test/str"], t, TS2.serialize_cdr(TS2.types["std_msgs/msg/String"](data=f"msg-{i}"), "std_msgs/msg/String"))
    flatten_db3(path)
    print(f"  ✓ {os.path.basename(path)}（{n}×2 条）")


# ---------------- PointCloud2 ----------------
def gen_pointcloud_db3(path, n=100_000, topic="/lidar/points", chunk=1000):
    rm(path)
    with W2(path, version=9) as w:
        c = w.add_connection(topic, "sensor_msgs/msg/PointCloud2", typestore=TS2)
        frames = max(1, (n + chunk - 1) // chunk)
        per = max(1, n // frames)
        for f in range(frames):
            m = per
            buf = bytearray(m * 20)
            for i in range(m):
                idx = f * per + i
                r = 5.0 + (idx % 100) * 0.5
                th = idx * 0.01
                z = math.sin(idx * 0.001) * 2.0
                inten = (idx % 255) / 255.0
                rgb = (0xFF << 24) | ((idx % 255) << 16) | (((idx * 3) % 255) << 8) | ((idx * 7) % 255)
                struct.pack_into("<ffffI", buf, i * 20, r * math.cos(th), r * math.sin(th), z, inten, rgb & 0xFFFFFFFF)
            msg = TS2.types["sensor_msgs/msg/PointCloud2"](
                header=TS2.types["std_msgs/msg/Header"](
                    stamp=TS2.types["builtin_interfaces/msg/Time"](sec=f, nanosec=0),
                    frame_id="lidar"),
                height=1, width=m,
                fields=[TS2.types["sensor_msgs/msg/PointField"](name=nm, offset=off, datatype=dt, count=1)
                        for nm, off, dt in [("x", 0, 7), ("y", 4, 7), ("z", 8, 7),
                                            ("intensity", 12, 7), ("rgb", 16, 6)]],
                is_bigendian=False, point_step=20, row_step=20 * m,
                data=np.frombuffer(bytes(buf), dtype=np.uint8), is_dense=True)
            w.write(c, BASE_NS + f * 100_000_000, TS2.serialize_cdr(msg, "sensor_msgs/msg/PointCloud2"))
    flatten_db3(path)
    print(f"  ✓ {os.path.basename(path)}（{frames} 帧 × {per} 点）")


# ---------------- MarkerArray（11 类型）----------------
def gen_markers_db3(path):
    rm(path)
    with W2(path, version=9) as w:
        c = w.add_connection("/markers", "visualization_msgs/msg/MarkerArray", typestore=TS2)
        T = TS2.types
        markers = []
        for i in range(11):
            markers.append(T["visualization_msgs/msg/Marker"](
                header=T["std_msgs/msg/Header"](stamp=T["builtin_interfaces/msg/Time"](sec=0, nanosec=0), frame_id="map"),
                ns="test", id=i, type=i, action=0,
                pose=T["geometry_msgs/msg/Pose"](
                    position=T["geometry_msgs/msg/Point"](x=float(i * 2), y=0.0, z=1.0),
                    orientation=T["geometry_msgs/msg/Quaternion"](x=0.0, y=0.0, z=0.0, w=1.0)),
                scale=T["geometry_msgs/msg/Vector3"](x=1.0, y=1.0, z=1.0),
                color=T["std_msgs/msg/ColorRGBA"](r=1.0, g=0.5, b=0.2, a=1.0),
                lifetime=T["builtin_interfaces/msg/Duration"](sec=0, nanosec=0),
                frame_locked=False,
                points=[T["geometry_msgs/msg/Point"](x=float(j), y=float(i), z=0.0) for j in range(4)],
                colors=[],
                texture_resource="",
                texture=T["sensor_msgs/msg/CompressedImage"](
                    header=T["std_msgs/msg/Header"](
                        stamp=T["builtin_interfaces/msg/Time"](sec=0, nanosec=0), frame_id=""),
                    format="", data=np.zeros(0, np.uint8)),
                uv_coordinates=[T["visualization_msgs/msg/UVCoordinate"](u=0.0, v=0.0)],
                text=f"m{i}" if i == 9 else "",
                mesh_resource="",
                mesh_file=T["visualization_msgs/msg/MeshFile"](
                    filename="", data=np.zeros(0, np.uint8)),
                mesh_use_embedded_materials=False))
        w.write(c, BASE_NS,
                TS2.serialize_cdr(T["visualization_msgs/msg/MarkerArray"](markers=markers), "visualization_msgs/msg/MarkerArray"))
    flatten_db3(path)
    print(f"  ✓ {os.path.basename(path)}（11 种 Marker）")


# ---------------- images：sensor_msgs/Image / CompressedImage ----------------
# 像素内容是设计好的色块与渐变，Web 端 e2e 按坐标逐像素核对：
#   /cam/rgb   rgb8   64×48：按 x 分四条竖带——红、绿、蓝、白（每 16 列一条）
#   /cam/bgr   bgr8   与 /cam/rgb 完全相同的字节，只是标成 bgr8：于是第一带是蓝、第三带是红。
#                    两幅图对照才能分辨通道顺序有没有弄反
#   /cam/mono  mono8  64×48：灰度 = x × 4（0…252），每行相同
#   /cam/depth 16UC1  64×48：值 = 1000 + x × 20（小端）。按本帧最小值、最大值拉伸后灰度 = x / 63 × 255
#   /cam/compressed   CompressedImage：16×16 的 PNG，左半红、右半蓝
IMG_W, IMG_H = 64, 48


def _png(width, height, rows):
    """最简 PNG 编码（8 位真彩色、不做行过滤）。"""
    import struct
    import zlib
    # 每行前面一个过滤字节 0；row 是 (R, G, B) 的列表
    raw = b"".join(b"\x00" + bytes(v for px in row for v in px) for row in rows)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9))
            + chunk(b"IEND", b""))


def gen_images_db3(path):
    rm(path)
    with W2(path, version=9) as w:
        T = TS2.types
        hdr = T["std_msgs/msg/Header"](
            stamp=T["builtin_interfaces/msg/Time"](sec=0, nanosec=0), frame_id="cam")

        def image(topic, width, height, encoding, data, step):
            c = w.add_connection(topic, "sensor_msgs/msg/Image", typestore=TS2)
            w.write(c, BASE_NS, TS2.serialize_cdr(T["sensor_msgs/msg/Image"](
                header=hdr, height=height, width=width, encoding=encoding,
                is_bigendian=0, step=step, data=np.frombuffer(bytes(data), dtype=np.uint8)),
                "sensor_msgs/msg/Image"))

        def band_rgb(x):
            """第 x 列所在的竖带（RGB）。"""
            return [(255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 255)][min(3, x // 16)]

        rgb_bytes = [v for _y in range(IMG_H) for _x in range(IMG_W) for v in band_rgb(_x)]
        image("/cam/rgb", IMG_W, IMG_H, "rgb8", rgb_bytes, IMG_W * 3)
        image("/cam/bgr", IMG_W, IMG_H, "bgr8", rgb_bytes, IMG_W * 3)
        image("/cam/mono", IMG_W, IMG_H, "mono8",
              [x * 4 for _y in range(IMG_H) for x in range(IMG_W)], IMG_W)
        image("/cam/depth", IMG_W, IMG_H, "16UC1",
              [b for _y in range(IMG_H) for x in range(IMG_W) for b in struct.pack("<H", 1000 + x * 20)],
              IMG_W * 2)

        c = w.add_connection("/cam/compressed", "sensor_msgs/msg/CompressedImage", typestore=TS2)
        png = _png(16, 16, [[(255, 0, 0) if x < 8 else (0, 0, 255) for x in range(16)] for _y in range(16)])
        w.write(c, BASE_NS, TS2.serialize_cdr(T["sensor_msgs/msg/CompressedImage"](
            header=hdr, format="png", data=np.frombuffer(png, dtype=np.uint8)),
            "sensor_msgs/msg/CompressedImage"))
    flatten_db3(path)
    print(f"  ✓ {os.path.basename(path)}（Image ×4：rgb8/bgr8/mono8/16UC1；CompressedImage ×1）")


# ---------------- misc：LaserScan/Path/OccupancyGrid/TF ----------------
# /scan 的坐标系是 laser，/path、/map 的是 map；TF 树 map → base_link（/tf）→ laser（/tf_static）。
def gen_misc_db3(path):
    rm(path)
    with W2(path, version=9) as w:
        T = TS2.types
        c_scan = w.add_connection("/scan", "sensor_msgs/msg/LaserScan", typestore=TS2)
        c_path = w.add_connection("/path", "nav_msgs/msg/Path", typestore=TS2)
        c_map = w.add_connection("/map", "nav_msgs/msg/OccupancyGrid", typestore=TS2)
        c_tf = w.add_connection("/tf", "tf2_msgs/msg/TFMessage", typestore=TS2)
        c_tf_static = w.add_connection("/tf_static", "tf2_msgs/msg/TFMessage", typestore=TS2)

        hdr = T["std_msgs/msg/Header"](
            stamp=T["builtin_interfaces/msg/Time"](sec=0, nanosec=0), frame_id="laser")
        scan = T["sensor_msgs/msg/LaserScan"](
            header=hdr, angle_min=-math.pi, angle_max=math.pi,
            angle_increment=math.pi / 180, time_increment=0.0, scan_time=0.0,
            range_min=0.1, range_max=30.0,
            # 含 inf（无效）与超范围值
            ranges=np.array([math.inf if i % 37 == 0 else (0.05 if i % 53 == 0 else 5.0 + (i % 20) * 0.5)
                             for i in range(360)], dtype=np.float32),
            intensities=np.array([i / 360.0 for i in range(360)], dtype=np.float32))
        w.write(c_scan, BASE_NS, TS2.serialize_cdr(scan, "sensor_msgs/msg/LaserScan"))

        poses = []
        for i in range(3):
            poses.append(T["geometry_msgs/msg/PoseStamped"](
                header=T["std_msgs/msg/Header"](
                    stamp=T["builtin_interfaces/msg/Time"](sec=0, nanosec=0), frame_id="map"),
                pose=T["geometry_msgs/msg/Pose"](
                    position=T["geometry_msgs/msg/Point"](x=float(i), y=float(i * 2), z=0.0),
                    orientation=T["geometry_msgs/msg/Quaternion"](x=0.0, y=0.0, z=0.0, w=1.0))))
        w.write(c_path, BASE_NS + 1, TS2.serialize_cdr(T["nav_msgs/msg/Path"](
            header=T["std_msgs/msg/Header"](
                stamp=T["builtin_interfaces/msg/Time"](sec=0, nanosec=0), frame_id="map"),
            poses=poses), "nav_msgs/msg/Path"))

        w16 = 16
        data = [(-1 if (i // w16 + i % w16) % 3 == 0 else (i * 7) % 100) for i in range(w16 * w16)]
        w.write(c_map, BASE_NS + 2, TS2.serialize_cdr(T["nav_msgs/msg/OccupancyGrid"](
            header=T["std_msgs/msg/Header"](
                stamp=T["builtin_interfaces/msg/Time"](sec=0, nanosec=0), frame_id="map"),
            info=T["nav_msgs/msg/MapMetaData"](
                map_load_time=T["builtin_interfaces/msg/Time"](sec=0, nanosec=0),
                resolution=0.5, width=w16, height=w16,
                origin=T["geometry_msgs/msg/Pose"](
                    position=T["geometry_msgs/msg/Point"](x=0.0, y=0.0, z=0.0),
                    orientation=T["geometry_msgs/msg/Quaternion"](x=0.0, y=0.0, z=0.0, w=1.0))),
            data=np.array(data, dtype=np.int8)), "nav_msgs/msg/OccupancyGrid"))

        tf = T["tf2_msgs/msg/TFMessage"](transforms=[
            T["geometry_msgs/msg/TransformStamped"](
                header=T["std_msgs/msg/Header"](
                    stamp=T["builtin_interfaces/msg/Time"](sec=0, nanosec=0), frame_id="map"),
                child_frame_id="base_link",
                transform=T["geometry_msgs/msg/Transform"](
                    translation=T["geometry_msgs/msg/Vector3"](x=1.0, y=2.0, z=0.0),
                    rotation=T["geometry_msgs/msg/Quaternion"](x=0.0, y=0.0, z=0.0, w=1.0)))])
        w.write(c_tf, BASE_NS + 3, TS2.serialize_cdr(tf, "tf2_msgs/msg/TFMessage"))

        # /tf_static：静态变换只发一条（ROS2 里是 transient local，录制器只在开头条一次）
        tf_static = T["tf2_msgs/msg/TFMessage"](transforms=[
            T["geometry_msgs/msg/TransformStamped"](
                header=T["std_msgs/msg/Header"](
                    stamp=T["builtin_interfaces/msg/Time"](sec=0, nanosec=0), frame_id="base_link"),
                child_frame_id="laser",
                transform=T["geometry_msgs/msg/Transform"](
                    translation=T["geometry_msgs/msg/Vector3"](x=0.5, y=0.0, z=0.1),
                    rotation=T["geometry_msgs/msg/Quaternion"](x=0.0, y=0.0, z=0.0, w=1.0)))])
        w.write(c_tf_static, BASE_NS + 4, TS2.serialize_cdr(tf_static, "tf2_msgs/msg/TFMessage"))
    flatten_db3(path)
    print(f"  ✓ {os.path.basename(path)}（scan/path/map/tf/tf_static）")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--skip-large", action="store_true", help="跳过 1000 万点数据集")
    args = ap.parse_args()
    print(f"生成测试数据 → {OUT}")

    gen_simple_bag(os.path.join(OUT, "simple.bag"))
    try:
        gen_simple_bag(os.path.join(OUT, "simple_lz4.bag"), compression="LZ4")
    except Exception as e:  # 压缩后端缺失时降级
        print(f"  ⚠ lz4 跳过：{e}")
    try:
        gen_simple_bag(os.path.join(OUT, "simple_bz2.bag"), compression="BZ2")
    except Exception as e:
        print(f"  ⚠ bz2 跳过：{e}")
    gen_simple_db3(os.path.join(OUT, "simple.db3"))
    gen_pointcloud_db3(os.path.join(OUT, "pointcloud.db3"), n=100_000)
    gen_markers_db3(os.path.join(OUT, "markers.db3"))
    gen_misc_db3(os.path.join(OUT, "misc.db3"))
    gen_images_db3(os.path.join(OUT, "images.db3"))
    if not args.skip_large:
        gen_pointcloud_db3(os.path.join(OUT, "large_pointcloud.db3"),
                           n=2_000_000, topic="/lidar/large")
    print("\n完成：")
    for f in sorted(os.listdir(OUT)):
        if f.endswith((".bag", ".db3")):
            p = os.path.join(OUT, f)
            sz = os.path.getsize(p) if os.path.isfile(p) else sum(
                os.path.getsize(os.path.join(dp, fn)) for dp, _, fns in os.walk(p) for fn in fns)
            print(f"  {f:32s} {sz/1024/1024:8.1f} MB")


if __name__ == "__main__":
    main()
