#!/usr/bin/env bash
# 发布包里的 xvdata 真的能用吗：对着解出来的可执行文件把主要命令各走一遍。
#
# 用法：packaging/smoke-cli.sh <解出来的 xvdata 可执行文件> <版本> [仓库根]
#   转换用入库的公开小夹具（apps/web/public/convert-fixture.mcap），再校验、检视、导出、
#   跑格式一致性向量；补全脚本能生成；用法错误退出 2、数据错误退出 1。
#   不要 ffmpeg（不开 --video），Windows / macOS / Linux 都能在 CI 上跑。
set -uo pipefail

BIN=${1:?用法：smoke-cli.sh <xvdata 可执行文件> <版本> [仓库根]}
VERSION=${2:?}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=${3:-$(cd "$HERE/.." && pwd)}
FIXTURE="$ROOT/apps/web/public/convert-fixture.mcap"
[ -f "$FIXTURE" ] || { echo "FAIL 找不到夹具 $FIXTURE"; exit 2; }
TMP=$(mktemp -d /tmp/xv-smoke-cli.XXXXXX)
trap 'rm -rf "$TMP"' EXIT
FAILED=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAILED=1; }

for doc in LICENSE NOTICE; do
  cmp "$ROOT/$doc" "$(dirname "$BIN")/$doc" && ok "$doc" || bad "归档中的 $doc 缺失或与源码不一致"
done

# 路径：Windows（Git Bash）下 /tmp 会由 MSYS 自动转成 Windows 路径
got=$("$BIN" --version 2>&1)
[ "$got" = "xvdata $VERSION" ] && ok "--version（${got}）" || bad "--version：得到「${got}」，应为「xvdata ${VERSION}」"

"$BIN" convert "$FIXTURE" -o "$TMP/pkg" > "$TMP/convert.log" 2>&1 && ok "convert → 目录包" || { bad "convert（目录包）"; tail -n 5 "$TMP/convert.log" | sed 's/^/    /'; }
"$BIN" convert "$FIXTURE" -o "$TMP/b.xvp" --format bundle > "$TMP/convert2.log" 2>&1 && ok "convert → 单文件包" || { bad "convert（单文件包）"; tail -n 5 "$TMP/convert2.log" | sed 's/^/    /'; }
"$BIN" validate "$TMP/pkg" > "$TMP/validate.log" 2>&1 && ok "validate（目录包）" || { bad "validate（目录包）"; tail -n 5 "$TMP/validate.log" | sed 's/^/    /'; }
[ ! -e "$TMP/b.bundle.xvp" ] && [ -f "$TMP/b.xvp" ] && "$BIN" validate "$TMP/b.xvp" --source "$FIXTURE" > "$TMP/validate2.log" 2>&1 && ok "validate（单文件包）" || { bad "validate（单文件包）"; tail -n 5 "$TMP/validate2.log" | sed 's/^/    /'; }
"$BIN" inspect "$TMP/pkg" > "$TMP/inspect.log" 2>&1 && [ -s "$TMP/inspect.log" ] && ok "inspect" || bad "inspect"
# 夹具里只有通道 1（xv-record 的 write_fixture 生成）
"$BIN" export "$TMP/pkg" --channel 1 --fmt csv -o "$TMP/out.csv" > "$TMP/export.log" 2>&1 && [ -s "$TMP/out.csv" ] && ok "export（CSV）" || { bad "export（CSV）"; tail -n 5 "$TMP/export.log" | sed 's/^/    /'; }
"$BIN" export "$TMP/pkg" --channel 1 --fmt jsonl -o "$TMP/out.jsonl" > "$TMP/export.log" 2>&1 && [ -s "$TMP/out.jsonl" ] && ok "export（JSONL）" || { bad "export（JSONL）"; tail -n 5 "$TMP/export.log" | sed 's/^/    /'; }
if [ -d "$ROOT/format/conformance" ]; then
  "$BIN" validate --conformance "$ROOT/format/conformance" > "$TMP/conf.log" 2>&1 && ok "一致性向量（$(grep -c '' "$TMP/conf.log") 行输出）" || { bad "一致性向量"; tail -n 8 "$TMP/conf.log" | sed 's/^/    /'; }
fi
for shell in bash zsh fish powershell; do
  # Drain stdout before searching it. A short-lived grep -q can break the producer's pipe.
  if "$BIN" completion "$shell" > "$TMP/$shell.txt" && grep -q "__complete" "$TMP/$shell.txt" &&
     cmp "$TMP/$shell.txt" "$(dirname "$BIN")/completions/xvdata.$shell"; then
    ok "completion $shell"
  else
    bad "completion $shell"
  fi
done
"$BIN" no-such-command > /dev/null 2>&1; [ $? -eq 2 ] && ok "不认识的命令退出 2" || bad "不认识的命令的退出码不是 2"
"$BIN" inspect "$TMP/does-not-exist" > /dev/null 2>&1; [ $? -eq 1 ] && ok "数据错误退出 1" || bad "数据错误的退出码不是 1"

[ "$FAILED" -eq 0 ] && { echo "PASS 命令行冒烟全过"; exit 0; }
echo "FAIL 命令行冒烟有没过的"
exit 1
