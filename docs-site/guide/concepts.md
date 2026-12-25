# Concepts

## The package

Converting a recording produces an **XVP package**. It comes in two physical shapes that hold the same bytes:

| Shape | What it is | Use it for |
| --- | --- | --- |
| Folder package | A directory: `index.bin`, `manifest.json`, `tracks/*.bin`, optional `dicts/` and sidecar files | Object storage, CDNs, `xvdata serve`, local disks |
| Single-file bundle | One `.xvp` file: a zip container whose entries are stored uncompressed | Handing a recording around as one file; opened remotely by reading its zip directory with byte ranges |

A folder package looks like this:

```
out/
├── index.bin      # the index: every track, block, group of pictures and frame
├── manifest.json  # written last; its presence means the package is complete
└── tracks/
    └── track-000-pack-00000.bin   # the data, one or more packs per track
```

The index is small enough to download in one piece, and it holds all the addressing information. That is the core idea of the format: the viewer downloads the index once, then fetches exactly the blocks it is about to display. Compression is applied to the smallest independent unit, never to a whole file.

The [format specification](/reference/format) defines every byte. Packages are deterministic: the same input and the same options produce byte-identical output.

## Tracks, blocks, groups of pictures

Channels (a channel is a topic) are grouped into **tracks** by their kind:

| Kind | Holds |
| --- | --- |
| `state` | Low-rate messages: poses, diagnostics, logs, and everything that is neither video, image nor point cloud |
| `midrate` | Medium-rate numeric data |
| `pointcloud` | Point clouds |
| `image` | Images |
| `video` | Camera topics transcoded into HEVC or H.264 |

A track is a sequence of **blocks** of roughly half a second. For video tracks a block is also one **group of pictures** (GOP): it starts with a keyframe, so seeking to any time means fetching one block. A global frame table maps every frame to its position.

## Channels and schemas

The converter keeps the message definitions it meets: ROS 1 and ROS 2 message definitions, Protobuf schemas such as `foxglove.SceneUpdate`, and JSON. The viewer decodes messages from them, so a package needs no ROS installation to be read.

## Time

All timestamps are nanoseconds, as recorded. When you pass a time on the command line (`xvdata export --t0`) or through the embedding API, it is an absolute nanosecond value. The viewer's `?t=` address parameter is the exception: it counts seconds from the start of the package.

## What is computed during conversion

The converter does more than copy data. For each channel it records up to 32 numeric paths into the messages, the minimum and maximum of each with about a hundred samples, a recommended panel type and, for scene updates, the bounding box of the scene. A package therefore opens with a laid-out workspace and plots that can draw an overview before any block is downloaded.

## How the viewer loads data

- The index is read first; it is the only file every viewer needs.
- A track's packs are fetched when a panel bound to that track is open. Closed panels download nothing.
- Over HTTP the viewer asks for blocks, or for whole groups of pictures, by byte range. If the server ignores `Range`, it falls back to downloading whole packs and says so in the status bar.
- `xvdata precompress` adds a `.gz` neighbour to each index. Servers send it to requests without a `Range` header, which makes opening a package cheaper on slow links.

[Performance](/guide/performance) goes into the playback side of this.

## Video tracks

`xvdata convert --video` turns camera topics into video tracks through ffmpeg, which is not bundled with traxis.

| Input | Without `--video` | With `--video` |
| --- | --- | --- |
| Raw images (`sensor_msgs/Image`, `foxglove.RawImage`) above a bitrate threshold | Kept as images in an image track | Encoded into a video track |
| Compressed images (JPEG and PNG) | Kept as they are | Kept as they are, unless `--jpeg-policy transcode` decodes and re-encodes them into the video track |

A **profile** sets the starting point; explicit options override it.

| Profile | Quality (CRF) | Encoder preset | Maximum width | Aim |
| --- | --- | --- | --- | --- |
| `archival` | 18 | `slow` | none | Keep as much as possible |
| `standard` (default) | 24 | `medium` | none | General use |
| `bandwidth` | 26 | `medium` | 640 px | Viewing over a slow link |
| `tiny` | 28 | `fast` | 480 px | Very slow links or small screens |

