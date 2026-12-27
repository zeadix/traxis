#!/usr/bin/env bash
# Run the same six Linux desktop checks before a version tag exists.
set -euo pipefail
cd "$(dirname "$0")/.."
export TRAXIS_DISTRIBUTION=1
export VITE_SAMPLE_CATALOG_URL=https://traxis.zeadix.com/samples/catalog.json
export VITE_TRAXIS_REPOSITORY=zeadix/traxis
export TRAXIS_UPDATE_URL=https://traxis.zeadix.com/updates/latest.json
pnpm --dir apps/web build
# Enable the production URL protocol. A plain cargo build waits for the dev server.
cargo build --locked --release -p xv-desktop --features tauri/custom-protocol
xvfb-run -a bash apps/desktop/scripts/smoke.sh "${CARGO_TARGET_DIR:-$PWD/target}/release/xvdata-desktop"
