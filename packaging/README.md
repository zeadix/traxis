# Packaging and releases

## Local builds

Start in the repository root with stable Rust, Node 22.18+, pnpm 10 and `pnpm install --frozen-lockfile`. The desktop build needs the Tauri 2 CLI and platform SDKs. Linux dependencies are in [the workflow](../.github/workflows/release.yml). Windows CLI packaging uses Git Bash and Python 3. The SDK uses maturin.

| Command | Output |
| --- | --- |
| `pnpm package:desktop` | Native installers under target/release/bundle |
| `pnpm package:cli` | Archive containing xvdata, its traxis alias, scripts and completions |
| `pnpm package:agent` | Linux DEB and tar.gz with recorder, systemd unit and instructions |
| `pnpm package:sdk` | Python wheel for the current interpreter |
| `pnpm package:verify` | Version, updater index and extracted CLI smoke checks |
| `pnpm package` | Same as package:desktop |

Archives go under target/packages. CARGO_TARGET_DIR overrides target. For a single desktop format use `pnpm package:desktop --bundles deb`. A local installer without a configured key and release source reports that updates are unavailable.

The CLI, Agent and web archives include the [MIT license](../LICENSE) and [third-party notices](../NOTICE).

## Release matrix

| Target | Artifacts |
| --- | --- |
| Linux x86_64 and ARM64 | Desktop DEB, RPM and AppImage, Agent DEB and tar.gz, GNU CLI tar.gz |
| Linux x86_64 | Additional musl CLI, Python 3.11 wheel, web archive and web image |
| macOS Intel, Apple Silicon, Universal | Desktop DMG and signed app.tar.gz, CLI tar.gz for each native CPU |
| Windows x64 | MSI, NSIS EXE and CLI ZIP |
| Windows ARM64 | NSIS EXE |

The official release includes desktop builds only. Windows offers NSIS EXE, x64 MSI and portable ZIP. macOS offers DMG and portable ZIP for Apple Silicon, Intel and Universal. Linux offers DEB, RPM and portable AppImage for x64 and ARM64. The macOS app.tar.gz archives are for the updater. The CLI, recorder and SDK can be built separately from source.

A release contains 20 desktop files, 12 updater signatures, latest.json and SHA256SUMS. No container registry or separate browser deployment is required. The embedded UI is compiled once and tested against public samples. The publisher verifies all 34 files before activating the update channel.

## Signing and distribution

1. Keep the permanent bundle identifier com.zeadix.traxis and official repository zeadix/traxis. Keep package, desktop, web and changelog versions aligned. Run `node packaging/check-version.mjs 0.2.0` with the intended version. Replace the unpublished changelog heading with the release date.
2. Create a signing pair once using `cargo tauri signer generate -w <private-path-outside-checkout>`. Back up the private key securely. Set repository variable TRAXIS_UPDATER_PUBLIC_KEY to the encoded public file contents. Store the private file contents and password in TAURI_SIGNING_PRIVATE_KEY and TAURI_SIGNING_PRIVATE_KEY_PASSWORD secrets. Builds use the repository that runs the release job as TRAXIS_REPOSITORY. Local signed builds can specify the same environment variables or override endpoints with TRAXIS_UPDATE_URL and TRAXIS_BETA_URL, both HTTPS. Keep a stable key across releases.
3. Provide the Apple secrets APPLE_CERTIFICATE (base64 PKCS#12), APPLE_CERTIFICATE_PASSWORD, APPLE_SIGNING_IDENTITY, APPLE_ID, APPLE_PASSWORD and APPLE_TEAM_ID for signing and notarization. Provide WINDOWS_CERTIFICATE (base64 PFX) and WINDOWS_CERTIFICATE_PASSWORD for Authenticode. A tagged release fails if required credentials are missing.
4. A blank manual dispatch only builds and tests. To recover a draft, supply its immutable tag and the IDs of earlier release runs. Only successful desktop jobs from verified runs can be reused. Pushing an authorized `vX.Y.Z` tag prepares a draft. Publication requires all jobs, complete updater coverage and verification of every updater signature against the public key. SHA256SUMS includes the release index. The macOS updater consumes the compressed app. Other targets match both CPU and installation format. The web container uses the version tag, plus latest for stable releases.
5. Set XV_RELEASE_MANUAL_APPROVAL=true to keep a draft after checks. Complete [platform acceptance](../docs/desktop-release-checklist.md) before publishing manually. Manual approval also leaves the web image unpublished. Stable clients use releases/latest/download/latest.json. The automatic prerelease path also copies latest.json to the traxis-beta prerelease. For manual Beta promotion, publish the versioned prerelease first and then replace only latest.json on the separate traxis-beta release.
6. Configure the [Pages download center](https://github.com/zeadix/traxis-website) with the same public repository. No private credentials belong in the website.

## Acceptance commands

```bash
export TRAXIS_WRITER="$PWD/target/release/xvp-agent" TRAXIS_CLI="$PWD/target/release/xvdata"
python3 packaging/test_products.py -v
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
