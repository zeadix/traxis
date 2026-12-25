#!/usr/bin/env bash
# 桌面应用的冒烟验收（R5）：真启动打包出来的应用，看它能不能打开目录包 / 单文件包 / 录制，
# 打不开的东西报不报错。
#
# 用法：apps/desktop/scripts/smoke.sh <应用可执行文件或 AppImage>
#   给的是 AppImage 就先解出来，跑里面的 AppRun（验的是真正要发给用户的那个文件）。
#   需要 X display：有 DISPLAY 就用它（开发机上会真的弹窗，一个几秒），CI 上用 xvfb-run -a 包着。
#   样例都是入库的公开小包（apps/web/public/ros-samples）与公开的转换夹具，复制到临时目录里用；
#   录制转出来的包落在夹具旁边，也在临时目录里。
#
# 怎么知道打没打开：应用在 XV_SMOKE_RESULT 指的文件里追加一行行 JSON（apps/desktop/src-tauri/src/
# main.rs 的 smoke_mark；前端在页面起来、打开成功、打开失败时各记一笔）。这里每一步起一个应用、
# 等那一行出现、再按 PID 停掉——只动自己起的进程。
set -uo pipefail

APP=${1:?用法：smoke.sh <应用可执行文件或 AppImage>}
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
SAMPLES="$REPO/apps/web/public/ros-samples"
FIXTURE="$REPO/apps/web/public/convert-fixture.mcap"
for f in "$SAMPLES/misc-ros2/index.bin" "$SAMPLES/misc-ros2.xvp" "$FIXTURE"; do
  [ -f "$f" ] || { echo "FAIL 找不到样例 $f"; exit 2; }
done
[ -n "${DISPLAY:-}" ] || { echo "FAIL 没有 DISPLAY（CI 上用 xvfb-run -a 包着跑）"; exit 2; }
command -v jq > /dev/null || { echo "FAIL 需要 jq"; exit 2; }

# 无头 / 软件渲染下 webkitgtk 的两个常见崩溃点；真机上的画面表现由 docs/desktop-release-checklist.md 人工验收
export WEBKIT_DISABLE_COMPOSITING_MODE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1

TMP=$(mktemp -d /tmp/xv-smoke.XXXXXX)
RESULT="$TMP/result.jsonl"
LOG="$TMP/app.log"
# 应用往这个文件记观测点（没有这个变量它什么都不做）
export XV_SMOKE_RESULT="$RESULT"
PID=""
# 应用是 setsid 起的（自成进程组）：AppImage 的 AppRun 是个壳，停它不一定停得掉里面的应用，整组停才干净
stop_app() {
  [ -n "$PID" ] || return 0
  kill -- "-$PID" 2> /dev/null
  local n=0
  while kill -0 "$PID" 2> /dev/null && [ "$n" -lt 20 ]; do sleep 0.25; n=$((n + 1)); done
  kill -9 -- "-$PID" 2> /dev/null
  wait "$PID" 2> /dev/null
  PID=""
}
cleanup() { stop_app; rm -rf "$TMP"; }
trap cleanup EXIT

APP="$(cd "$(dirname "$APP")" && pwd)/$(basename "$APP")"
if [[ "$APP" == *.AppImage ]]; then
  echo "解 AppImage…"
  (cd "$TMP" && "$APP" --appimage-extract > /dev/null 2>&1) || { echo "FAIL AppImage 解不开"; exit 1; }
  APP="$TMP/squashfs-root/AppRun"
fi
[ -x "$APP" ] || { echo "FAIL 跑不起来：$APP"; exit 2; }

# 样例：目录包故意叫 *.xvp（双击启动只认带扩展名的路径，目录包常见就叫这个名字）
cp -r "$SAMPLES/misc-ros2" "$TMP/dirpkg.xvp"
cp "$SAMPLES/misc-ros2.xvp" "$TMP/bundle.xvp"
cp "$FIXTURE" "$TMP/rec.mcap"
echo "not a package" > "$TMP/broken.xvp"

FAILED=0
# run_case <名字> <等的那一行的正则> <超时秒> [应用参数…]
run_case() {
  local name=$1 want=$2 limit=$3
  shift 3
  : > "$RESULT"
  [ -n "${XV_SMOKE_DEBUG:-}" ] && echo "    [debug] 启动：$APP $*"
  setsid "$APP" "$@" > "$LOG" 2>&1 &
  PID=$!
  local deadline=$((SECONDS + limit))
  until grep -qE -- "$want" "$RESULT" 2> /dev/null; do
    if ! kill -0 "$PID" 2> /dev/null; then
      echo "FAIL $name：应用自己退掉了。日志末尾："
      tail -n 15 "$LOG" | sed 's/^/    /'
      PID=""; FAILED=1; return 1
    fi
    if [ "$SECONDS" -ge "$deadline" ]; then
      echo "FAIL $name：${limit}s 内没等到「$want」。已有："
      sed 's/^/    /' "$RESULT"
      echo "  日志末尾："
      tail -n 15 "$LOG" | sed 's/^/    /'
      FAILED=1; stop_app; return 1
    fi
    sleep 0.5
  done
  stop_app
}
# 取结果文件里最后一个 event 的某个字段
field() { jq -r "select(.event == \"$1\") | .$2" "$RESULT" | tail -n 1; }
check() { # <名字> <条件表达式…>：用 jq 比最后一条记录
  local name=$1 cond=$2
  local v
  v=$(tail -n 1 "$RESULT" | jq -r "$cond" 2> /dev/null)
  if [ "$v" = "true" ]; then echo "ok   $name"; else echo "FAIL $name（判断 $cond 得到 $v）"; FAILED=1; fi
}

echo "应用：$APP（DISPLAY=$DISPLAY）"

run_case "欢迎页启动（不带参数）" '"event":"started"' 120 || true
if grep -q '"event":"error"' "$RESULT"; then
  echo "FAIL 欢迎页启动：还没打开任何东西就报错了：$(grep '"event":"error"' "$RESULT" | head -n 1)"
  FAILED=1
else
  echo "ok   欢迎页启动（不带参数）"
fi

run_case "目录包" '"event":"open"' 120 "$TMP/dirpkg.xvp" || true
[ "$FAILED" -eq 0 ] && check "目录包：按目录包打开" '(.event == "open") and (.bundle == false) and (.channels > 0)'

run_case "单文件包" '"event":"open"' 120 "$TMP/bundle.xvp" || true
[ "$FAILED" -eq 0 ] && check "单文件包：按字节区间读着打开" '(.event == "open") and (.bundle == true) and (.channels > 0)'

run_case "录制（原生转换后打开）" '"event":"(open|error)"' 180 "$TMP/rec.mcap" || true
[ "$FAILED" -eq 0 ] && check "录制：转成旁边的目录包并打开" '(.event == "open") and (.url == "'"$TMP"'/rec.xvp")'
[ -f "$TMP/rec.xvp/manifest.json" ] && echo "ok   录制：转出来的包在录制旁边" || { echo "FAIL 录制：$TMP/rec.xvp/ 里没有 manifest.json"; FAILED=1; }

run_case "不是包的文件" '"event":"error"' 120 "$TMP/broken.xvp" || true
[ "$FAILED" -eq 0 ] && check "不是包的文件：报错" '.event == "error"'

if [ "$FAILED" -eq 0 ]; then echo "PASS 桌面冒烟 5 项全过"; else echo "FAIL 桌面冒烟有没过的"; fi
exit "$FAILED"
