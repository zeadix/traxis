#!/usr/bin/env bash
# 按组执行 ROS 测试。
#   run_all.sh               全部（A-F）
#   run_all.sh --group A     仅 A 组
#   run_all.sh --no-e2e      仅 Rust 单测（无需浏览器/dev server）
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="$(cd "$ROOT/../.." && pwd)"
GROUP="ALL"
E2E=1

while [[ $# -gt 0 ]]; do
  case "$1" in
    --group) GROUP="$2"; shift 2 ;;
    --no-e2e) E2E=0; shift ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

PASS=0; FAIL=0; FAILED_CASES=()
run() { # run <名称> <命令...>
  local name="$1"; shift
  echo ""
  echo "════════ $name ════════"
  if "$@"; then
    echo "  ✅ $name"
    PASS=$((PASS+1))
  else
    echo "  ❌ $name"
    FAIL=$((FAIL+1)); FAILED_CASES+=("$name")
  fi
}

want() { [[ "$GROUP" == "ALL" || "$GROUP" == "$1" ]]; }

cd "$REPO"

# ---- A 消息类型系统 ----
want A && run "A 消息类型系统（xv-rosmsg 单测）" cargo test -p xv-rosmsg --lib

# ---- B 数据源 ----
want B && run "B 数据源（bag/chunk/db3 + 归一化）" cargo test -p xv-rosmsg -p xv-convert

# ---- C 渲染（适配器 + e2e）----
if want C; then
  run "C 渲染适配器（Rust/TS 单测）" cargo test -p xv-wasm --lib
  if [[ $E2E == 1 ]]; then
    run "C 渲染 e2e（ROS 消息 → 场景）" bash -c "cd '$REPO/apps/web' && node e2e/ros-support.mjs"
  fi
fi

# ---- D 转换 ----
if want D; then
  run "D 转换（bag/db3 → XVP）" cargo test -p xv-convert --lib
  if [[ -f "$ROOT/fixtures/simple.bag" ]]; then
    run "D 转换端到端（真实 bag）" bash -c "
      cd '$REPO' &&
      cargo run -q -p xv-cli --bin xvdata -- convert '$ROOT/fixtures/simple.bag' -o /tmp/xv_ros_test_out --force &&
      cargo run -q -p xv-cli --bin xvdata -- inspect /tmp/xv_ros_test_out --json >/dev/null"
  else
    echo "  ⚠ 跳过真实 bag 转换（fixtures/simple.bag 不存在，先跑 gen_test_data.sh）"
  fi
fi

# ---- E 实时 ----
if want E && [[ $E2E == 1 ]]; then
  run "E 实时 rosbridge（mock）" bash -c "cd '$REPO/apps/web' && node e2e/live-connection.mjs"
  run "E 实时 XVP 流（mock）" bash -c "cd '$REPO/apps/web' && node e2e/xvp-live.mjs"
fi

# ---- F 控制 ----
if want F && [[ $E2E == 1 ]]; then
  run "F 发布/服务/参数（mock）" bash -c "cd '$REPO/apps/web' && node e2e/live-control.mjs"
fi

# ---- 汇总 ----
echo ""
echo "════════ 汇总 ════════"
echo "通过 $PASS · 失败 $FAIL"
if [[ $FAIL -gt 0 ]]; then
  printf '失败项：\n'
  printf '  - %s\n' "${FAILED_CASES[@]}"
  exit 1
fi
echo "全部通过 ✅"
