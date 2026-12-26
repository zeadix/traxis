"""Generate an animated variable-size non-ROS protobuf stream for playback tests."""
from pathlib import Path
import sys

from google.protobuf.descriptor_pb2 import FileDescriptorSet, FieldDescriptorProto as Field
from google.protobuf.descriptor_pool import DescriptorPool
from google.protobuf import message_factory
from mcap.writer import Writer
import numpy as np


def generate(output, count=120000):
    descriptors = FileDescriptorSet()
    proto = descriptors.file.add(name="synthetic_cloud.proto", package="foxglove", syntax="proto3")
    element = proto.message_type.add(name="PackedElementField")
    element.field.add(name="name", number=1, type=Field.TYPE_STRING)
    element.field.add(name="offset", number=2, type=Field.TYPE_UINT32)
    element.field.add(name="type", number=3, type=Field.TYPE_UINT32)
    cloud = proto.message_type.add(name="PointCloud")
    cloud.field.add(name="frame_id", number=2, type=Field.TYPE_STRING)
    cloud.field.add(name="point_stride", number=4, type=Field.TYPE_UINT32)
    cloud.field.add(name="fields", number=5, type=Field.TYPE_MESSAGE, label=Field.LABEL_REPEATED,
                    type_name=".foxglove.PackedElementField")
    cloud.field.add(name="data", number=6, type=Field.TYPE_BYTES)
    pool = DescriptorPool()
    pool.Add(proto)
    resolve = getattr(message_factory, "GetMessageClass", None)
    if resolve is None:
        resolve = message_factory.MessageFactory(pool).GetPrototype
    point_cloud = resolve(pool.FindMessageTypeByName("foxglove.PointCloud"))
    with output.open("xb") as stream:
        writer = Writer(stream)
        writer.start()
        schema = writer.register_schema("foxglove.PointCloud", "protobuf", descriptors.SerializeToString())
        channel = writer.register_channel("/synthetic/points", "protobuf", schema)
        points = np.empty((count, 4), dtype="<f4")
        ids = np.arange(len(points))
        points[:, 0] = (ids % 400 - 200) / 20
        points[:, 1] = (ids // 400 - 150) / 20
        points[:, 3] = ids % 256
        message = point_cloud(frame_id="map", point_stride=16)
        for i, name in enumerate(("x", "y", "z", "intensity")):
            message.fields.add(name=name, offset=4 * i, type=7)
        for tick in range(21):
            points[:, 2] = np.sin(points[:, 0] + tick / 3) + np.cos(points[:, 1] - tick / 4)
            message.data = points.tobytes()
            stamp = 1_700_000_000_000_000_000 + tick * 200_000_000
            writer.add_message(channel, stamp, message.SerializeToString(), stamp, tick)
        writer.finish()


if __name__ == "__main__":
    generate(Path(sys.argv[1]), int(sys.argv[2]) if len(sys.argv) > 2 else 120000)
