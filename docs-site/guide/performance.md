# Performance

traxis is built for the case that ordinary players handle badly: a large recording, served from far away, opened on an ordinary laptop. This page explains what it does to stay responsive, what you can tune, and how to find out what is slow.

## The public benchmark

The numbers below come from the reproducible benchmark in `scripts/bench.mjs`, run against the public 30-second sample that ships with the repository, through a shaping proxy that adds 30 ms of round-trip latency and caps the bandwidth. The browser is headless Chromium; the machine was an Intel i7-13650HX laptop running Linux. Cold cache means the viewer was freshly opened for every measurement.

Measured on 2026-12-08 with the public sample `samples/drive` (30 s, four H.264 cameras 640×360 at 15 fps, 6.4 MB), 30 ms latency, cold cache.

| | 5 Mbit/s | 20 Mbit/s | 50 Mbit/s |
| --- | --- | --- | --- |
| Open: first camera frame, p50 / p95 (ms) | 7736 / 7987 | 2326 / 2544 | 1344 / 1361 |
| Open: all four cameras, p50 / p95 (ms) | 8583 / 8631 | 2585 / 2598 | 1522 / 1562 |
| Transferred until all four are showing (median) | 5.05 MB | 5.05 MB | 5.31 MB |
| Seek to any time, picture on target, p50 / p95 (ms) | 91 / 530 | 89 / 228 | 91 / 163 |
| Transferred per seek (median) | 0 KB | 0 KB | 0 KB |
| Play 10 s at 1×: transferred | 0.52 MB | 0.52 MB | 0.52 MB |
| Playhead advanced in those 10 s (s) | 10.27 | 10.27 | 10.3 |
| "Buffering" hints | 0 | 0 | 0 |
| JS heap peak | 50.66 MB | 57.94 MB | 47.69 MB |
| Package data resident, peak | 6.84 MB | 6.84 MB | 6.84 MB |
| Frames per second, median / lowest | 60 / 59.6 | 60 / 59.7 | 60 / 59.8 |

How to read this: at 5 Mbit/s the whole package travels in about 5 MB — the byte-range strategy asks only for what the open panels display. A seek anywhere in the recording shows the right picture within about 90 ms (median) and moves less than a kilobyte, because one group of pictures covers it. Playing ten seconds moves half a megabyte. Reproduce with `node scripts/bench.mjs` (see the script header for the exact procedure).

## What happens when a package opens

1. The index is downloaded in one piece. It is small compared with the data, and `xvdata precompress` makes what travels smaller still.
2. The workspace is laid out from what the converter precomputed: numeric paths, field summaries, recommended panel types and scene bounds. Plots draw an overview from the summaries before any data block arrives.
3. Nothing else is fetched until a panel needs it. A track is loaded when a panel bound to it is open; closed panels download nothing.

## What happens during playback

- **Blocks and groups of pictures, not files.** Over HTTP the viewer asks for the blocks or groups of pictures it is about to display, by byte range. Seeking into a video track is one request for one group of pictures, because every group starts with a keyframe.
- **Adaptive prefetch.** The viewer keeps a window of data ahead of the playhead. The window grows with the playback speed, from 4 to 20 seconds of media time, under a byte budget that is shared between the open video tracks. It is re-evaluated several times a second, so a request that had to yield to a more urgent one is picked up again.
- **The playhead waits for the picture.** When bandwidth is short, playback slows down for a moment instead of letting time run ahead of the video. Time and picture stay aligned.
- **Keyframe-only scrubbing.** Above 4× speed, and while scrubbing in pause, video panels decode keyframes only. Full frames come back when playback settles.
- **Video scheduling.** A web worker can prepare packets. Panels drive WebCodecs and canvas presentation. Historical plots wait up to 1.5 seconds for visible cameras to present their first frames.
- **Fetch failures are reported** with a cause and a suggestion, and a retry, not as a frozen picture.

## What you can tune

### When converting

| Option | Effect |
| --- | --- |
| `--video` | Camera topics become video tracks instead of thousands of image messages. This is the largest saving for driving data. |
| `--profile bandwidth` or `tiny` | Lower quality and a maximum width, for viewing over a slow link. |
| `--codec avc` | H.264 decodes on more machines than HEVC; see below. |
| `--gop <seconds>` | Shorter groups make seeking sharper and files larger. The default is 2. |
| `--max-width <pixels>` | Scale large frames down. 4K camera topics become far cheaper to decode at 1920 wide. |

### When deploying

- Make sure the server honours `Range` and caches `206` responses; see [Self-hosting](/guide/deploy).
- Run `xvdata precompress` on the package directory before uploading it.
- Keep packages close to their viewers: a CDN in front changes more than any option.

### In the viewer

Open **Tools → Render monitor** to compare the active backends and update rates of panels and individual camera feeds. Pause playback to inspect fallback reasons. CPU submission time includes synchronous processing on the main thread. GPU timing covers the drawing pass only. A dash means no measurement is available. WebCodecs identifies the decoding API. The browser does not reliably report whether a hardware decoder is active.

Use **Frame rendering** in the image, video or camera wall settings to choose Automatic, Prefer WebGPU, Prefer WebGL2 or Canvas 2D only. Automatic keeps plain images on the browser’s native image path. Single images with projections, annotations or heat maps can use GPU drawing. A detected software adapter switches the image to Canvas 2D. Dense annotations and projected wireframes use a separate batch renderer shown in the monitor. Switching canvases during a single-camera WebM recording finishes and saves that clip.

WebGL2 turns off multisample antialiasing by default when it detects software rendering. Edges may look jagged. Use the URL parameter `msaa=on` to request antialiasing or `msaa=off` to disable it. This leaves video resolution unchanged.

- Close panels you are not looking at. Their tracks stop downloading.
- On a low-memory device, `?videoBudgetMB=<n>` lowers the budget for lazily loaded pages.

## HEVC or H.264

HEVC is the default because it gives much smaller tracks. Whether a browser can decode it depends on the browser and on the machine's hardware decoders. H.264 (`--codec avc`) is the safe choice when you do not control the viewer's browser. When a video track cannot be decoded, the video panel says so over the picture instead of failing quietly.

## Finding out what is slow

- **The viewer tells you.** Open the browser's console: every frame that takes longer than 120 ms is reported as a warning from `[traxis]`, followed by the four hot spots that took the most time in the two seconds before it (video decoding, image decoding, the 3D scene, message reads).
- **Simulate a slow link.** `xvdata serve <dir> --delay-ms 80 --bandwidth 2000` adds latency and caps the bandwidth at 2 MB/s, which shows how the viewer behaves on a weak network without having one.
- **Check the server first.** The status bar says when the server ignores `Range` or when a CDN compresses package files; both cost far more than anything the viewer does.
