#!/usr/bin/env bash
# 拉起 ROS 测试环境。
#   setup.sh            仅 ROS2（humble + rosbridge + foxglove_bridge）
#   setup.sh --ros1     额外拉起 ROS1 noetic + rosbridge
#   SKIP_DOCKER=1       跳过容器（用本机已装 ROS）
#
# 自动选择编排方式：docker compose（插件）→ docker-compose → 纯 docker run。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_DIR="$ROOT/compose"
IMAGE="xvdata-ros-test:ros2"
DOMAIN="${ROS_DOMAIN_ID:-42}"
ROSBRIDGE_PORT="${ROSBRIDGE_PORT:-9090}"
FOXGLOVE_PORT="${FOXGLOVE_PORT:-8765}"
ROS1_BRIDGE_PORT="${ROS1_BRIDGE_PORT:-9091}"
WITH_ROS1=0

for arg in "$@"; do
  case "$arg" in
    --ros1) WITH_ROS1=1 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "未知参数：$arg" >&2; exit 2 ;;
  esac
done

if [[ "${SKIP_DOCKER:-0}" == "1" ]]; then
  echo "SKIP_DOCKER=1 → 使用本机 ROS 环境"
  # shellcheck disable=SC1091
  source "/opt/ros/${ROS_DISTRO:-humble}/setup.bash" 2>/dev/null || true
  command -v ros2 >/dev/null || { echo "未找到 ros2" >&2; exit 1; }
  ros2 --version 2>/dev/null || echo "（ros2 CLI 异常）"
  exit 0
fi

command -v docker >/dev/null || { echo "需要 docker" >&2; exit 1; }
SUDO=""
docker info >/dev/null 2>&1 || SUDO="sudo"

# 选择编排方式
if $SUDO docker compose version >/dev/null 2>&1; then
  MODE=compose
elif command -v docker-compose >/dev/null 2>&1; then
  MODE=compose-v1
else
  MODE=run
fi
echo "==> 编排方式：$MODE"

echo "==> 构建镜像（首次约 3-5 分钟）"
$SUDO docker build -q -f "$COMPOSE_DIR/Dockerfile.ros2" -t "$IMAGE" "$COMPOSE_DIR"

cleanup_old() {
  for n in xv_ros2 xv_rosbridge xv_foxglove xv_ros1; do
    $SUDO docker rm -f "$n" >/dev/null 2>&1 || true
  done
}
cleanup_old

case "$MODE" in
  compose)
    ( cd "$COMPOSE_DIR" && $SUDO docker compose up -d ros2 rosbridge foxglove_bridge )
    [[ $WITH_ROS1 == 1 ]] && ( cd "$COMPOSE_DIR" && $SUDO docker compose --profile ros1 up -d ros1 )
    ;;
  compose-v1)
    ( cd "$COMPOSE_DIR" && $SUDO docker-compose up -d ros2 rosbridge foxglove_bridge )
    ;;
  run)
    COMMON=(--network host --ipc host -e "ROS_DOMAIN_ID=$DOMAIN"
            -e RMW_IMPLEMENTATION=rmw_cyclonedds_cpp
            -v "$ROOT/fixtures:/fixtures")
    $SUDO docker run -d --name xv_ros2 "${COMMON[@]}" "$IMAGE" \
      bash -lc "sleep infinity" >/dev/null
    $SUDO docker run -d --name xv_rosbridge "${COMMON[@]}" "$IMAGE" \
      bash -lc "source /opt/ros/humble/setup.bash && \
        exec ros2 run rosbridge_server rosbridge_websocket --ros-args \
          -p port:=$ROSBRIDGE_PORT -p address:=0.0.0.0" >/dev/null
    $SUDO docker run -d --name xv_foxglove "${COMMON[@]}" "$IMAGE" \
      bash -lc "source /opt/ros/humble/setup.bash && \
        exec ros2 run foxglove_bridge foxglove_bridge --ros-args -p port:=$FOXGLOVE_PORT" >/dev/null
    if [[ $WITH_ROS1 == 1 ]]; then
      $SUDO docker run -d --name xv_ros1 --network host \
        -e ROS_MASTER_URI=http://localhost:11311 ros:noetic-ros-base \
        bash -lc "source /opt/ros/noetic/setup.bash && \
          apt-get update -qq && apt-get install -y -qq ros-noetic-rosbridge-suite >/dev/null && \
          roscore & sleep 3; \
          roslaunch rosbridge_server rosbridge_websocket.launch port:=$ROS1_BRIDGE_PORT" >/dev/null
    fi
    ;;
esac

echo "==> 等待端口就绪"
wait_port() {
  local port=$1 name=$2
  for _ in $(seq 1 90); do
    if (echo >"/dev/tcp/127.0.0.1/$port") >/dev/null 2>&1; then
      echo "  ✓ $name (localhost:$port)"; return 0
    fi
    sleep 1
  done
  echo "  ✗ $name 超时 (localhost:$port)" >&2
  $SUDO docker logs --tail 20 "xv_$(echo "$name" | sed 's/rosbridge/rosbridge/;s/foxglove.*/foxglove/')" 2>/dev/null || true
  return 1
}
FAILED=0
wait_port "$ROSBRIDGE_PORT" rosbridge || FAILED=1
wait_port "$FOXGLOVE_PORT" foxglove || FAILED=1
[[ $WITH_ROS1 == 1 ]] && { wait_port "$ROS1_BRIDGE_PORT" ros1-rosbridge || FAILED=1; }

cat <<EOT

环境就绪：
  rosbridge      ws://localhost:$ROSBRIDGE_PORT
  foxglove       ws://localhost:$FOXGLOVE_PORT
  ROS1 rosbridge ws://localhost:$ROS1_BRIDGE_PORT   （--ros1 时）

下一步：tests/ros/scripts/gen_test_data.sh
EOT
exit $FAILED
