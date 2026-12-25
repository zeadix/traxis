#!/usr/bin/env bash
# 生成 ROS 测试数据（bag / db3）。
# 依赖已 setup.sh 拉起的容器（ROS2 humble + rosbag2）。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FIX="$ROOT/fixtures"
COMPOSE="$ROOT/compose/docker-compose.yml"
mkdir -p "$FIX"

if [[ "${SKIP_DOCKER:-0}" == "1" ]]; then
  echo "SKIP_DOCKER=1 → 需本机 ros2 + rosbag2"
  RUN=""
else
  RUN="docker compose -f $COMPOSE exec -T ros2"
fi

in_ros() { # 在 ROS 环境中执行
  if [[ -n "$RUN" ]]; then
    $RUN bash -lc "source /opt/ros/humble/setup.bash && $1"
  else
    bash -lc "source /opt/ros/humble/setup.bash && $1"
  fi
}

echo "==> 1/5 简单三话题（100 条）→ simple.db3"
in_ros "cd /fixtures && rm -rf simple.db3 && \
  (ros2 bag record -o simple /test/int /test/str /test/pose & \
   REC=\$!; sleep 2; \
   for i in \$(seq 1 100); do \
     ros2 topic pub -1 /test/int std_msgs/msg/Int32 \"{data: \$i}\" >/dev/null; \
     ros2 topic pub -1 /test/str std_msgs/msg/String \"{data: 'msg-\$i'}\" >/dev/null; \
     ros2 topic pub -1 /test/pose geometry_msgs/msg/PoseStamped \"{header: {frame_id: map}, pose: {position: {x: \$i.0}}}\" >/dev/null; \
   done; sleep 1; kill -INT \$REC; wait \$REC) >/dev/null 2>&1"

echo "==> 2/5 MarkerArray（11 种类型）→ markers.db3"
in_ros "cd /fixtures && rm -rf markers.db3 && \
  (ros2 bag record -o markers /markers & REC=\$!; sleep 2; \
   ros2 topic pub -1 /markers visualization_msgs/msg/MarkerArray \"\$(cat /work/scripts/markers.yaml)\" >/dev/null; \
   sleep 1; kill -INT \$REC; wait \$REC) >/dev/null 2>&1"

echo "==> 3/5 PointCloud2（10 万点）→ pointcloud.db3"
in_ros "cd /fixtures && rm -rf pointcloud.db3 && \
  (ros2 bag record -o pointcloud /lidar/points & REC=\$!; sleep 2; \
   python3 /work/scripts/pub_pointcloud.py --count 100000 >/dev/null; \
   sleep 1; kill -INT \$REC; wait \$REC) >/dev/null 2>&1"

echo "==> 4/5 LaserScan / Path / OccupancyGrid / TF → misc.db3"
in_ros "cd /fixtures && rm -rf misc.db3 && \
  (ros2 bag record -o misc /scan /path /map /tf & REC=\$!; sleep 2; \
   python3 /work/scripts/pub_misc.py >/dev/null; \
   sleep 1; kill -INT \$REC; wait \$REC) >/dev/null 2>&1"

echo "==> 5/5 大点云（1000 万点，可选，SKIP_LARGE=1 跳过）"
if [[ "${SKIP_LARGE:-0}" != "1" ]]; then
  in_ros "cd /fixtures && rm -rf large_pointcloud.db3 && \
    (ros2 bag record -o large_pointcloud /lidar/large & REC=\$!; sleep 2; \
     python3 /work/scripts/pub_pointcloud.py --count 10000000 --topic /lidar/large >/dev/null; \
     sleep 1; kill -INT \$REC; wait \$REC) >/dev/null 2>&1"
else
  echo "  跳过"
fi

echo
echo "生成完毕："
ls -lh "$FIX" | tail -n +2