`--gop` sets the seconds between keyframes (default 2). Shorter groups make seeking sharper and files larger.

If ffmpeg cannot be started, a conversion that asked for video fails and says how to point at the executable: `--ffmpeg <path>`, or the `XV_FFMPEG` environment variable, or the path field in the desktop app's batch conversion panel.

## Sidecars

Three small files can travel with a package. In a folder package they sit next to `index.bin`; in a single-file bundle they are entries with the same name.

| File | Content | What the viewer does with it |
| --- | --- | --- |
| `annotations.json` | Review annotations | Reads it when the package opens; writes it back when the package is a local folder |
| `layout.json` | A workspace layout | The package's default layout |
| `robot.urdf` | A robot model | The model layer of the 3D scene |

`xvdata sidecar <pkg.xvp> list | get | set | rm` manages them in a single-file bundle. It rewrites only the end of the file, so it works on bundles of any size.

## Layouts

A layout is the arrangement of windows and panels, including which channel each panel is bound to. They are resolved in this order:

1. `?layout=` in the address: a link someone shared, or a URL to a layout file.
2. The layout saved in the browser for this package.
3. `layout.json` inside the package.
4. A default layout built from the package's channels.

Named layouts and layout templates are managed in **Window → Layouts**. Changes to the layout can be undone and redone (<kbd>Ctrl</kbd><kbd>Z</kbd>), and panels can be copied and pasted.

## Panels and windows

Panels live in the workspace and can be opened several times, each bound to its own channel.

| Panel | Shows |
| --- | --- |
| Video | Video tracks decoded with WebCodecs and drawn with WebGPU, WebGL2 or Canvas 2D |
| 3D scene | Scene updates in all primitive types, the TF tree, point clouds, URDF and glTF models, measurement; ROS marker, laser scan, path and occupancy grid messages |
| Image | Compressed and raw images, fit or 1:1, with annotation boxes and 3D elements projected through a camera model |
| Plot | Several curves, shared or separate Y axes, a cursor, filter expressions |
| Raw, Table | Raw bytes and a decoded tree of a message |
| Log | Log messages with level and keyword filters |
| Gauge | Values as gauges and indicator lights |
| Diagnostics | Diagnostic statuses aggregated by level |
| State machine | State segments over time |
| Trajectory | The path drawn over a map, with laser scans and occupancy grids |
| Query | Messages that match a filter expression, with CSV and JSONL export |

Use **Window → Panels** to search for a panel. Drag it to split the workspace or stack tabs. Settings, layouts and topics have their own dock windows. See the [panel tutorials](/guide/learn) for data binding and workbench tools.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| <kbd>Space</kbd> | Play or pause |
| <kbd>←</kbd> / <kbd>→</kbd> | Step one frame; hold <kbd>Shift</kbd> for ten |
| <kbd>Home</kbd> / <kbd>End</kbd> | Jump to the start or the end |
| Wheel on the timeline, drag | Zoom around the pointer, pan |
| <kbd>Alt</kbd> + drag on the timeline | Select an A/B loop interval |
| <kbd>,</kbd> | Open Settings |
| <kbd>Ctrl</kbd><kbd>K</kbd> | Command palette |
| <kbd>Ctrl</kbd><kbd>O</kbd> / <kbd>⌘</kbd><kbd>O</kbd> | Open a local recording |
| <kbd>Alt</kbd><kbd>O</kbd> | Focus the data source |
| <kbd>Ctrl</kbd><kbd>Z</kbd> / <kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>Z</kbd> | Undo or redo a layout change |
| <kbd>Ctrl</kbd><kbd>C</kbd> / <kbd>Ctrl</kbd><kbd>V</kbd> | Copy or paste the focused panel |
| <kbd>?</kbd> | The shortcut list |

## Beyond playback

- **Annotations** mark points and intervals in time, with an optional 3D position, and export to a single HTML file that can be reviewed offline.
- **Compare packages** opens two packages on one timeline, draws their curves together and reports the differences.
- **Variables** hold named values that plot expressions can use.
- **Offline copy** pulls the whole package into the browser's cache so that it opens without a network.
- **[Extensions](/reference/extensions)** add panels, message transforms and 3D layers with a script.
