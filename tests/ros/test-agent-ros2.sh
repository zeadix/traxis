#!/usr/bin/env bash
# Source the chosen ROS 2 environment first. Runs in a local, isolated domain.
set -eo pipefail
export ROS_LOCALHOST_ONLY=1 ROS_DOMAIN_ID="${TRAXIS_TEST_ROS_DOMAIN:-193}"
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export ROS_LOG_DIR="$d/logs"
python3 tools/agent/traxis_agent.py record --source ros2 --topics /traxis_test --device test --seconds 8 -o "$d" &
pid=$!
sleep 1
python3 - <<'PY'
import rclpy,time
from std_msgs.msg import String
rclpy.init()
n=rclpy.create_node('traxis_synthetic')
p=n.create_publisher(String,'/traxis_test',10)
for i in range(80):
    if p.get_subscription_count()>0: break
    time.sleep(.05)
assert p.get_subscription_count()>0
for i in range(30):
    p.publish(String(data='sample '+str(i)))
    time.sleep(.05)
n.destroy_node()
rclpy.shutdown()
PY
wait "$pid"
"${TRAXIS_CLI:-xvdata}" validate "$d"/*.xvp
python3 -c 'import json,sys; assert int(json.load(open(sys.argv[1]))["message_count"])==30' "$d"/*.xvp/manifest.json
