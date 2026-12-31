#!/usr/bin/env bash
# Exercise the production signer on a copy under a throwaway trust root.
set -euo pipefail
umask 077
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD TAURI_SIGNING_PRIVATE_KEY_PATH
mkdir "$stage/dist"
version=$(node -p "require('./apps/web/package.json').version")
file="$stage/dist/traxis-desktop-linux-x86_64-$version.deb"
cp "${1:?pass a Linux x64 desktop DEB}" "$file"
pnpm exec tauri signer generate --ci -p '' -w "$stage/test.key" >/dev/null
pnpm exec tauri signer sign -f "$stage/test.key" -p '' "$file" >/dev/null
export TRAXIS_UPDATER_PUBLIC_KEY="$(cat "$stage/test.key.pub")"
node --input-type=module - "$stage/dist" "$version" <<'JS'
import {manifest} from './packaging/manifest.mjs';
import {writeFileSync} from 'node:fs';
const [dir,version]=process.argv.slice(2);
writeFileSync(dir+'/latest.json',JSON.stringify(await manifest(dir,'example/traxis',version,'test')));
JS
verify() {
  cargo run --locked --quiet -p xv-cli --example verify-update -- "$stage/dist"
}
if [[ ${TRAXIS_UPDATE_DRILL:-0} == 1 ]]; then
  node apps/desktop/scripts/update-drill.mjs "$stage/dist" "${2:-}"
else
  verify
fi
printf 'changed' >> "$file"
if verify >"$stage/verify.log" 2>&1; then
  echo "Changed package was accepted" >&2
  exit 1
fi
echo "OK changed package refused"
