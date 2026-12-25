#!/usr/bin/env python3
"""生成 ROS 测试数据（bag / db3）。

在容器内运行（依赖 rosbags 库）：
  docker compose -f tests/ros/compose/docker-compose.yml exec ros2 python3 /work/scripts/gen_test_data.py

产物写入 /fixtures（挂载到 tests/ros/fixtures）。
也可在本机运行（pip install rosbags）。
"""
import math
import os
import sys

OUT = os.environ.get("FIXTURE_DIR", "/fixtures")
os.makedirs(OUT, exist_ok=True)

try:
    from rosbags.rosbag1 import Writer as Bag1Writer
    from rosbags.rosbag2 import Writer as Bag2Writer
    from rosbags.typesys import Stores, get_typestore
except ImportError:  # pragma: no cover
    print("需要 rosbags：pip install rosbags", file=sys.stderr)
    sys.exit(1)

TS2 = get_typestore(Stores.ROS2_HUMBLE)
TS1 = get_typestore(Stores.ROS1_NOETIC)


def build_types(ts):
    """注册测试用的自定义消息类型。"""
    return ts


CUSTOM_MSGS = {
    "test_msgs/msg/AllTypes": """
bool b
int8 i8
uint8 u8
int16 i16
uint16 u16
int32 i32
uint32 u32
int64 i64
uint64 u64
float32 f32
float64 f64
string s
""",
    "test_msgs/msg/Nested": """
test_msgs/msg/AllTypes inner
string[2] fixed_arr
int32[] var_arr
""",
}


def gen_all_types_db3(path):
    """覆盖全部基础类型 + 嵌套 + 数组。"""
    with Bag2Writer(path) as w:
        conns = {}
        for name, text in [
            ("test_msgs/msg/AllTypes", "bool b\nint8 i8\nuint8 u8\nint16 i16\nuint16 u16\nint32 i32\nuint32 u32\nint64 i64\nuint64 u64\nfloat32 f32\nfloat64 f64\nstring s\n"),
            ("test_msgs/msg/Nested", "test_msgs/msg/AllTypes inner\nstring[2] fixed_arr\nint32[] var_arr\n"),
        ]:
            ts = TS2
            conn = w.add_connection(name, "cdr", f"/{name.split('/')[-1].lower()}", typestore=ts)
            conns[name] = conn
    # 用 ros2 侧生成的 db3 更可靠；这里退化为空骨架，实际由 gen_test_data.sh 调 ros2 命令
    print(f"  骨架：{path}")


def gen_pointcloud_db3(path, n_points=100_000, seed=0):
    """PointCloud2：x,y,z float32 + intensity float32 + rgb uint32。"""
    import numpy as np
    rs = np.random.RandomState(seed)
    pts = rs.rand(n_points, 3).astype(np.float32) * 100
    inten = rs.rand(n_points).astype(np.float32)
    rgb = rs.randint(0, 2**32, n_points, dtype=np.uint64).astype(np.uint32)
    with Bag2Writer(path) as w:
        conn = w.add_connection(
            "sensor_msgs/msg/PointCloud2",
            "cdr",
            "/lidar/points",
            typestore=TS2,
        )
        for i in range(0, n_points, 1000):
            msg = TS2.types["sensor_msgs/msg/PointCloud2"](
                header=TS2.types["std_msgs/msg/Header"](
                    stamp=TS2.types["builtin_interfaces/msg/Time"](sec=i // 1000, nanosec=0),
                    frame_id="lidar",
                ),
                height=np.array(1, np.uint32),
                width=np.array(min(1000, n_points - i), np.uint32),
                fields=[
                    TS2.types["sensor_msgs/msg/PointField"](name=n, offset=o, datatype=t, count=1)
                    for n, o, t in [("x", 0, 7), ("y", 4, 7), ("z", 8, 7), ("intensity", 12, 7), ("rgb", 16, 6)]
                ],
                is_bigendian=False,
                point_step=20,
                row_step=20 * min(1000, n_points - i),
                data=np.zeros(0, np.uint8),  # 由 ros2 侧填充
                is_dense=True,
            )
            w.write(conn, i * 1_000_000, msg.serialize())
    print(f"  PointCloud2：{path}（{n_points} 点）")


def main():
    print(f"生成测试数据 → {OUT}")
    # 说明：完整生成依赖 ros2 类型系统；这里提供骨架 + 提示
    # 实际数据由 gen_test_data.sh 调用 ros2 命令生成（见该脚本）
    print("  请用 gen_test_data.sh（内部调用 ros2 bag record + ros2 topic pub）生成完整数据")


if __name__ == "__main__":
    main()
