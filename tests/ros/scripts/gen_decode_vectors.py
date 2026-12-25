#!/usr/bin/env python3
"""生成 CDR 解码测试向量。

用 rosbags 序列化一批已知消息，连同消息定义和期望值写成 JSON，供
crates/xv-rosmsg/tests/decode_vectors.rs 做解码回归。rosbags 的序列化与 rclcpp
（Fast-CDR）逐字节一致，可当作标准答案。

覆盖面按容易出错的地方选：8 字节类型的对齐（封装头不是 8 的倍数）、嵌套结构、
嵌套结构数组、各基础类型的变长数组与定长数组、字符串后面的对齐填充、
bool/byte 后面紧跟其它字段。每个消息类型取三种形态：全空、全满、字符串长度
恰为 4 的倍数。

ROS2（Humble 类型库）的消息出小端与大端两套 CDR 向量；ROS1（Noetic 类型库）的消息出
ROS1 序列化（无对齐、Header 带 seq、time/duration 是基本类型）向量。

依赖：pip install rosbags numpy
用法：python3 tests/ros/scripts/gen_decode_vectors.py [输出路径]
"""
import dataclasses
import importlib.metadata
import json
import sys

import numpy as np
from rosbags.typesys import Stores, get_typestore

TS2 = get_typestore(Stores.ROS2_HUMBLE)
TS1 = get_typestore(Stores.ROS1_NOETIC)
OUT = sys.argv[1] if len(sys.argv) > 1 else 'crates/xv-rosmsg/tests/fixtures/decode_vectors.json'
SEP = '=' * 80

TYPES = [
    'builtin_interfaces/msg/Time',
    'builtin_interfaces/msg/Duration',
    'std_msgs/msg/Bool',
    'std_msgs/msg/Byte',
    'std_msgs/msg/Char',
    'std_msgs/msg/Int8',
    'std_msgs/msg/UInt8',
    'std_msgs/msg/Int16',
    'std_msgs/msg/UInt16',
    'std_msgs/msg/Int32',
    'std_msgs/msg/UInt32',
    'std_msgs/msg/Int64',
    'std_msgs/msg/UInt64',
    'std_msgs/msg/Float32',
    'std_msgs/msg/Float64',
    'std_msgs/msg/String',
    'std_msgs/msg/ColorRGBA',
    'std_msgs/msg/Header',
    'std_msgs/msg/MultiArrayDimension',
    'std_msgs/msg/MultiArrayLayout',
    'std_msgs/msg/ByteMultiArray',
    'std_msgs/msg/Float64MultiArray',
    'geometry_msgs/msg/Point',
    'geometry_msgs/msg/Quaternion',
    'geometry_msgs/msg/Pose',
    'geometry_msgs/msg/Vector3',
    'geometry_msgs/msg/Transform',
    'geometry_msgs/msg/TransformStamped',
    'geometry_msgs/msg/PoseStamped',
    'geometry_msgs/msg/PoseWithCovariance',
    'geometry_msgs/msg/PoseWithCovarianceStamped',
    'geometry_msgs/msg/PoseArray',
    'geometry_msgs/msg/PointStamped',
    'geometry_msgs/msg/Polygon',
    'geometry_msgs/msg/PolygonStamped',
    'geometry_msgs/msg/Twist',
    'geometry_msgs/msg/TwistStamped',
    'geometry_msgs/msg/Accel',
    'geometry_msgs/msg/AccelStamped',
    'geometry_msgs/msg/Inertia',
    'tf2_msgs/msg/TFMessage',
    'nav_msgs/msg/MapMetaData',
    'nav_msgs/msg/OccupancyGrid',
    'nav_msgs/msg/Odometry',
    'nav_msgs/msg/Path',
    'nav_msgs/msg/GridCells',
    'sensor_msgs/msg/LaserScan',
    'sensor_msgs/msg/Range',
    'sensor_msgs/msg/Imu',
    'sensor_msgs/msg/MagneticField',
    'sensor_msgs/msg/NavSatFix',
    'sensor_msgs/msg/RegionOfInterest',
    'sensor_msgs/msg/CameraInfo',
    'sensor_msgs/msg/JointState',
    'sensor_msgs/msg/Joy',
    'sensor_msgs/msg/BatteryState',
    'sensor_msgs/msg/FluidPressure',
    'sensor_msgs/msg/Illuminance',
    'sensor_msgs/msg/Image',
    'sensor_msgs/msg/CompressedImage',
    'sensor_msgs/msg/PointCloud2',
    'visualization_msgs/msg/Marker',
    'visualization_msgs/msg/MarkerArray',
    'diagnostic_msgs/msg/KeyValue',
    'diagnostic_msgs/msg/DiagnosticStatus',
    'diagnostic_msgs/msg/DiagnosticArray',
    'action_msgs/msg/GoalInfo',
    'action_msgs/msg/GoalStatus',
    'shape_msgs/msg/Mesh',
    'shape_msgs/msg/MeshTriangle',
    'stereo_msgs/msg/DisparityImage',
    'trajectory_msgs/msg/JointTrajectory',
    'trajectory_msgs/msg/JointTrajectoryPoint',
]

