---
title: 更新日志
outline: [2, 3]
---

All notable changes to traxis are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html) and the format-compatibility promise in
[docs/versioning.md](/zh/reference/versioning).

## [Unreleased]

## [0.3.4] - 2026-12-31

### 中文

- 新增驾驶模式、智驾功能、智能泊车、驾驶模式时间轴和接管与异常事件五个面板。点击模式区间或接管事件即可回到对应时刻，对照 3D 场景和方向盘。
- 支持识别部分 Autoware 和 Apollo 消息。可自行指定话题、字段路径和枚举值，并通过 JSON 在录制之间复用映射。
- 新增自动泊车、记忆泊车、高速领航、城市领航和接管复盘五个工程，共十套布局。车辆、机器人、飞行器和船舶示例按设备展示方向盘、关节、摇杆或舵角等仪表。
- 打开示例时左侧优先显示功能面板。空工作区可同时浏览功能面板和布局。更新多语言教程及英文界面截图。
- 从 0.3.4 起，macOS 仅提供 Intel x64 安装包、免安装包和更新，停止发布 Apple 芯片原生版（ARM64）和 Universal 版。Windows 和 Linux 继续提供 x64 与 ARM64 版本。

### English

- Review driving modes, assistance functions and parking in five new panels. Select a time span on the driving timeline or a takeover in the incident list to inspect the steering wheel and 3D scene at that instant.
- Recognize selected Autoware and Apollo messages automatically. Map custom topics, field paths and enum values, then export a JSON profile to reuse across recordings.
- Explore five new projects and ten layouts covering automatic parking, memory parking, highway and urban navigation assistance, and driver takeovers. Vehicle, robot, aircraft and marine examples now show the appropriate steering, joint, stick or rudder instruments.
- Examples open with Panels selected on the left. Blank workspaces show Panels and Layouts together. Updated the multilingual tutorials and English workbench screenshots.
- Starting with 0.3.4, macOS installers, portable builds and updates are available for Intel x64 only. Native Apple silicon (ARM64) and Universal builds are discontinued. Windows and Linux still support both x64 and ARM64.

## [0.3.3] - 2026-12-31

### 中文

- 改进多路相机的首次出画与循环同步，减少九路 1080p30 视频与点云同时播放时的内存占用。新增可在本地生成的九路 30 FPS 相机与 10 Hz 点云示例。
- 优化桌面端 MCAP 转 XVP 时的大图像校验和 ROS 数值摘要，保留原始数据及完整输出校验。
- 语言下拉框移到顶栏明暗切换按钮右侧，窄窗口可通过地球图标打开。

### English

- Improved camera synchronization at startup and across loops, and reduced memory use during nine-camera 1080p30 playback with point clouds. A new local sample generator pairs nine 30 FPS streams with 10 Hz LiDAR.
- Sped up native MCAP to XVP conversion for large images and ROS numeric summaries while preserving the original data and full output verification.
- Moved the language picker next to the light and dark mode switch. Use the globe icon in narrow windows.

## [0.3.2] - 2026-12-30

### 中文

- 启动页提供 42 个示例工程、按功能筛选和 8 项操作练习。可从指南直接跳到行人重获、传感器断采、GPS 恢复等关键时刻。
- 支持四路或九路相机与点云同步回放。移动机器人和机械臂示例新增路径偏差和关节跟踪误差。修复 ROSBridge 压缩图像无法显示的问题。
- 跨图像、地图、曲线和 3D 追踪目标，扫描二进制消息中的目标生命周期。双源对比支持同步视角、字段映射及漏检与误检核对。
- 支持布局版本、独立窗口同步、插件依赖与回滚。私有录制库增加缩略图补生成和跨录制正文检索。导出 MCAP 时可选择保留字段或脱敏受支持的二进制字段。
- 更新包使用 Tauri 签名。Windows 可能提示未知发布者，macOS 可能阻止直接打开。

### English

- Explore 42 projects by feature and try eight hands-on labs. Jump from a guide to a pedestrian reappearing, a sensor outage or a GPS fix.
- Replay four or nine cameras alongside point clouds. Inspect route deviations and joint tracking errors in updated robot recordings. Fixed compressed image playback over ROSBridge.
- Follow objects across images, maps, plots and 3D, and scan their history in binary messages. Compare synchronized 3D views, mapped fields, missed detections and false alarms.
- Manage layout versions, linked windows, extension dependencies and rollbacks. Backfill thumbnails and search message bodies across private recordings. Select fields or redact supported binary fields for MCAP export.
- Updates carry Tauri signatures. Windows may report an unknown publisher and macOS may block launch.

