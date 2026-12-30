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

The optional `streaming` project uses three standalone XVP recordings. Generate them locally before opening the project in the development server. Run these commands from the repository root with Node 22.18+, FFmpeg with libx264, Python 3.10+, NumPy, Pillow 9.1+, rosbags and mcap installed.

```sh
cargo build --release -p xv-cli
python3 -B tests/synth/gen_stream.py --missing
pnpm --dir apps/web dev
```

Use `--only light`, `--only standard` or `--only stress` to build one profile. A plain invocation refuses existing outputs. `--missing` validates and skips existing bundles. The generator writes only the selected bundles into the ignored `apps/web/.dev-samples/showcase/` directory. Source MCAP and intermediate packages live in temporary storage. For an independent run select a fresh `--out` directory outside this repository.

| Profile | AVC cameras, 15 Hz | PointCloud2, 5 Hz | Reviewed bytes |
| --- | --- | --- | ---: |
| light | 4 × 1280 × 720 | 10,000 points | 2,431,252 |
| standard | 9 × 1920 × 1080 | 10,000 points | 7,122,190 |
| stress | 9 × 1920 × 1080 | 100,000 points | 11,455,789 |

The 12-second synthetic street loops every 96 metres. Each camera has its own perspective. The eight optical bars below each scene show the same binary frame number, from 0 to 179. The point cloud samples idealized road, facade and vehicle surfaces. Its regular spacing and flat colors compress well. These are interaction examples. Continue using the 14-second benchmark above for controlled measurements.

Generation cross-checks the XVP against its source, decodes all frames and verifies distinct pictures, timestamps, dimensions and point counts using FFmpeg and the same WASM reader as the app. The local Vite middleware serves single-file Range requests at `/showcase/stream-standard.xvp` and its two sibling URLs. The in-view counters include data pages requested by the main and video worker threads. They exclude index and manifest bytes. A cache hit measures bytes served from cached ranges. Resident decoded frames do not increase this count.

### Offline release verification

```sh
node --test scripts/test-publish-samples.mjs
node scripts/publish-samples.mjs --with-streams --dry-run
node scripts/publish-samples.mjs --with-streams --with-robots --dry-run
```

This dry run also requires the pinned base samples. It checks the three exact file sizes and SHA-256 values in `apps/web/src/showcase/streamDigests.json` before assembling the existing 32 MiB publication unit in memory. Encoder builds can produce different bytes. If a regenerated artifact differs, review the source, decoder checks and result independently before updating only its metadata. Never commit generated recordings. The default sample pack omits the streams and robot updates. Only a separately authorized sample release can opt into the verified set with `--with-streams --with-robots --activate --expected <current-pack-sha256>` on the reviewed release host. Rolling back restores the entire previous pack. Neither app nor website releases publish these recordings.

With the development server running, execute the dedicated generated-data acceptance test. It checks synchronized seeks, playback progress in all cameras, all three layouts, Range counters and switching between profiles in isolated browser contexts.

```sh
APP_URL=http://127.0.0.1:5183 node apps/web/e2e/generated/streaming.mjs
```
