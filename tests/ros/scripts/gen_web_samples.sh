#!/usr/bin/env bash
# 重新生成 Web 端 e2e 用的 ROS 样例包（apps/web/public/ros-samples/，入库）。
#
# 源素材 tests/ros/fixtures/ 不入库（见 tests/ros/.gitignore），所以这一步要在有素材的
# 机器上做；改动了转换器里与数值路径 / 摘要预计算相关的逻辑后，应重新生成并一并提交。
#
# 用法：bash tests/ros/scripts/gen_web_samples.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"
cargo build -q -p xv-cli
out="apps/web/public/ros-samples"
for pair in "simple.bag:simple-ros1" "simple.db3:simple-ros2" "misc.db3:misc-ros2" "markers.db3:markers-ros2" "images.db3:images-ros2"; do
  src="tests/ros/fixtures/${pair%%:*}"
  dst="$out/${pair##*:}"
  if [ ! -f "$src" ]; then
    echo "缺少素材 $src（先生成测试数据：tests/ros/scripts/gen_test_data.sh）" >&2
    exit 1
  fi
  ./target/debug/xvdata convert "$src" -o "$dst" --force > /dev/null
  echo "已生成 $dst"
done
