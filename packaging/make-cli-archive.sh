#!/usr/bin/env bash
# 把编好的 xvdata 可执行文件打成一个发布包：可执行文件 + 四种 shell 的补全 + 说明与许可证。
#
# 用法：packaging/make-cli-archive.sh <target triple> <xvdata 可执行文件> <版本> <输出目录>
#   出来的是 <输出目录>/xvdata-<版本>-<target>.tar.gz（Windows 是 .zip）。
#   补全脚本用这个可执行文件自己生成（命令表只有 cli.rs 一份来源，不另抄一遍）。
set -euo pipefail

TARGET=${1:?用法：make-cli-archive.sh <target> <可执行文件> <版本> <输出目录>}
BIN=${2:?}
VERSION=${3:?}
OUT=${4:?}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)

NAME="xvdata-$VERSION-$TARGET"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/$NAME/completions"

if [[ "$TARGET" == *windows* ]]; then
  cp "$BIN" "$STAGE/$NAME/xvdata.exe"
  RUN="$STAGE/$NAME/xvdata.exe"
else
  cp "$BIN" "$STAGE/$NAME/xvdata"
  chmod +x "$STAGE/$NAME/xvdata"
  RUN="$STAGE/$NAME/xvdata"
fi
for shell in bash zsh fish powershell; do
  "$RUN" completion "$shell" > "$STAGE/$NAME/completions/xvdata.$shell"
done
for doc in README.md LICENSE NOTICE; do
  cp "$ROOT/$doc" "$STAGE/$NAME/"
done
cat > "$STAGE/$NAME/INSTALL.md" <<'NOTE'
# Install

Put `xvdata` (or `xvdata.exe` on Windows) somewhere on your PATH.

## Shell completion (optional)

Generated for this exact binary; all of them call the hidden `xvdata __complete` command,
so they stay in sync with the real command table.

- **bash**: copy `completions/xvdata.bash` to `~/.local/share/bash-completion/completions/xvdata`
  (or `source` it from `~/.bashrc`)
- **zsh**: copy `completions/xvdata.zsh` somewhere in your `$fpath` as `_xvdata`, then restart zsh
- **fish**: copy `completions/xvdata.fish` to `~/.config/fish/completions/`
- **PowerShell**: add `. completions/xvdata.ps1` to your `$PROFILE`

## Verify

    xvdata --version
    xvdata validate --conformance format/conformance   # (inside a source checkout)

Exit codes: 0 success, 2 usage error, 1 data error.
NOTE

mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
mkdir "$STAGE/$NAME/scripts"
cp "$HERE"/tools/*.{py,sh,ps1} "$STAGE/$NAME/scripts/"
if [[ "$TARGET" == *windows* ]]; then
  cp "$RUN" "$STAGE/$NAME/traxis.exe"
else
  cp "$RUN" "$STAGE/$NAME/traxis"
fi
if [[ "$TARGET" == *windows* ]]; then
  (cd "$STAGE" && python -m zipfile -c "$OUT/$NAME.zip" "$NAME")
  echo "$OUT/$NAME.zip"
else
  (cd "$STAGE" && tar -czf "$OUT/$NAME.tar.gz" "$NAME")
  echo "$OUT/$NAME.tar.gz"
fi
