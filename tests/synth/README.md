# Synthetic recordings

Scripts that generate recordings with no real data in them. Everything that has to be public comes
from here: the sample package the web viewer opens by default, the samples on its welcome page, and
the browser tests that do not depend on a real drive.

## Robot workspaces

The generator builds four self-contained, 16-second XVP recordings named
`amr`, `arm`, `grasp` and `humanoid`. Use Python 3.10 or later with numpy,
rosbags, mcap and Pillow. Run from the repository root.

```sh
cargo build --release -p xv-cli
for id in amr arm; do
  python3 -B tests/synth/gen_robots.py apps/web/.dev-samples/robot-review/samples --only "$id"
done
node tests/synth/check-robots.mjs --review
node scripts/publish-samples.mjs --with-robots --dry-run
cargo test -p xv-cli --test cli export_mcap_interleaves
```

The generator refuses to replace an existing sample. Vite and Vite preview use
the two complete generated directories above instead of the original fixtures.
The pinned archive and standard publication pack remain unchanged. Run
`node tests/synth/check-robots.mjs` without flags to test the baseline.

- **AMR** follows the safe arc around a shelf while the original plan cuts
  towards it. At 4, 6 and 8 seconds, the odometry-to-plan distance is 0, 0.5
  and 0 metres. Compare the navigation panel with `/amr/tracking.deviation_m`.
- **Arm** briefly increases the command lead during the second transfer. At
  12 seconds the lead is 340 ms and shoulder_pan feedback minus target is about
  0.464 rad. The warning threshold is 0.34 rad. At 13 seconds the error returns
  to zero. Inspect `/arm/tracking` or the joint panel.

With the development server running at port 5183:

```sh
node apps/web/e2e/generated/robot-review.mjs
(cd apps/web && APP_URL=http://127.0.0.1:5183 node e2e/offline-samples.mjs --review)
```

For the two review packages only, the viewer and sample publisher share
`apps/web/src/showcase/robotDigests.json`. Review new checksums and assign a new
revision before changing the approved bytes. The four original fixtures
remain pinned by `robot-assets.json` and the fixture archive lock.

## `drive`: a 30 second drive

`gen_drive.py` writes an MCAP file. The camera pictures are ffmpeg's test patterns; every other
topic is computed from time. Keep generated files outside the source tree.
Use the same FFmpeg and Python package versions when comparing digests.

```sh
out=$(mktemp -d)
python3 tests/synth/gen_drive.py "$out/drive.mcap"  # rosbags, mcap, numpy and FFmpeg
xvdata convert "$out/drive.mcap" -o "$out/drive" --video --codec avc
node tests/synth/drive-layout.mjs "$out/drive"
```

| Kind | Topics | Rate |
| --- | --- | --- |
| Cameras | `foxglove.RawImage`, 640x360 yuv420p, `/sensors/cameras/{front,rear,left,right}/raw_image` | 15 Hz |
| Scene | `foxglove.SceneUpdate` (JSON): objects, lane lines, planned trajectory, primitives | 10 / 1 / 10 / 2 Hz |
| TF | `foxglove.FrameTransform` (JSON): `/tf`, `/tf_static` | 10 / 0.1 Hz |
| Logs | JSON `/system/logs`, `foxglove.Log` on `/system/events`, `rcl_interfaces/msg/Log` on `/rosout` | 5 / 1 / 2 Hz |
| Numbers | JSON: vehicle state, wheels, power, localization, trajectory, perception, IMU, health, brake, config | 1–50 Hz |
| ROS 2 | CDR: Odometry, PoseStamped, Path, PointCloud2, LaserScan, OccupancyGrid, Twist, Imu, JointState, MarkerArray, DiagnosticArray, NavSatFix, Image, CompressedImage | 1–50 Hz |

A few things in it are there for the tests: an object that appears at 10 s and one that is deleted at
20 s, a diagnostic warning between 8 and 14 s and an error between 18 and 21 s, a log error between 6
and 9 s, and a drive mode that switches from manual to autonomous at 5 s and back at 25 s.

`--seconds` and `--cameras` make smaller variants. Generate the one-second MCAP
fixture locally with `--seconds 1 --cameras 1`. Use `XV_TEST_MCAP` to point the
Rust integration tests at a local recording.

## Nine distinct moving cameras

