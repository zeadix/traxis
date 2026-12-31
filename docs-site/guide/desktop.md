# Desktop app

The desktop app runs on Windows, Intel Macs and Linux. It opens packages and recordings directly from disk and includes a native converter for single recordings and batches.

## Install

Choose a build for your operating system and processor on the [download page](https://traxis.zeadix.com/en/download/).

| Platform | Files |
| --- | --- |
| Windows x64 | NSIS `.exe`, `.msi` and portable `.zip` |
| Windows ARM64 | NSIS `.exe` and portable `.zip` |
| macOS Intel x64 | `.dmg` and portable `.zip` containing the `.app` bundle |
| Linux x64 / ARM64 | `.deb`, `.rpm` and `.AppImage` |

Starting with 0.3.4, macOS downloads and updates are for Intel Macs only. Native Apple silicon (ARM64) and Universal builds are discontinued. On Apple silicon, [open the workbench in your browser](https://traxis.zeadix.com/app/?lang=en).

To try it from source instead, you need a stable Rust toolchain, Node 22, pnpm 10 and — on Linux — the WebKitGTK 4.1 and GTK 3 development packages:

```sh
pnpm install --frozen-lockfile
pnpm --dir apps/web dev        # terminal 1
(cd apps/desktop && pnpm exec tauri dev)   # terminal 2
pnpm package:desktop          # independent production build
```

## Check for updates

Click the version number at the far right of the top bar to open **About & updates**. Choose Stable or Beta. When a release is available, the version number changes to **Update**. Click it to read the release notes. Choose **Later** to close the dialog and keep the update visible. Configured builds check daily and also support a manual check. **Update and restart** downloads the matching installer and verifies its signature. Background downloads still require confirmation to install. Finish recording, conversion and transfer jobs before restarting. If the network or signature check fails, the running version remains installed.

A local build without a public key and release source shows an unavailable message. Upgrade it with a new installer. The installer may request OS permissions.

## Opening data

Open local data from the start page or the **Open** menu in the workspace.

- **Open a file**: a single-file `.xvp` bundle, or a recording (`.mcap`, ROS 1 `.bag`, ROS 2 `.db3`).
- **Open a folder**: a folder package.
- Drop any of these on the window.
- Double-click the file in your file manager. On Linux the app registers the four file types for the current user the first time it starts; on macOS and Windows the installer does it.

On first open, Traxis converts the recording to an XVP folder in the application cache. The original directory stays unchanged. Video transcoding is off by default. Traxis reuses a complete package when the recording contents, format, application version and conversion settings match.

An error is shown if the file is neither a package nor a recording, or if a folder has no `index.bin`.

## Batch conversion

**Tools → Batch convert** converts a directory of recordings in one go, with several files in parallel.

1. Choose the input directory and click **Scan**. Every `.mcap`, `.bag` and `.db3` directly in it is listed; subdirectories are not searched.
2. Choose the output directory. Each recording becomes a package of the same name.
3. Set the options. They are the same as the command line's: video transcoding with profile, codec, quality, preset, maximum width and group of pictures; whether JPEG images are transcoded; how many jobs run at once.
4. Start. Progress, cancellation and resuming are available; recordings that already have a package are skipped unless **overwrite** is ticked.

### ffmpeg

Video transcoding needs ffmpeg, which the installer does not bundle. Tick **Video transcoding** and a path field appears: leave it empty to use the `ffmpeg` on `PATH`, or enter the full path to the executable. The path is remembered.

If ffmpeg cannot be started, every file that needs it fails with a message that says so, and the panel explains how to fix it. Nothing is converted half-way: you either get the video tracks you asked for or an error.

## What is different from the web viewer

- **Extensions**　Install API v3 `.xvext` packages through **Tools → Extensions** on desktop and web. They run in a sandbox. Review the source and permissions before installing.
- **Annotations are kept by the app**, in its local storage; they are not written back into the package's `annotations.json`.
- **No address bar.** Packages come from disk or from the data source window, not from the page address.

## MCP server mode

The desktop app can also serve the same Model Context Protocol tool surface as `xvdata mcp`, with playback control on top: start it as `xvdata-desktop --mcp` (or with the environment variable `XV_MCP=1`) and point your MCP client at the desktop binary. Alongside the read-only tools (open / list_channels / series / query / export_clip / make_layout) it offers five playback tools — `playback_state`, `playback_seek`, `playback_play`, `playback_pause` and `playback_set_speed` — which drive the viewer window through the same embedded-viewer API that an iframe host would use. An AI assistant can therefore ask about a recording, cut a clip, and then step through it in the open window.

## Platform notes

**Linux.** The `.deb` depends on `libwebkit2gtk-4.1-0` and `libgtk-3-0`. The AppImage runs by double-click where FUSE is installed; otherwise extract it with `--appimage-extract` and run the binary inside.

**Windows.** The app needs WebView2. On a machine without it the installer downloads the bootstrap program.

**macOS.** Until the app is signed and notarised, Gatekeeper refuses to open it the first time; allow it in System Settings, under Privacy & Security.
