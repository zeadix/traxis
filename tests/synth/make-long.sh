#!/usr/bin/env bash
# 公开的长录制样例 drive-long-1h：不入库，本机或夜间档现做（一两分钟）。
#
#   tests/synth/make-long.sh [输出目录]        # 默认 apps/web/.dev-samples/drive-long-1h（开发服务器按 /drive-long-1h 提供）
#
# 底包是合成录制的一个相机，画面加了时间噪声：码率约 1.7 MB/s，和真实行车录像一个量级
# （测试图太光滑，转出来每秒才几十 KB，长回放测试压不到视频内存预算）。再用 xv-format 的
# synth_long 在索引层重复 120 份：逻辑时长 1 小时，pack 是硬链接，磁盘只占一份底包。
# 需要 python（rosbags、mcap、numpy）、ffmpeg、cargo。
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
OUT=${1:-$ROOT/apps/web/.dev-samples/drive-long-1h}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

python3 "$ROOT/tests/synth/gen_drive.py" "$WORK/drive-noise.mcap" --seconds 30 --cameras 1 --camera-noise 60
cargo run -q --manifest-path "$ROOT/Cargo.toml" -p xv-cli -- convert "$WORK/drive-noise.mcap" -o "$WORK/base" --video --codec avc
cargo run -q --manifest-path "$ROOT/Cargo.toml" -p xv-format --example synth_long -- "$WORK/base" "$OUT" 120
du -sh "$OUT" | awk '{print "长录制样例：" $2 "（磁盘 " $1 "）"}'