The normal generator reuses a few test patterns. To measure network transfer
without identical video pages, use the following fixture. The checker expects
this exact duration, resolution and cadence. It reads the WASM frame index,
verifies PTS, decodes all 1,890 pictures with FFmpeg and rejects any duplicate
decoded frame or aligned 64 KiB video page. Keep only the JSON summary.

```sh
out=$(mktemp -d)
cli=target/release/xvdata
python3 -B tests/synth/gen_drive.py "$out/unique.mcap" --seconds 14 --cameras 9 --size 1920x1080 --distinct-cameras
"$cli" convert "$out/unique.mcap" -o "$out/unique" --video --codec avc --max-width 0
"$cli" bundle "$out/unique" -o "$out/unique.xvp"
for package in "$out/unique" "$out/unique.xvp"; do
  "$cli" validate "$package" --source "$out/unique.mcap" || exit 1
done
node tests/synth/check-distinct-cameras.mjs "$out/unique" > "$out/proof.json"
```

See the [playback measurements](../../docs/dev-plan.md#nine-loop) for the HTTP test.

## `drive-long-1h`: an hour of video

The long-playback browser test needs a package whose video is long enough to overflow the video
memory budget and dense enough to get there in about a minute. `make-long.sh` builds one and does
not put it in the repository:

```sh
tests/synth/make-long.sh    # about half a minute; needs cargo, python with rosbags/mcap/numpy, ffmpeg
```

It records one camera with `--camera-noise 60` (temporal noise added to the test pattern, so the
video comes out at about 1.7 MB/s, the order of magnitude of a real drive; a clean test pattern
encodes to a few dozen KB per second and never reaches the budget), converts it, and repeats the
30 second package 120 times at the index level with `cargo run -p xv-format --example synth_long`.
The copies are hard links, so an hour of video takes 52 MB of disk. The result lands in
`apps/web/.dev-samples/drive-long-1h`, which the dev server serves at `/drive-long-1h`.

## Provenance and licence

Everything under `apps/web/public/samples/` and `apps/web/public/ros-samples/` is generated by
scripts in this repository from made-up data: ffmpeg test patterns (`testsrc2`, `testsrc`,
`rgbtestsrc`, `smptebars`), functions of time, and the ROS sample recorder in `tests/ros/scripts`.
No recording of a real vehicle, site or person is included. The packages carry the project's
[MIT licence](../../LICENSE).

## Surround replay in the launcher

The optional `streaming` project uses four standalone XVP recordings. The 30 FPS variant is available locally. Generate them locally before opening the project in the development server. Run these commands from the repository root with Node 22.18+, FFmpeg with libx264, Python 3.10+, NumPy, Pillow 9.1+, rosbags and mcap installed.

```sh
cargo build --release -p xv-cli
python3 -B tests/synth/gen_stream.py --missing
pnpm --dir apps/web dev
```

Use `--only light`, `--only standard`, `--only smooth` or `--only stress` to build one profile. A plain invocation refuses existing outputs. `--missing` validates and skips existing bundles. The generator writes only the selected bundles into the ignored `apps/web/.dev-samples/showcase/` directory. Source MCAP and intermediate packages live in temporary storage. For an independent run select a fresh `--out` directory outside this repository.

| Profile | H.264 cameras | FPS per camera | PointCloud2 per scan | Scan rate | Bytes |
| --- | --- | ---: | ---: | ---: | ---: |
| light | 4 × 1280 × 720 | 15 | 10,000 points | 5 Hz | 2,431,252 |
| standard | 9 × 1920 × 1080 | 15 | 10,000 points | 5 Hz | 7,122,190 |
| smooth | 9 × 1920 × 1080 | 30 | 10,000 points | 10 Hz | 9,909,538 |
| stress | 9 × 1920 × 1080 | 15 | 100,000 points | 5 Hz | 11,455,789 |

In **Nine-camera replay**, choose **9 × 1080p30** and open the card, or [open the smooth recording at 3 s](http://127.0.0.1:5183/?sample=streaming&level=smooth&lang=en&t=3). Press Space to play. The starting position exercises a cold seek between keyframes. Switch between fusion, camera wall and timing views without reloading the recording.

The 12-second synthetic street loops every 96 metres. Each camera has its own perspective. The optical bars below each scene encode the same binary frame number on every camera. The 15 FPS profiles use eight bits (0–179), and 30 FPS uses nine (0–359). The point cloud samples idealized road, facade and vehicle surfaces. Its regular spacing and flat colors compress well. These are interaction examples. Continue using the 14-second benchmark above for controlled measurements.

Generation cross-checks the XVP against its source, decodes all frames and verifies distinct pictures, timestamps, dimensions and point counts using FFmpeg and the same WASM reader as the app. The local Vite middleware serves single-file Range requests at `/showcase/stream-standard.xvp` and its three sibling URLs. The in-view counters include data pages requested by the main and video worker threads. They exclude index and manifest bytes. A cache hit measures bytes served from cached ranges. Resident decoded frames do not increase this count.

### Offline release verification

```sh
node --test scripts/test-publish-samples.mjs
node scripts/publish-samples.mjs --with-streams --dry-run
node scripts/publish-samples.mjs --with-streams --with-robots --dry-run
```

This dry run also requires the pinned base samples. It includes light, standard and stress only. The local smooth recording is excluded from this release unit. It checks the three exact file sizes and SHA-256 values in `apps/web/src/showcase/streamDigests.json` before assembling the existing 32 MiB publication unit in memory. Encoder builds can produce different bytes. If a regenerated artifact differs, review the source, decoder checks and result independently before updating only its metadata. Never commit generated recordings. The default sample pack omits the streams and robot updates. Only a separately authorized sample release can opt into the verified set with `--with-streams --with-robots --activate --expected <current-pack-sha256>` on the reviewed release host. Rolling back restores the entire previous pack. Neither app nor website releases publish these recordings.

With the development server running, execute the dedicated generated-data acceptance test. It checks synchronized seeks, playback progress in all cameras, all three layouts, Range counters and switching between profiles in isolated browser contexts.

```sh
APP_URL=http://127.0.0.1:5183 node apps/web/e2e/generated/streaming.mjs
```


### Measure 30 FPS playback locally

Run the following with desktop Chrome installed and the browser visible. For a production build, use `pnpm --dir apps/web build` followed by `pnpm --dir apps/web exec vite preview --host 127.0.0.1 --port 5186` and set `APP_URL` accordingly.

```sh
APP_URL=http://127.0.0.1:5183 SECONDS_TO_PLAY=60 node apps/web/e2e/generated/stream-playback.mjs
```

The default 14-second run uses a fresh browser at 1600 × 950 with fusion view and one loop. Set `STREAM_LEVEL=standard` or `stress` to repeat with nine 15 FPS cameras. Results include first paint times, per-camera changes in displayed timestamps sampled on each animation frame, time between changes, camera spread, distance from the visible playhead, 3D content updates, XVP response body sizes including metadata, and final JS heap usage. Camera timestamps are in microseconds. The displayed clock rounds to hundredths of a second. The heap excludes GPU and decoder allocations. For comparisons, use the same local file, display, browser version and power mode.

### Two-core playback with foreground conversion

On Linux, start the production preview above on port 5186, keep desktop Chrome visible and run from the repository root. The playback source is the smooth XVP. The converter repeatedly processes a separate, fixed 14-second synthetic MCAP so the conversion cost remains comparable across player revisions.

```sh
out=$(mktemp -d)
python3 -B tests/synth/gen_drive.py "$out/normal.mcap" --seconds 14 --cameras 9 --size 1920x1080
python3 -B apps/web/scripts/pressure.py --smooth --port 5186 --cpus 0 2 \
  --cli target/release/xvdata --synthetic "$out/normal.mcap" --out "$out/run.json"
```

Choose CPU IDs on separate physical cores. The probe, Chrome, foreground conversion and validation inherit this affinity. The preview server stays outside it. Each trial uses a fresh browser profile with the system file cache retained. The probe starts at 3 s, starts playback after all nine cameras and the cloud appear, and observes 60 seconds at 1×. The network is local HTTP with no artificial latency. Keep the window in the foreground. For an additional CPU competitor targeting 20% on each core, add `--duty .2` and choose a fresh output path. Compare CPU duty levels separately.

The runner checks the [0.3.2 reference digests](../../docs/perf/2026-12-31/dual-30/reference.json), validates every conversion against the source and verifies all outputs match. The local playback probe also accepts the original [smooth digest](../../apps/web/src/showcase/streamDigests.json). The reference bundle was generated using FFmpeg 4.4.2 with all 20 logical CPUs available. Restrict CPU affinity for **playback and foreground conversion only**. Encoder threading can change the generated H.264 bytes. Match `sha256` across all trials before comparing results.

Compare the mean `elapsedS` of rows with `completedDuringProbe` set. The first includes browser startup. A conversion finishing after the probe is reported separately because its tail has less contention. `decodeMs` includes scheduling from WebCodecs submission to the output callback. `skewBins` counts display samples with over 1 ms spread in each second of the loop. `mixed` counts display samples with cameras on different laps. The 3D counter measures content redraws and can include scene changes between scans.

Use the same probe revision on both builds. For memory, compare these measurements separately.

| Field | Scope |
| --- | --- |
| `decodeMs`, `keyDecodeMs` | P95, P99 and maximum elapsed time in milliseconds from WebCodecs submission to the corresponding output callback. Includes callback scheduling. The keyframe subset has its own count, `decodedKeys`. |
| `decoderHandles` | WebCodecs output handles delivered to the page and still open. The peak is measured on output and the mean once per animation frame. `clones` counts calls to clone an original output during playback. Clones can share pixel storage. |
| `heapSampleMB` | Main page JS heap sampled once per second using Chrome's approximate performance counter. The maximum can miss short spikes. |
| `memory.startHeap`, `endHeap`, `retainedHeap` | CDP JS heap and backing stores in decimal MB, before playback, after playback and after requesting garbage collection outside the timed interval. Worker heaps and GPU allocations are excluded. |
| `memory.browserAnonKiB5s` | Linux sum of anonymous resident memory for visible Chrome descendants of the probe every five seconds, starting at browser launch. Samples may be missing when a process exits. Shared pages can count more than once. This excludes the converter, file-backed pages and device memory. |
| `memory.processAnonKiB5s` | The same samples grouped by renderer, GPU process and other processes. Unreadable or unrecognized process titles count toward other. A GPU process's anonymous RSS does not measure VRAM. |
| `pressure.runs[].rssKiB` | Peak resident memory reported by GNU time for the foreground conversion command. |

Acceptance requires nine original 1080p surfaces, at least 28.5 updates/s on each, per-camera P95 gap up to 100 ms, maximum below 233 ms, P95 spread within one frame, 10,000 points with at least 9.5 scene updates/s, five loops with no mixed laps and 59.7–60.3 s of progress. The report retains the maximum spread and playhead error separately. `terminal` must record frame 359 on every lane before each wrap. The displayed duration is the timestamp of the last frame (11.97 s). The full presentation of 360 frames takes 12 s. `progress` uses the displayed duration, while `hz` uses elapsed wall time.

Recheck the saved runs without a browser. In `dual-30`, the original player misses the terminal frame. Files named `after`, `prefix` and `guard` are intermediate builds. The follow-up in `dual-sync` uses the same conversion reference and the original smooth playback digest for both builds. See [the measurement notes](../../docs/dev-plan.md#2026-12-31-复测九路同步内存与前台转换) for the run groups. Check the display as well as the tab. A nonzero `hiddenSamples` indicates that Chrome reported a hidden document during an animation callback. A monitor going to sleep can throttle those callbacks even when the tab remains visible.

The [peak memory and conversion trials](../../docs/dev-plan.md#2026-12-31-九路播放峰值内存解码与前台转换复测) use `control` and `final` for the paired production builds in `dual-recovery`. The other files there document earlier trials, including failed checks. Compare each duty level separately and include all three runs for each production build.

```sh
python3 -B - <<'PY'
import json, sys
from pathlib import Path
sys.path.insert(0, "apps/web/scripts")
from pressure import smooth_checks
directory = Path("docs/perf/2026-12-31/dual-30")
reference = json.loads((directory / "reference.json").read_text())
for path in sorted([*directory.glob("*[0-9].json"), *directory.with_name("dual-sync").glob("*.json"),
                    *directory.with_name("dual-tail").glob("*.json"),
                    *directory.with_name("dual-recovery").glob("*.json")]):
    report = json.loads(path.read_text())
    checks = smooth_checks(report, reference)
    print(path.parent.name, path.stem, [name for name, ok in checks.items() if not ok] or "OK")
PY
```