class Counter:
    """让每个数值字段拿到互不相同的非零值，错位读取时才看得出来。"""
    n = 0


def num(t, str_len):
    Counter.n += 1
    k = Counter.n
    if t == 'bool':
        return k % 3 != 0
    if t == 'string':
        return ''.join(chr(97 + (k + i) % 26) for i in range(str_len))
    if t == 'int8':
        return (k * 7) % 200 - 100
    if t in ('uint8',):
        return (k * 37) % 251 + 1
    if t in ('byte', 'char'):
        # byte/char 的符号性 ROS1 与 ROS2 定义不同（ROS1：byte 有符号；ROS2：都是 uint8）。
        # 这里只测布局是否正确，所以取两种解释下结果相同的值，避免把符号差异混进来。
        return (k * 37) % 127 + 1
    if t == 'int16':
        return (k * 1237) % 60000 - 30000
    if t == 'uint16':
        return (k * 1237) % 65521 + 1
    if t == 'int32':
        return (k * 1234577) % 4000000000 - 2000000000
    if t == 'uint32':
        return (k * 1234577) % 4000000000 + 1
    if t == 'int64':
        return (k * 12345678901234567) % 9000000000000000000 - 4500000000000000000
    if t == 'uint64':
        return (k * 12345678901234567) % 17000000000000000000 + 1
    if t == 'float32':
        return float(np.float32((k * 262144.25) % 10000000 - 5000000 + 0.125))
    if t == 'float64':
        return (k * 1099511627776.5) % 1000000000000000 - 500000000000000 + 0.0625
    raise ValueError(t)


DTYPE = {
    'bool': np.bool_, 'int8': np.int8, 'byte': np.int8, 'uint8': np.uint8, 'char': np.uint8,
    'int16': np.int16, 'uint16': np.uint16, 'int32': np.int32, 'uint32': np.uint32,
    'int64': np.int64, 'uint64': np.uint64, 'float32': np.float32, 'float64': np.float64,
}


def value_for(desc, seq_len, str_len):
    kind, payload = desc[0].name, desc[1]
    if kind == 'BASE':
        return num(payload[0], str_len)
    if kind == 'NAME':
        return build(STORE[0], payload, seq_len, str_len)
    sub, count = (payload[0], seq_len) if kind == 'SEQUENCE' else payload
    values = [value_for(sub, seq_len, str_len) for _ in range(count)]
    # rosbags 要求基本类型的数组是 numpy 数组
    return np.array(values, dtype=DTYPE[sub[1][0]]) if sub[0].name == 'BASE' and sub[1][0] != 'string' else values


def build(store, typ, seq_len, str_len):
    kwargs = {name: value_for(desc, seq_len, str_len) for name, desc in store.get_msgdef(typ).fields}
    return store.types[typ](**kwargs)


def to_json(x):
    if dataclasses.is_dataclass(x):
        # 只取消息定义里声明的字段：反序列化出的对象还带着常量（ClassVar）和类型标签。
        # 不能按「名字全大写」判断常量——CameraInfo 的 D/K/R/P、DisparityImage 的 T
        # 都是只含大写字母的真实字段。
        names = {name for name, _ in STORE[0].get_msgdef(x.__msgtype__).fields}
        return {f.name: to_json(getattr(x, f.name)) for f in dataclasses.fields(x) if f.name in names}
    if isinstance(x, np.ndarray):
        x = x.tolist()
    if isinstance(x, (list, tuple)):
        return [to_json(v) for v in x]
    if isinstance(x, np.floating):
        return float(x)
    if isinstance(x, np.integer):
        return int(x)
    if isinstance(x, np.bool_):
        return bool(x)
    return x


