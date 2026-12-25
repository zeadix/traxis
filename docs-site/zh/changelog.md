---
title: 更新日志
outline: [2, 3]
---

::: info
这一页暂时只有英文版。
:::

All notable changes to traxis are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html) and the format-compatibility promise in
[docs/versioning.md](/zh/reference/versioning).

## [Unreleased]

## [0.2.2] - 2026-12-26

### 中文

本版应用内更新已签名。Windows 可能提示未知发布者，macOS 可能因未经 Apple 公证而阻止打开。

- 在 3D 面板的「模型与设备」中预览和替换模型。可选录制自带模型、15 款内置模型、已安装的扩展或本次会话的本地静态 GLB。
- 为设备绑定 TF 坐标系或位姿话题，也可单独替换场景实体。11 个可选模型资源包提供 12 款造型，安装后可离线使用。布局会保存资源版本、变换与关节映射。
- 「3D 外观」默认折叠，点击标题可展开。修复暂停或继续向前播放时画面短暂退回旧关键帧的问题。

### English

In-app updates are signed. Windows may show an unknown publisher. macOS may block this build because it is not notarized.

- Preview and replace models in the 3D panel. Choose a recorded model, one of 15 built-in models, an installed extension or a local static GLB for this session.
- Bind devices to TF frames or pose topics, or replace an individual scene entity. Eleven optional packs add 12 models for offline use. Layouts retain pack versions, transforms and joint mappings.
- 3D appearance settings start collapsed. Fixed a brief jump to an earlier keyframe when pausing or resuming forward playback.

