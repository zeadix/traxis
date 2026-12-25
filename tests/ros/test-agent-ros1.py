"""Native ROS 1 capture test with a temporary localhost master and synthetic data."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time


def run(directory):
    with socket.socket() as s:
        s.bind(("127.0.0.1",0))
        port = s.getsockname()[1]
    os.environ.update(ROS_IP="127.0.0.1",ROS_HOSTNAME="localhost",ROS_HOME=directory,
                      ROS_LOG_DIR=directory,ROS_MASTER_URI=f"http://127.0.0.1:{port}/")
    import rospy
    from rosmaster.master import Master
    from std_msgs.msg import String
    master = Master(port=port)
    master.start()
    try:
        rospy.init_node("traxis_synthetic",disable_rosout=True,disable_signals=True)
        pub = rospy.Publisher("/traxis_test",String,queue_size=10)
        proc = subprocess.Popen([sys.executable,"tools/agent/traxis_agent.py","record","--source","ros1",
            "--topics","/traxis_test","--seconds","6","--device","test","-o",directory])
        try:
            for _ in range(70):
                if pub.get_num_connections():break
                time.sleep(.05)
            assert pub.get_num_connections()
            for i in range(30):
                pub.publish(String(data="sample "+str(i)))
                time.sleep(.05)
            assert proc.wait(timeout=10)==0
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)
        package, = Path(directory).glob("*.xvp")
        subprocess.run([os.environ.get("TRAXIS_CLI","xvdata"),"validate",package],check=True)
        assert int(json.loads((package/"manifest.json").read_bytes())["message_count"])==30
    finally:
        rospy.signal_shutdown("complete")
        master.stop()


with tempfile.TemporaryDirectory() as d:
    run(d)
