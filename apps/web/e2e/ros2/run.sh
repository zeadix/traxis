#!/usr/bin/env bash
# Run from apps/web with the Vite development server on XV_BASE.
set -e
export ROS_LOCALHOST_ONLY=1 ROS_DOMAIN_ID=179
export ROS_HOME="$(mktemp -d)"
export ROS_LOG_DIR="$ROS_HOME/log"
source /opt/ros/humble/setup.bash
/usr/bin/python3 e2e/ros2/probe.py >"$ROS_HOME/node.log" 2>&1 &
probe=$!
/opt/ros/humble/lib/foxglove_bridge/foxglove_bridge --ros-args -p address:=127.0.0.1 -p port:=17659 -p remote_access:=false -p sysinfo:=false -p num_threads:=2 >"$ROS_HOME/bridge.log" 2>&1 &
bridge=$!
trap 'kill -TERM "$probe" "$bridge" 2>/dev/null || true; wait || true' EXIT
sleep 3
echo "$ROS_HOME"
kill -0 "$probe" "$bridge"
node e2e/ros2/verify.mjs