[Downloads](https://traxis.zeadix.com/en/download/) · [下载](https://traxis.zeadix.com/zh/download/)

## [0.2.1] - 2026-12-25

### 中文

本版应用内更新已签名。Windows 可能提示未知发布者，macOS 可能因未经 Apple 公证而阻止打开。

- 在启动页右下角点击「关于 traxis」，或点击工作区右上角的版本号。现在可以查看作者、复制联系邮箱、访问官网和源码、反馈问题，离线也能查看 MIT 协议全文。
- 「工具」菜单重新分组，数据连接、截图与录屏、扩展更容易找到。软件设置统一从右上角的齿轮打开。
- 切换数据源时保留项目身份信息，直接打开内置信号示例时无需请求在线目录。

### English

In-app updates are signed. Windows may show an unknown publisher. macOS may block this build because it is not notarized.

- Open About traxis from the start page or click the version in the workspace. Find the author, copy the contact email, open the website or repository, report issues and read the MIT License offline.
- Tools groups data connections, screen capture and extensions. Open settings from the gear at the top right.
- Switching sources preserves project identity. Direct links to built-in signal demos work without requesting the online catalog.

[Downloads](https://traxis.zeadix.com/en/download/) · [下载](https://traxis.zeadix.com/zh/download/)

## [0.2.0] - 2026-12-25

[Download Traxis for Windows, macOS and Linux](https://traxis.zeadix.com/en/download/).

Windows may show an unknown publisher. macOS builds are not notarized and may be blocked. Desktop updates use a separate signature verified inside Traxis.

### Added

- Signed desktop upgrades for stable and beta releases, a multilingual download center and standalone conversion and transfer scripts.
- Linux device recording with ROS 1, ROS 2 and WebSocket sources, time and size limits, event buffers, journal recovery and authenticated remote controls.

- **XVP format v2** — a recording format for robotics: directory packages and single-file
  `.xvp` bundles that contain each other byte-for-byte, per-track packs with block and GOP-level
  random access, a global frame table, and sidecars (annotations, layouts, robot models) that
  travel with the package. See [docs/format-spec.md](/zh/reference/format).
- **Converter** — `xvdata convert` and `xvdata convert-batch` turn MCAP, ROS 1 bags and ROS 2
  `.db3` recordings into XVP. Compressed images stay as they are by default; `--video` transcodes
  camera topics into HEVC or H.264 video tracks through ffmpeg, with rate profiles
  (`--profile archival|standard|bandwidth|tiny`), `--max-width` and `--gop`. Numeric paths, field
  summaries, recommended panel types and scene bounds are precomputed during conversion so a
  package opens with a complete workspace.
- **CLI** — `serve` (HTTP with byte-range support and precompressed indexes), `validate`, `inspect`,
  `export` (CSV / JSONL), `sidecar`, `precompress`.
- **CLI shell** — `xvdata --version` / `--help`, `xvdata <command> --help` for every command,
  `xvdata completion bash|zsh|fish|powershell`, and fixed exit codes: 0 success, 2 usage error,
  1 data error (they used to be 1 for everything).
- **Format conformance vectors** — 22 small packages under `format/conformance/` that a reader must
  decode to a recorded summary, or refuse for a recorded reason. Run them with
  `xvdata validate --conformance format/conformance`; see [the versioning policy](/zh/reference/versioning)
  for what a version number and a format generation promise.
- **Desktop workspace** — panel types: video (WebCodecs + WebGPU), 3D scene (ROS messages, point clouds,
  TF tree, glTF models, measurement), image, plot, raw bytes, table, log, gauge, diagnostics,
  state machine, trajectory and query. A dockable two-level layout with undo / redo, copy / paste,
  named layouts, templates and shareable `?layout=` links. Annotations with an offline HTML review
  report, side-by-side package comparison, persistent caching for offline use, a command palette,
  Chinese and English interfaces and six visual themes.
- **Playback on weak networks** — adaptive prefetch windows, playback-head gating that keeps time
  and picture aligned when bandwidth is short, keyframe-only scrubbing above 4×, and fetch failures
  presented as cause, suggestion and a retry.
- **Desktop app** — Tauri shell for Windows, macOS and Linux. It starts on a welcome page and opens
  folder packages, single-file `.xvp` bundles, and recordings (`.mcap`, ROS 1 `.bag`, ROS 2 `.db3`),
  which are converted natively into a folder package next to the recording and reused on later opens.
  Recordings and packages can be dropped onto the window, and double-clicking an associated file
  opens it (Linux registers the file types for the current user on first launch). Batch conversion
  accepts the three recording formats; video transcoding needs ffmpeg, which the installer does not
  bundle — set the path in the panel, pass `--ffmpeg`, or set `XV_FFMPEG`.
- **Desktop releases** — Windows EXE, MSI and portable ZIP, macOS DMG and portable ZIP, Linux DEB, RPM and AppImage. The desktop updater verifies signatures before installation.
- **Documentation site** — `docs-site/` (VitePress): English by default and Chinese as a second
  language. Guides for the quick start, concepts, the desktop app, self-hosting, live connections,
  embedding, performance, migrating from other tools and troubleshooting. The command-line reference
  is generated from the CLI's command table and the extension API from the interface comments, so
  neither can drift from the code; the format specification is published in both languages.
- **Live connections** — rosbridge and Foxglove WebSocket sources.

### Security

- Dependencies with published advisories were updated (they were found by the `cargo deny` gate):
  - `ruzstd` 0.9.0 → 0.9.1 (RUSTSEC-2026-0344): a crafted zstd block under 128 KB could make the
    decoder allocate gigabytes of memory. This is the pure-Rust decoder used for compressed
    blocks in the browser build and for zstd-compressed MCAP chunks.
  - `zstd` 0.13.3 → 0.13.6 with `zstd-safe` 7.4.2 and `zstd-sys` 2.2.0 (RUSTSEC-2026-0391, -0398,
    -0403, -0410): context reuse across streams, out-of-range seek lengths, uninitialized memory on
    a failed legacy frame.
  - `rusqlite` 0.31 → 0.43 (RUSTSEC-2026-0459, CVE-2026-119375): the bundled SQLite is now 3.54 or
    later. A crafted `.db3` with a sibling `-wal` file could make queries return stale process memory.
  - `url` 2.5.8 → 2.5.9 (RUSTSEC-2026-0592), pulled in by the desktop shell.
- The desktop shell now sets a Content Security Policy (it was `null`): only the app's own scripts
  and WebAssembly can run. `pnpm check:csp` runs the viewer's browser tests against a production
  build served with that policy. The shell no longer loads remote extension scripts on the desktop.
- The desktop shell's IPC surface was narrowed: package bytes can only be read for packages the app
  has opened, relative paths inside a folder package cannot escape it, and reads are binary and
  capped at 64 MB per call. Four unused native video commands were removed.
- `vite build` copies only the public samples into `dist/`. Local recordings kept in `public/` for
  development were previously copied into the build output as well; `pnpm check:dist` (part of
  `pnpm build`) fails if one is.

### Changed

- The viewer, desktop app, website and guides now share the **traxis** name and crossing
  paths logo. Existing `xvdata` commands, SDK package names, embedded viewer messages and
  XVP recordings continue to work.
- `xvdata convert-batch` converts ROS 1 `.bag` and ROS 2 `.db3` recordings as well as `.mcap`, like
  `convert` and the desktop app's batch panel. It used to pick up `.mcap` files only.
- `xvdata convert` and `xvdata convert-batch` take `--ffmpeg <path>`; the environment variable
  `XV_FFMPEG` does the same for every entry point (default: `ffmpeg` on `PATH`).
- A conversion that asked for video tracks fails when ffmpeg cannot be started. It used to print a
  warning on stderr, keep the camera topics as compressed images and report success, which the
  desktop app never showed.
- CLI packages ship generated completions for bash, zsh, fish and PowerShell alongside the binary.