## [0.3.1] - 2026-12-29

### 中文

- 首次启动默认使用 Studio，保留已保存的皮肤选择。
- 启动页新增醒目的「进入空工作区」入口。无需加载数据，左侧即可查看布局列表、功能面板和话题。
- 应用更新使用 Tauri 签名。系统可能提示未知发布者或阻止直接打开。

### English

- Studio is the default skin for new profiles. Saved skin preferences are preserved.
- Open an empty workspace directly from the start page. Layouts, Panels and Topics appear on the left without loading a recording.
- Updates carry Tauri signatures. Windows may report an unknown publisher and macOS may block launch.

## [0.3.0] - 2026-12-28

### 中文

- 多段 XVP 或索引 MCAP 共用时间轴。跨段定位断采、TF 和标定问题，组合条件并导出事件与复盘报告。
- 设备录制新增任务、暂停与续录、分段归档和容量控制。轨道分析与 verify、repair、benchmark 帮助核对和恢复录制。
- 优化单文件首开、断流续读、多路相机循环同步、点云上传和曲线缩放。极限 CPU 竞争下仍可能掉帧。
- 支持本地保留 GLB、目标联动、GPS 恢复点定位、离线示例、派生话题和 Python 视频包读取。加强扩展校验和更新失败后的工作区恢复。

本版保留 Tauri 更新签名，未使用系统发布者签名或 Apple 公证。Windows 可能提示未知发布者，macOS 可能阻止打开。

### English

- Replay compatible XVP segments or indexed MCAP files on one timeline. Search across segments for gaps, TF and calibration issues, combine conditions and export findings.
- Save recorder tasks, pause and resume capture, archive segments and set retention limits. Inspect tracks and use verify, repair and benchmark to check recordings.
- Faster single-file startup, resumable range reads, coordinated camera loops, reusable point-cloud buffers and indexed plot navigation. Heavy CPU contention can still cause dropped frames.
- Keep local GLB models, follow objects and GPS recovery points, cache examples, share derived topics and read video packets in Python. Extension checks and workspace recovery have also improved.

Updates carry Tauri signatures. This release lacks platform code signing and Apple notarization. Windows may show an unknown publisher and macOS may block launch.

## [0.2.4] - 2026-12-27

### 中文

应用内更新使用 Tauri 签名。请查看下载页的系统签名状态。未经系统签名或公证时，Windows 可能提示未知发布者，macOS 可能阻止打开。

- 桌面端打开录制时使用独立缓存，重复打开时校验来源和转换设置，原始目录保持不变。
- 九路相机回放分批读取 H.264 数据，恢复播放时提前解码，改善循环交界处的多路同步。极端负载下仍可能短暂掉帧。
- XVP 单文件支持按需读取与断点续传。优化 MCAP 转换的内存占用、压缩和来源校验，保留更多录制元数据。
- 设备录制支持按相机设置图像策略、帧率和容量预算，增加分段、事件上下文及校验信息。
- 改善密集点云渲染和单文件首开速度。官网可直接打开 34 个示例，五语指南可跳转到对应面板。

### English

In-app updates use Tauri signatures. Check the download page for platform signing status. Windows may report an unknown publisher and macOS may block builds without notarization.

- Desktop recording imports use a separate cache. Traxis checks the source and conversion settings before reuse and leaves the original directory unchanged.
- Staged H.264 reads and decoder warm-up improve nine-camera playback and loop synchronization. Extreme load can still cause brief frame drops.
- Single-file XVP supports range reads and resumable downloads. MCAP conversion preserves more metadata and improves compression, memory use and source verification.
- Configure per-camera recording policies, frame rates and storage budgets. Review segmented recordings with event context and validation results.
- Improved dense point cloud rendering and single-file startup. Open 34 examples in the browser and jump from localized guides to the matching panels.

[Downloads](https://traxis.zeadix.com/en/download/) · [下载](https://traxis.zeadix.com/zh/download/) · [Try online](https://traxis.zeadix.com/app/?lang=en&sample=fusion)

## [0.2.3] - 2026-12-26

Desktop release withheld during Linux verification. The browser workbench was deployed separately.

Linux 验收未通过，桌面版未发布。网页版已独立上线。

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
