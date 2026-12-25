#!/usr/bin/env python3
"""发布 PointCloud2 测试数据（x,y,z float32 + intensity float32 + rgb uint32）。

在 ROS2 容器内运行：
  python3 pub_pointcloud.py --count 100000 [--topic /lidar/points]
"""
import argparse
import math
import struct

import rclpy
from rclpy.node import Node
from sensor_msgs.msg import PointCloud2, PointField
from std_msgs.msg import Header


def build_cloud(n: int) -> PointCloud2:
    msg = PointCloud2()
    msg.header = Header()
    msg.header.frame_id = "lidar"
    msg.height = 1
    msg.width = n
    msg.fields = [
        PointField(name="x", offset=0, datatype=PointField.FLOAT32, count=1),
        PointField(name="y", offset=4, datatype=PointField.FLOAT32, count=1),
        PointField(name="z", offset=8, datatype=PointField.FLOAT32, count=1),
        PointField(name="intensity", offset=12, datatype=PointField.FLOAT32, count=1),
        PointField(name="rgb", offset=16, datatype=PointField.UINT32, count=1),
    ]
    msg.is_bigendian = False
    msg.point_step = 20
    msg.row_step = 20 * n
    msg.is_dense = True

    buf = bytearray(n * 20)
    for i in range(n):
        # 螺旋分布（便于视觉验证）
        r = 5.0 + (i % 100) * 0.5
        th = i * 0.01
        z = math.sin(i * 0.001) * 2.0
        x, y = r * math.cos(th), r * math.sin(th)
        inten = (i % 255) / 255.0
        # packed rgb（b,g,r,a 字节序）
        rgb = (0xFF << 24) | ((i % 255) << 16) | (((i * 3) % 255) << 8) | ((i * 7) % 255)
        struct.pack_into("<ffffI", buf, i * 20, x, y, z, inten, rgb & 0xFFFFFFFF)
    msg.data = bytes(buf)
    return msg


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=100_000)
    ap.add_argument("--topic", default="/lidar/points")
    ap.add_argument("--frames", type=int, default=5, help="发布帧数")
    args = ap.parse_args()

    rclpy.init()
    node = Node("xv_pub_pointcloud")
    pub = node.create_publisher(PointCloud2, args.topic, 10)
    cloud = build_cloud(args.count)
    for _ in range(args.frames):
        cloud.header.stamp = node.get_clock().now().to_msg()
        pub.publish(cloud)
        rclpy.spin_once(node, timeout_sec=0.1)
    print(f"published {args.frames} × {args.count} points → {args.topic}")
    rclpy.shutdown()


if __name__ == "__main__":
    main()