def short(full):
    pkg, _, name = full.partition('/msg/')
    return f'{pkg}/{name}'


def type_text(desc):
    kind, payload = desc[0].name, desc[1]
    if kind == 'BASE':
        return payload[0]
    if kind == 'NAME':
        return short(payload)
    if kind == 'ARRAY':
        return f'{type_text(payload[0])}[{payload[1]}]'
    return f'{type_text(payload[0])}[]'


STORE = [TS2]


def definitions(full, seen=None):
    """根类型在前的 (全名, 纯 .msg 文本) 列表，含全部依赖类型。"""
    seen = set() if seen is None else seen
    if full in seen:
        return []
    seen.add(full)
    nested = []
    lines = []
    for name, desc in STORE[0].get_msgdef(full).fields:
        lines.append(f'{type_text(desc)} {name}')
        kind = desc[0].name
        if kind == 'NAME':
            nested += definitions(desc[1], seen)
        elif kind in ('ARRAY', 'SEQUENCE') and desc[1][0][0].name == 'NAME':
            nested += definitions(desc[1][0][1], seen)
    return [(full, '\n'.join(lines) + '\n'), *nested]


def group(store, store_name, wire):
    """一种线格式的全部向量。wire 决定用哪对序列化/反序列化函数。"""
    STORE[0] = store
    # 反序列化按封装头自动识别端序
    serde = {
        'cdr_le': (lambda msg, typ: store.serialize_cdr(msg, typ, little_endian=True), store.deserialize_cdr),
        'cdr_be': (lambda msg, typ: store.serialize_cdr(msg, typ, little_endian=False), store.deserialize_cdr),
        'ros1': (store.serialize_ros1, store.deserialize_ros1),
    }[wire]
    out = []
    for typ in TYPES:
        if typ not in store.types:
            continue
        cases = []
        for label, seq_len, str_len in (('empty', 0, 0), ('full', 3, 5), ('strings-multiple-of-4', 2, 4)):
            msg = build(store, typ, seq_len, str_len)
            raw = bytes(serde[0](msg, typ))
            expect = to_json(serde[1](raw, typ))
            cases.append({'label': label, 'hex': raw.hex(), 'expect': expect})
        out.append({'type': typ, 'definitions': definitions(typ), 'cases': cases})
    return out


def dump(path, groups):
    """每条向量写成一行的 JSON，避免文件里出现一个超长行或大量空行。"""
    with open(path, 'w', encoding='utf-8') as f:
        f.write('{\n  "generator": %s,\n' % json.dumps(f"rosbags {importlib.metadata.version('rosbags')}"))
        for gi, (wire, store_name, messages) in enumerate(groups):
            f.write('  %s: {\n    "typestore": %s,\n    "messages": [\n' % (json.dumps(wire), json.dumps(store_name)))
            for mi, msg in enumerate(messages):
                f.write('      {"type": %s, "definitions": %s, "cases": [\n' % (json.dumps(msg['type']), json.dumps(msg['definitions'], ensure_ascii=False)))
                for ci, case in enumerate(msg['cases']):
                    f.write('        ' + json.dumps(case, ensure_ascii=False, separators=(',', ':')) + (',\n' if ci < len(msg['cases']) - 1 else '\n'))
                f.write('      ]}' + (',\n' if mi < len(messages) - 1 else '\n'))
            f.write('    ]}' + (',\n' if gi < len(groups) - 1 else '\n'))
        f.write('}\n')


def main():
    groups = [
        ('cdr_le', 'ROS2_HUMBLE', group(TS2, 'ROS2_HUMBLE', 'cdr_le')),
        ('cdr_be', 'ROS2_HUMBLE', group(TS2, 'ROS2_HUMBLE', 'cdr_be')),
        ('ros1', 'ROS1_NOETIC', group(TS1, 'ROS1_NOETIC', 'ros1')),
    ]
    dump(OUT, groups)
    for wire, store_name, messages in groups:
        n = sum(len(m['cases']) for m in messages)
        print(f'{wire:7} {store_name}: {len(messages)} 个消息类型 / {n} 条向量')
    print(f'→ {OUT}')


if __name__ == '__main__':
    main()
