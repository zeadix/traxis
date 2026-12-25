#!/usr/bin/env python3
"""发布 LaserScan / Path / OccupancyGrid / TF 测试数据。"""
import math

import rclpy
from geometry_msgs.msg import PoseStamped, TransformStamped
from nav_msgs.msg import OccupancyGrid, Path
from rclpy.node import Node
from sensor_msgs.msg import LaserScan
from tf2_msgs.msg import TFMessage


def main():
    rclpy.init()
    node = Node("xv_pub_misc")
    p_scan = node.create_publisher(LaserScan, "/scan", 10)
    p_path = node.create_publisher(Path, "/path", 10)
    p_map = node.create_publisher(OccupancyGrid, "/map", 10)
    p_tf = node.create_publisher(TFMessage, "/tf", 10)

    now = node.get_clock().now().to_msg()

    # LaserScan：360 度，含无效值（inf / 超范围）
    scan = LaserScan()
    scan.header.stamp = now
    scan.header.frame_id = "laser"
    scan.angle_min = -math.pi
    scan.angle_max = math.pi
    scan.angle_increment = math.pi / 180
    scan.range_min = 0.1
    scan.range_max = 30.0
    scan.ranges = [
        float("inf") if i % 37 == 0 else (0.05 if i % 53 == 0 else 5.0 + (i % 20) * 0.5)
        for i in range(360)
    ]
    p_scan.publish(scan)

    # Path：3 点折线
    path = Path()
    path.header.stamp = now
    path.header.frame_id = "map"
    for i in range(3):
        ps = PoseStamped()
        ps.header = path.header
        ps.pose.position.x = float(i)
        ps.pose.position.y = float(i * 2)
        path.poses.append(ps)
    p_path.publish(path)

    # OccupancyGrid：16x16，含 -1（未知）
    grid = OccupancyGrid()
    grid.header.stamp = now
    grid.header.frame_id = "map"
    grid.info.width = 16
    grid.info.height = 16
    grid.info.resolution = 0.5
    grid.data = [(-1 if (i // 16 + i % 16) % 3 == 0 else (i * 7) % 100) for i in range(256)]
    p_map.publish(grid)

    # TF：map → base_link
    tf = TFMessage()
    t = TransformStamped()
    t.header.stamp = now
    t.header.frame_id = "map"
    t.child_frame_id = "base_link"
    t.transform.translation.x = 1.0
    t.transform.rotation.w = 1.0
    tf.transforms.append(t)
    p_tf.publish(tf)

    for _ in range(3):
        rclpy.spin_once(node, timeout_sec=0.1)
    print("published scan/path/map/tf")
    rclpy.shutdown()


if __name__ == "__main__":
    main()
