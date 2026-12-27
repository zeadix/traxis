#!/usr/bin/env bash
set -euo pipefail
bin=${1:?writer}; version=${2:?version}; arch=${3:?architecture}; out=${4:?out}
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$out"
name="traxis-agent-$version-linux-$arch"
root="$stage/opt/traxis-agent"
mkdir -p "$root" "$stage/DEBIAN" "$stage/lib/systemd/system"
cp tools/agent/*.py tools/agent/traxis-agent tools/agent/traxis-service "$root/"
cp "$bin" "$root/xvp-agent"
cp LICENSE NOTICE crates/xvp-agent/README.md "$root/"
cp packaging/traxis-agent.service "$stage/lib/systemd/system/"
cp packaging/traxis-agent.service "$root/"
chmod +x "$root/traxis-agent" "$root/xvp-agent" "$root/traxis-service"
tar czf "$out/$name.tar.gz" -C "$stage/opt" traxis-agent
case "$arch" in x86_64) deb=amd64;; aarch64) deb=arm64;; *) exit 2;; esac
cat > "$stage/DEBIAN/control" <<EOF
Package: traxis-agent
Version: $version
Architecture: $deb
Maintainer: traxis contributors
Depends: python3 (>= 3.8)
Description: traxis ROS recorder and XVP streaming service
EOF
mkdir -p "$stage/usr/bin"
ln -s /opt/traxis-agent/traxis-agent "$stage/usr/bin/traxis-agent"
dpkg-deb --root-owner-group --build "$stage" "$out/$name.deb"
