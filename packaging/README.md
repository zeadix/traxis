# Packaging and releases

## Local builds

Start in the repository root with stable Rust, Node 22.18+, pnpm 10 and `pnpm install --frozen-lockfile`. This installs the pinned native Tauri CLI. Desktop builds also need platform SDKs. Linux dependencies are in [the workflow](../.github/workflows/release.yml). Windows CLI packaging uses Git Bash and Python 3. The SDK uses maturin.

| Command | Output |
| --- | --- |
| `pnpm package:desktop` | Native installers under target/release/bundle |
| `pnpm package:cli` | Archive containing xvdata, its traxis alias, scripts and completions |
| `pnpm package:agent` | Linux DEB and tar.gz with recorder, systemd unit and instructions |
| `pnpm package:sdk` | Python wheel for the current interpreter |
| `pnpm package:verify` | Version, updater index and extracted CLI smoke checks |
| `pnpm package` | Same as package:desktop |

Archives go under target/packages. CARGO_TARGET_DIR overrides target. For a single desktop format use `pnpm package:desktop --bundles deb`. A local installer without a configured key and release source reports that updates are unavailable.

The CLI, Agent and SDK are local build targets. They are distributed as source in this repository. The CLI and Agent archives include the [MIT license](../LICENSE) and [third-party notices](../NOTICE).

## Release matrix

| Target | Installers | Portable builds | Signed update format |
| --- | --- | --- | --- |
| Linux x86_64 and ARM64 | DEB, RPM | AppImage | DEB, RPM, AppImage |
| macOS Intel, Apple Silicon and Universal | DMG | ZIP with the app bundle | app.tar.gz |
| Windows x64 | NSIS EXE, MSI | ZIP with `xvdata-desktop.exe` | EXE, MSI |
| Windows ARM64 | NSIS EXE | ZIP with `xvdata-desktop.exe` | EXE |

The [download page](https://traxis.zeadix.com/en/download/) offers 17 installer and portable files. Three macOS update archives bring the total to 20 desktop files. The [release workflow](../.github/workflows/release.yml) adds 12 updater signatures, latest.json and SHA256SUMS. The embedded UI is compiled once and tested against public samples. There is no standalone web application or container to deploy.

### macOS build reuse

Full builds run Intel and Apple Silicon jobs in parallel. The Intel job also creates Universal packages from both native executables. It checks the ARM artifact's workflow run, commit, digest and archive contents, then verifies the input architectures and the merged Mach-O with `lipo`. Each installer, portable app and update archive still goes through its own packaging and launch checks.

If the ARM artifact is still unavailable after 60 seconds of polling, the Intel job compiles the missing ARM executable locally. A failed provenance or integrity check stops the job. The temporary artifact is excluded from release downloads and expires after one day. Single-platform builds and partial retries retain the standalone build path. Rust caches are keyed by target.

## Signing and distribution

1. Keep the permanent bundle identifier com.zeadix.traxis and official repository zeadix/traxis. Keep package, desktop, web and changelog versions aligned. Run `node packaging/check-version.mjs 0.2.0` with the intended version. Replace the unpublished changelog heading with the release date.
2. Create a signing pair once using `pnpm exec tauri signer generate -w <private-path-outside-checkout>`. Back up the private key securely. Set repository variable TRAXIS_UPDATER_PUBLIC_KEY to the encoded public file contents. Store the private file contents and password in TAURI_SIGNING_PRIVATE_KEY and TAURI_SIGNING_PRIVATE_KEY_PASSWORD secrets. Builds use the repository that runs the release job as TRAXIS_REPOSITORY. Local signed builds can specify the same environment variables or override endpoints with TRAXIS_UPDATE_URL and TRAXIS_BETA_URL, both HTTPS. Keep a stable key across releases.
3. Provide the Apple secrets APPLE_CERTIFICATE (base64 PKCS#12), APPLE_CERTIFICATE_PASSWORD, APPLE_SIGNING_IDENTITY, APPLE_ID, APPLE_PASSWORD and APPLE_TEAM_ID for signing and notarization. Provide WINDOWS_CERTIFICATE (base64 PFX) and WINDOWS_CERTIFICATE_PASSWORD for Authenticode. System signing is required by default. An explicitly approved exception requires setting `TRAXIS_UNSIGNED_SYSTEM_VERSION` to that exact version for the release. Clear the variable after publication. It retains mandatory updater signing and shows Windows and macOS warnings on the download page.
4. An empty manual dispatch builds and tests without publishing. Pushing an authorized `vX.Y.Z` tag prepares a draft. To recover a draft, provide its immutable tag and the IDs of matching earlier release runs. Only verified, successful desktop jobs can be reused. Publication requires full package coverage and verification of every updater signature with the embedded public key.
5. Set `XV_RELEASE_MANUAL_APPROVAL=true` to keep the release in draft after checks. This also skips R2 publication. Publishing a draft by hand does not activate the update channel. For automatic promotion, resume the verified draft with the approval flag disabled after [platform acceptance](../docs/desktop-release-checklist.md). Prereleases use a separate traxis-beta feed on GitHub.
6. Stable releases use the publisher Worker configured through the repository variable `TRAXIS_PUBLISH_URL` and the secret `TRAXIS_PUBLISH_TOKEN`. The workflow reads back all 34 R2 objects and verifies their SHA-256 digests before switching the [download](https://traxis.zeadix.com/downloads/latest.json) and [updater](https://traxis.zeadix.com/updates/latest.json) feeds together. After public verification it removes only the previous manifest's files from the release bucket. Older versions remain on GitHub.
7. The [website repository](https://github.com/zeadix/traxis-website) deploys independently to Cloudflare Pages on pushes to main. The download page reads the active release at runtime. A desktop release does not require a website rebuild.

## Acceptance commands

```bash
export TRAXIS_WRITER="$PWD/target/release/xvp-agent" TRAXIS_CLI="$PWD/target/release/xvdata"
python3 packaging/test_products.py -v
python3 packaging/test_release_guard.py
python3 packaging/test_capacity_retry.py
python3 packaging/test_mac_slice.py
node --test packaging/release.test.mjs apps/desktop/scripts/acceptance.test.mjs
python3 tests/ros/test-agent-bridges.py     # websockets >= 12
python3 tests/ros/test-agent-ros1.py       # in a ROS 1 Python environment
bash tests/ros/test-agent-ros2.sh           # source ROS 2 first
node packaging/device.test.mjs            # viewer running at http://localhost:5183
bash packaging/test-updater.sh target/release/bundle/deb/*.deb
```

The signing smoke test uses an ephemeral key and deletes its private directory on exit. The desktop bridge test simulates update commands. A real version-to-version upgrade still requires staged, signed releases and a matching OS installation.

## Package managers

The manifests are templates (`*.in`); this repository has no remote yet, so the repository URL is
not baked in.

```
node packaging/update-manifests.mjs X.Y.Z [--repo owner/name] [--winget-publisher Name] [--sums SHA256SUMS]
```

reads `SHA256SUMS` from the release (or a local copy), fills the templates and writes them to
`packaging/generated/` (not committed):

| Where | Files | Notes |
| --- | --- | --- |
| Homebrew tap | `homebrew/xvdata.rb` | installs the released binaries (musl build on Linux, per-arch on macOS); push it to `<owner>/homebrew-tap` |
| AUR | `aur/PKGBUILD` | `xvdata-bin`, static binary; fill in `maintainer` |
| winget | `winget/xvdata.*.yaml` | needs a publisher verified with the winget-pkgs maintainers; `PRODUCT_CODE` of the msi has to be read from the built msi (Tauri derives it from the bundle identifier) |
