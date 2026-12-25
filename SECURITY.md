# Security policy

## Supported versions

traxis is pre-1.0 and moves quickly. Security fixes go into the next release from `main`; there
are no backported maintenance branches yet. Always run the newest release.

| Version            | Supported          |
| ------------------ | ------------------ |
| latest release     | :white_check_mark: |
| older releases     | :x:                |

## Reporting a vulnerability

Please **do not** open a public issue for a security problem.

Use GitHub's private vulnerability reporting (the **Security** tab of the repository, then
**Report a vulnerability**). If that is unavailable, contact a maintainer listed in
[MAINTAINERS.md](MAINTAINERS.md) directly. You can expect an initial reply within a few days;
if a fix is warranted it ships in the next release and the reporter is credited in the release
notes unless they prefer otherwise.

Safe harbour: we welcome good-faith research. Do not access, exfiltrate or retain anyone's data,
and stop and report if you encounter real recordings that are not yours.

## What is in scope

traxis parses untrusted inputs by design — recordings people exchange, packages downloaded from
a server, live ROS connections. Reports that count include:

- **File format and decoders** (`crates/xv-format`, `xv-bundle`, `xv-mcap`, `xv-rosmsg`, `xv-convert`,
  `xv-io`, `xv-wasm`): memory-safety issues in `unsafe` code or C dependencies (zstd, SQLite),
  panics on crafted input that take down `xvdata serve` or a long conversion, unbounded memory or
  disk use, decompression bombs in MCAP chunks or compressed blocks.
- **Network-facing code** (`xvdata serve`, the live WebSocket clients, the web viewer's fetch
  layer): request smuggling, header injection, cross-origin data leaks, XSS through package or
  layout metadata, the `?pkg=` / `?layout=` URL parameters.
- **Desktop app (`apps/desktop`):** the Tauri IPC surface in `apps/desktop/src-tauri/src/main.rs`,
  file-association and drag-and-drop handling.

Out of scope: self-inflicted configuration (serving a directory you did not mean to share),
issues in the user's own ffmpeg build, and anything requiring physical access to an unlocked
machine.

## Hardening notes for deployments

- `xvdata serve` sends permissive CORS headers and no authentication. It is meant for local or
  trusted-network use; put it behind your own authentication and TLS when exposing it further,
  or host packages as static files on your infrastructure (see `deploy/`).
- The web viewer requests the package URL you give it, the basemap tiles a trajectory panel is
  configured to use, and the live endpoints (rosbridge, Foxglove WebSocket) you open yourself.
  The viewer may also fetch extension packages and registry metadata.
- **Tools → Extensions** installs API 3 `.xvext` packages. Plugins run in sandboxed iframes
  and request access through the host. Review the package source, requested permissions and
  network destinations. A plugin with both data and network access could transmit recording
  contents. A registry digest checks package contents against that registry's entry.
- Conversions invoke `ffmpeg` as a child process (no shell) and pass it file paths and codec
  options. Keep your ffmpeg build up to date.
