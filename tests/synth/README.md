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
out=$(mktemp -d)
python3 tests/synth/gen_robots.py "$out"
for id in amr arm grasp humanoid; do
  diff -qr "$out/$id" "apps/web/public/samples/$id"
done
node tests/synth/check-robots.mjs
cargo test -p xv-cli --test cli export_mcap_interleaves
```

The generator refuses to replace an existing sample. The Node check reads the
checked-in packages with the viewer's WASM decoder. The CLI tests export the
arm recording and convert it back, including a time window and a topic filter.
When intentionally changing a sample, inspect the generated files and update
the corresponding SHA-256 entries in `robot-assets.json`. The Pages build checks
these paths and digests before copying generated recordings into the viewer.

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
