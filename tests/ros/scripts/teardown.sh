#!/usr/bin/env bash
# 停止并清理 ROS 测试环境（保留镜像）。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE="$ROOT/compose/docker-compose.yml"
docker compose -f "$COMPOSE" --profile ros1 down -v --remove-orphans 2>/dev/null || true
echo "已清理"
