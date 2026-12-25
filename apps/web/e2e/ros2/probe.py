"""Local test node. Use a private ROS domain with ROS_LOCALHOST_ONLY=1."""
import struct
import subprocess
from foxglove_msgs.msg import CompressedVideo, RawAudio
from tf2_msgs.msg import TFMessage
from geometry_msgs.msg import TransformStamped
import rclpy
from sensor_msgs.msg import Image, PointCloud2, PointField
from std_msgs.msg import String
from std_srvs.srv import Trigger

rclpy.init()
node = rclpy.create_node('xv_roundtrip')
node.declare_parameter('marker', 17)
cam = node.create_publisher(Image, '/xv_test/image', 1)
lidar = node.create_publisher(PointCloud2, '/xv_test/cloud', 1)
video = node.create_publisher(CompressedVideo, '/xv_test/video', 1)
audio = node.create_publisher(RawAudio, '/xv_test/audio', 1)
tf = node.create_publisher(TFMessage, '/xv_test/tf', 1)
keyframe = subprocess.check_output([
    "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=96x64:rate=10",
    "-frames:v", "1", "-c:v", "libx264", "-tune", "zerolatency", "-f", "h264", "-"
])
echo = node.create_publisher(String, '/xv_test/echo', 1)
node.create_subscription(String, '/xv_test/in', echo.publish, 1)


def trigger(_, response):
    response.success = True
    response.message = str(node.get_parameter('marker').value)
    return response


def tick():
    msg = Image(width=2, height=1, encoding='rgb8', step=6, data=[255, 0, 0, 0, 0, 255])
    msg.header.frame_id = 'cam'
    msg.header.stamp = node.get_clock().now().to_msg()
    cam.publish(msg)
    cloud = PointCloud2(width=1, height=1, point_step=12, row_step=12,
                        fields=[PointField(name=name, offset=i*4, datatype=7, count=1) for i, name in enumerate('xyz')],
                        data=struct.pack('<fff', 1., 2., 3.))
    cloud.header.frame_id = 'lidar'
    cloud.header.stamp = msg.header.stamp
    lidar.publish(cloud)
    video.publish(CompressedVideo(timestamp=msg.header.stamp, frame_id="cam", data=keyframe, format="h264"))
    audio.publish(RawAudio(timestamp=msg.header.stamp, data=struct.pack("<hh", 16384, -16384)*800,
                           format="pcm-s16", sample_rate=8000, number_of_channels=2))
    transform = TransformStamped()
    transform.header.frame_id = "map"
    transform.header.stamp = msg.header.stamp
    transform.child_frame_id = "lidar"
    transform.transform.translation.x = 1.25
    transform.transform.rotation.w = 1.
    tf.publish(TFMessage(transforms=[transform]))


node.create_service(Trigger, '/xv_test/trigger', trigger)
node.create_timer(0.1, tick)
try:
    rclpy.spin(node)
except KeyboardInterrupt:
    pass
finally:
    node.destroy_node()
