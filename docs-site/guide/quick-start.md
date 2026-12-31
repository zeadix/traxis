# Quick start

traxis has three parts, and all three read the same XVP package:

- **`xvdata`**, the command line: converts recordings, inspects and validates packages, exports channels and serves packages over HTTP.
- The **web viewer**, which opens packages from any static file server.
- The **desktop app**, which opens packages and recordings straight from disk.

## Install

[Download the desktop app](https://traxis.zeadix.com/en/download/) for Windows, Intel Macs or Linux. To try a replay without converting a file, start with the [guided projects](./projects).

For the command-line steps below, build `xvdata` with stable Rust. Install [FFmpeg](https://ffmpeg.org/) if you plan to transcode video.

```sh
git clone https://github.com/zeadix/traxis.git && cd traxis
cargo build --release -p xv-cli      # the binary is target/release/xvdata
xvdata --version                     # after putting it on PATH
```

## Convert a recording

MCAP, ROS 1 `.bag` and ROS 2 `.db3` recordings are all accepted.

```sh
xvdata convert recording.mcap -o out                  # a folder package in ./out
xvdata convert recording.db3 -o out --video           # camera topics become video tracks (needs ffmpeg)
xvdata convert recording.bag -o recording.xvp --format bundle   # one file instead of a folder
```

By default compressed images are kept as they are and only structured data is converted. `--video` sends camera topics through ffmpeg into HEVC (or H.264, with `--codec avc`) video tracks.

Look at what you got:

```sh
xvdata inspect out         # time range, channels, tracks, compression ratios
xvdata validate out        # structure, monotonic time, every block's CRC
```

## Open it

**In the desktop app.** Open a folder, an `.xvp` file or a recording. Traxis converts recordings to XVP in the application cache and reuses matching packages on subsequent opens.

**In the web viewer.** Serve the package and point the viewer at it:

```sh
xvdata serve out --port 8080          # http://127.0.0.1:8080, byte ranges and CORS included
```

Then open the viewer at `?pkg=http://127.0.0.1:8080`, or type the address into **Open → Open URL**. To run the viewer from source use Node.js 22.18+ and pnpm 10.

```sh
pnpm install --frozen-lockfile  # from the repository root
cd apps/web && pnpm dev   # http://localhost:5183
```

**Open a local recording.** Choose **Open file**, press `Ctrl+O` (`⌘O` on macOS), or drop a `.mcap` or `.bag` file on the viewer. Processing stays on your device. You can cancel loading or reopen a file from the adjacent recent list. After a page reload, select the file again. Press `Alt+O` to focus the source field.

**Play a sequence.** Choose **Open → Play multiple XVP or MCAP segments** and select either sealed `.xvp` files or indexed `.mcap` files. Traxis orders them by recording time and preserves time gaps. Use the arrows in the recording strip or seek on the timeline. Select up to 256 XVP files with matching channels and non-overlapping times. For HTTP playback, run `python3 scripts/xvp-sequence.py SEALED_DIRECTORY` in the source repository. Serve the generated `session.xvseq` alongside the segments on a server with byte-range support, then open its URL.

For local MCAP files with ChunkIndex records and repeated channel definitions, the viewer reads the summary in pages and converts windows on demand in a worker. The bottom timeline spans the entire recording. Drag to seek across windows, press Home or End to reach either end, or enter seconds from the recording start in the upper strip. Playback keeps the current panels and 3D view in place while preparing the next window. If loading takes longer than half a second, choose **Cancel** on the strip to stay in the current window. Each window normally takes up to 64 chunks. When those cover less than one second, the viewer can group up to 2,048 local chunks. The 16 MiB limits on encoded and uncompressed data still apply. One larger chunk can occupy a window on its own up to 64 MiB. MCAP files without a usable index are read in full only up to 64 MiB. ROS 1 bags are read in full. Use the CLI first for recordings that exceed these limits.

3D settings use the recording-wide channel definitions. At window boundaries the viewer looks up prior TF messages by channel index, reading up to eight chunks within 8 MiB and retaining up to 1 MiB of TF messages. Without a channel index it tries only the preceding chunk. The viewer reports missing TF before the first transform or when the bounded lookup finds none.

For local windows shorter than a second, the viewer can prepare up to two windows ahead. Pausing or seeking cancels unused requests. During continuous playback, Raw Messages and 3D keep the latest available message for a topic until its next update. The original timestamp and sequence number stay intact. Deleted and expired entities disappear. Plots retain previous samples without filling gaps with zeros. The viewer reserves up to 16 MiB for messages carried across windows, prioritizing small messages. Seeking to another window or looping back to the start resets this history.

The camera wall supports both `RawImage` field layouts, including UYVY 4:2:2 images. It replaces the visible frame once the next image has decoded. Image annotations do not occupy camera tiles. Annex B H.264 or H.265 `CompressedVideo` requires browser WebCodecs support for the codec. Continuous playback can reuse the decoder across windows. On seek, the viewer searches up to 120 messages in the current window for a decodable keyframe. If none is available, playback waits for the next one. The browser does no video transcoding.

**Open a remote MCAP by window.** Select **XVP / MCAP**, enter an HTTP or HTTPS URL ending in `.mcap` and choose **Open**. The recording strip shows the loaded interval and bytes read. Drag the bottom timeline or enter seconds from the recording start to jump across windows. Near a boundary, playback tries to fetch and convert the next window in advance if both encoded and decoded sizes fit within 4 MiB. Pausing or seeking away cancels prefetch. A short pause is still possible at a boundary.

The file needs ChunkIndex records, repeated channel definitions and up to 16 MiB of summary records. Each window holds up to 64 chunks with a 16 MiB limit on both total encoded and uncompressed sizes. Serve HTTP 206 responses and expose `Content-Range`. If exposing a strong ETag across origins, allow `If-Range` too. Convert unindexed files and recordings with oversized chunks using the CLI first.

## Open a sample and switch layouts

The start page shows up to 60 projects per page. Scroll inside the list or search for a project, then select its card. You can also open a local file, directory, link or recent recording, or choose **Open empty workspace** to start without data. An empty workspace shows both the panel list and the layout list. Examples open with **Panels** selected on the left, followed by the **Topics** and **Layouts** tabs. Data links, associated files, `Ctrl+O` and file drops bypass the start page.

Choose **Driving** or search for `LiDAR` to find these three projects. You can also append the sample query to the web viewer address, for example `http://localhost:5183/?sample=fusion`.

| Sample | Viewer query | What to try |
| --- | --- | --- |
| Multi-camera drive | `?sample=fusion` | Compare the synchronized front, rear, left and right views with the 3D point cloud. Follow the projected boxes for vehicles and pedestrians. Switch to **Front camera projection and speed** to see the front view alongside the speed plot. |
| Urban LiDAR point cloud | `?sample=lidar` | Explore the 10 Hz scan on `/lidar/points` in a full 3D panel. Switch from **Urban point cloud · Intensity** to **Urban point cloud · Height** to color the points by height and show the speed plot. |
| Multi-stream video decoding | `?sample=drive` | Check four video streams with color test patterns in an XVP package. Search for `PointCloud2` to find this sample and inspect the ROS 2 point cloud on `/sensors/lidar/points`. |

The first two projects generate the same 30-second street scene on your device. Use **Key moments** below the timeline to jump to **Pedestrian crossing** at 14 seconds or **Oncoming traffic** at 24 seconds. To start at the beginning, append `&t=0` to either query.

To review a [parking pause](./panels/driveParking), open APA at 17.5 s. Compare the obstacle in 3D with the overhead view and read the steering angle. For a different vehicle, [map its signals](./panels/driveFunctions#mapping) before checking control authority. The [instrument guide](./basics#instruments) covers vehicles, robots, aircraft and vessels.

Close the start page or press `Esc` to return to the current project. With no data open, the workspace lets you open a file, connect a source, add a panel or browse examples. Select **Don't show at startup** and confirm to skip the gallery on future launches. Click the traxis logo to reopen it. For conversion commands and the local server address field, choose **Tools → Serve an XVP package locally**.

1. Open **Window → Layouts** or press `Ctrl+Shift+K` to focus the search field. The sidebar has three tabs, **My layouts**, **Example layouts** and **Auto**.
2. **Example layouts** lists project recommendations and all general examples. Scroll to see previews and missing inputs, or search the current tab by layout or panel name. Click a layout to switch to it, or use ↑ or ↓ and press Enter. Press `Esc` to clear the search or `Ctrl+Z` to undo. On macOS, use `⌘` in place of `Ctrl`.
3. Use **…** on any row to pin, copy or export a layout. In **My layouts** you can also rename or delete it. Editing an example creates a personal copy. If you switch layouts with unsaved changes, you’ll be asked whether to save them.
4. Choose **New** at the bottom of the list to create a blank layout. When saving a copy, choose **This recording** or **Across recordings**. The latter matches topics and message types when you change recordings. Use **Files** to import traxis JSON or a compatible Foxglove layout, export a layout for a package or copy a share link.

To skip the start page, select **Don't show at startup** and click **Confirm**. Closing the page discards unconfirmed changes. To turn it back on, click **traxis** or **Window → Start page**, clear the checkbox and confirm.

## What you should see

The top bar shows **Edit**, **Window**, **Tools** and **Open**, followed by the project name and location. Click the name or the info icon on narrow screens to see details. The desktop app shows the parent folder. When the browser withholds the path, the viewer shows **Local file** or **Local directory**. Remote projects show their source address. Live connections show the protocol and submitted endpoint. Displayed and copied network addresses omit usernames, passwords, query strings and fragments.

Without a selected or saved layout, the workspace opens with panels chosen for what the package contains: a video panel for each video track, a 3D scene when there are scene updates, plus image, plot and raw views. The **Topics** window lists every channel with its rate; drag a topic onto the workspace to make a panel for it.

Press <kbd>Space</kbd> to play, <kbd>←</kbd> and <kbd>→</kbd> to step one frame (<kbd>Shift</kbd> for ten), and drag the timeline to scrub. <kbd>?</kbd> lists every shortcut.

Choose **Window → Open workspace in a separate window** or **Open selected panel in a separate window**. The desktop app can open the same local XVP package in each window, including cached packages converted from recordings. For one XVP recording opened in both windows, the detached view follows the main window’s seek, play, pause and speed. Turn off **Follow main window playback** in the detached window’s **Window** menu to review independently. Seeking or using the playback controls in the detached view also stops following. Live connections and segmented playback are outside this mode.

## Navigate a 3D scene

Choose the scene topic, TF stream and fixed frame across the top. Switch between perspective and top-down projection with **3D / 2D**. Open **View** to choose a direction or temporarily store and recall a camera position.

The first group on the left lets you recenter, follow, sync cameras and toggle the ground grid. The grid and axes are on by default. Click the grid icon or change **Ground grid and axes** under **Panel settings → Reference elements**. Both controls update the same setting, which is saved with the layout. Hiding the grid leaves lane markings, paths and workcell boundaries visible.

The second group contains measurement and point cloud tools. You can clip, accumulate or export a cloud. Choose **Measure points** to hide the controls and pick two points on the canvas. Press <kbd>Esc</kbd> to exit measurement.

Select the activity icon to see render information at the lower left. Click the FPS row to expand or collapse the details. FPS measures the browser refresh rate. The orientation indicator rotates with the 3D view at the lower right. Short panels arrange the tools horizontally.

### Set the 3D appearance

Open settings in the title bar of a 3D scene and expand **3D appearance**. The section starts collapsed. Collapsing it again keeps your changes in effect. Changes appear immediately in that panel. Duplicate it to compare two styles at the same playback time. Styles are saved with the layout and support undo and redo. Use **Style profiles** to export or import a JSON file. Import replaces the current panel's style and accepts files up to 1 MiB.

Under **Backdrop**, Standard defaults to **Twilight horizon** at 82%. Try **Daylight sky** for roads or **Soft glow** for robot joints. Set **Gradient strength** to 0% to hide the gradient, or choose **Solid color** to keep the previous strength for later. You can turn the grid on and off independently. **Auto contrast** adds a light or dark background behind labels. Turn it off or choose **Source colors** to remove that background.

1. **Choose a theme and preset.** The default follows the app. Select Light or Dark for a fixed background. Custom environment gives you separate light and dark colors for the sky, ground, grid and axes. Standard, Wireframe, Mechanical and High contrast all support both themes. Switch to Source colors to inspect message colors while keeping your saved overrides. Turn off Auto contrast to use an exact custom color.
2. **Style a category or topic.** Try separate colors for stance and swing feet in the quadruped load example. Categories depend on primitive types, device layers or explicit classifications. In **Topics and field rules**, set a topic style and match a field path or metadata key. In the drive example, match `id` to `car-0` on the objects topic to highlight one car. The first exact match wins. Unspecified properties inherit the topic and category settings. For ROS markers, use `ns` and `data.id`.
3. **Color a cloud by field.** Enter `z`, `intensity` or `<distance>`, then choose a palette and bounds. Use the same bounds in both panels when comparing scans. An unavailable field displays a notice and retains the source colors. A file containing only XYZ and RGB cannot supply intensity. PLY and PCD exports keep the original RGB of the selected points.

Lighting affects instances with normals, such as boxes, spheres and cylinders. Canvas2D approximates this shading. Shadow strength controls the contact shadow under the default ego vehicle. The directional light does not affect point clouds or imported triangle meshes.

## Robot models and joint data

Select **Robots** on the start page and choose a 16-second synthetic recording. To use a similar layout with your own data, open **Window → Layouts → Example layouts** and search for the robot type. The general ROS layout shows scans, paths, TF and raw messages.

1. Open the robot model controls in the 3D toolbar. Automatic mode looks for `robot.urdf` in the XVP package and can read string messages on `/robot_description`. You can also choose a description topic manually. With only `/joint_states`, bind that topic in 3D and select a local URDF.
2. Select the URDF together with its STL, DAE or GLB files, or pick an asset directory. For example, `package://demo/meshes/base.stl` resolves to `demo/meshes/base.stl` under the asset root. The asset prefix is relative to the package. Arbitrary remote URLs, absolute paths and parent traversal are blocked. Expand Xacro first. Complex materials and skeletal animation are outside this workflow.
3. Automatic mode prefers TF and fills missing links with forward kinematics. Switch to TF only or forward kinematics to check the result. Joint names must agree with the URDF. Pick a fixed frame connected to the model root, or use the root itself. Links without the required transforms or joint samples remain hidden.
4. Select a joint or a link in the arm workspace. Compare measured positions, velocities and efforts with the command topic. The tool pose and path panels accept pose messages or forward kinematics. Check the reference frame, command source and end link for each arm independently.
5. Use the navigation panel to inspect occupancy, cost, planned and measured paths. Change layer topics in the panel controls, drag to pan and scroll to zoom. For grasping, compare the top, depth and wrist cameras with the gripper, wrench and episode. For humanoids, check IMU orientation, contacts and center of mass. The viewer never sends commands to the robot.

The layout saves the description topic, motion mode, joint and goal topics, end link and trail visibility. All 3D panels share these preferences. Use `Ctrl+Z` to undo and `Ctrl+Shift+Z` to redo. Local model files and resource directories stay in the current session. Select them again after reopening the viewer.

The viewer compares feedback with the most recent command at or before its log time, up to 100 ms earlier. The history window supports 2, 5 or 10 seconds. A notice appears when the viewer keeps only the most recent 1,024 samples. Navigation layers must share a reference frame. GLB support covers the first primitive of the first mesh.

In the mobile navigation example, pause at a turn and read **Pose to plan**. The line from the pose to the nearest point on the plan shows the shortest distance on the ground plane in metres. **Export track deviation CSV** compares every point in the current track message with the current plan. The file includes both topics, their log timestamps and the frame. The result describes the geometry of this pair of messages. For a route that replans during playback, seek to another time to compare a different pair.

To link a selected 3D or image object to GPS and a signal, open **Selection details → Link target to map and plot**. Bind the list, ID, and value paths independently for each topic. Enter an alternate ID when the position or signal stream uses a different identifier. The position fields must be WGS84 latitude and longitude. Scan, then pick the result from either panel to switch both panels and the 3D selection.

In **Target lifecycle**, choose a topic and enter its business ID. Use **SceneUpdate deltas** for incremental updates with deletion and expiry, or **Complete target lists** to detect presence and absence. Complete lists need the array path and the ID path within each item. The scanner reads JSON, ROS1 and plain ROS2 CDR1 with embedded `.msg` definitions, and Protobuf with an embedded descriptor set. It processes records with equal log times separately. Unavailable definitions are reported as partial coverage, and invalid payloads interrupt confirmed observations. Select an event to seek or export its exact log timestamps.

## Review a GPS track on the map

Choose **Panels → Spatial → Map** or search for GPS with `Ctrl+K`. The map recognizes `NavSatFix`, `LocationFix` and latitude/longitude pairs in the same object regardless of topic name. **Position topic** accepts partial names and ignores case and surrounding spaces.

New default layouts include a detected GPS source unless the recording has video tracks or both camera images and 3D data. In the engineering workspace with a camera wall and 3D, look for the Map tab below. Adding a map manually in any layout also binds a detected source.

For a synthetic recording, run `node apps/web/e2e/lib/map-recording.mjs /tmp/gps-demo.mcap` from the repository root. Use a new output path and drop the file into the viewer.

1. Play `/gps/fix`. At 10 seconds the fix becomes invalid. The map keeps the last valid position and breaks the track until fixes resume at 16 seconds. Select **Auto match** in panel settings to rediscover a position source. Click a track to seek, drag to pan and scroll to zoom. Focus the map and press Left or Right to step between fixes.
2. Under **Panel settings → Position sources → Add source**, select `/navigation/fused`. Overlay up to eight sources. When both fixes are valid, Δ gives the horizontal distance from the primary fix. For a second XVP, select **Map** in **Linked sources** and align the time offset.
3. Switch to `/manual`. In panel settings, set latitude to `custom.north` and longitude to `custom.east`. Custom Protobuf fields can use numeric paths such as `2.3`.

**Track display.** Use the toolbar to follow the current position or switch to heading up when available. In **Track display**, color by source, speed, quality or time, adjust the stale timeout and toggle the accuracy circle.

**Coordinates and units.** Choose WGS 84, GCJ-02 or BD-09 per source. Conversion for the latter two is approximate. The footer always shows WGS 84. Use degrees for coordinates and meters for altitude and accuracy. Heading runs clockwise from north in degrees or radians. Speed accepts m/s or km/h.

**Track coverage.** Long XVP recordings initially show five minutes around the playhead. Focus the map and press `Home` to load and fit the full track. Windowed MCAP playback retains the current slice and limited history until a seek to another slice. Live history spans about 30 seconds, up to 2,000 messages per topic. In these two modes, `Home` fits only the loaded track.

**The default grid is offline.** Open **Map layers** at the top right. Layouts save neither network permission nor access to local files.

- Select **Local XYZ → Choose tile directory** for a folder organized as `z/x/y.png`. Check **Map datum** for local and custom tiles.
- **Streets** and **Dark streets** use OpenStreetMap. **Satellite overview** uses NASA GIBS Blue Marble for regional views up to native zoom 8. **Custom XYZ** requires an HTTP(S) URL containing `{z}`, `{x}` and `{y}`. Selecting **Enable online map** sends requests for the visible area to the tile provider.

## Review multiple cameras

For a street scene, open **Multi-camera drive**. Its **Four cameras and point cloud** layout projects the objects from `/perception/objects` onto the camera wall. Select **Pedestrian crossing** and compare the pedestrian’s outline in the front view with the 3D scene.

For the video decoding and signal analysis steps below, open **Multi-stream video decoding** (`/samples/drive`) and choose **Panels → Build review layout**. The viewer arranges cameras, a 3D scene, signals and diagnostics according to the available topics. Press <kbd>Ctrl</kbd>+<kbd>Z</kbd> to restore your previous layout.

The camera wall discovers video tracks and image channels without requiring a topic naming convention. Click the arrow in a camera header and type a topic path or abbreviation such as `  FrOnT  `. Press Enter to switch or Esc to cancel. Selecting a camera already on the wall swaps the two positions.

Open the wall’s **Panel settings** at the top right. Settings appear on the right in the engineering workspace and below the panels in narrow windows and focus mode.

- Under **Data binding**, use **Add camera** to restore a hidden view. Enable **Include unrecognized topics** to try another channel. Only supported formats produce images. Turn off **Auto-discover cameras** to freeze the list and remove unwanted entries.
- Under **Cameras**, search by topic or alias, toggle visibility, edit names, reorder views or set the main camera. The workspace saves these settings with the layout and supports undo and redo.
- Under **Layout**, choose Auto, 2×2, 3×2, 3×3 or custom columns and rows. Scroll down to see any extra cameras. Grid exports include the entire scrollable area.
- Under **Display**, choose Fit, Fill and crop or Actual size. Toggle names, topics, frame timestamps, display rates and playhead offsets. Auto quality prefers available previews for tiles and the original for the main view. Choose Original or Preview to override it. Missing or invalid previews fall back to the original.

1. Double-click a camera header to focus it. Drag a header to reorder cameras and hover to read pixel values. **Solo primary** unmounts the other views.
2. In **Signal analysis**, select `speed_kph` on `/vehicle/state`. Enable **Dual cursors** and click two points to measure an interval, or enter `> 30 for 2 s` to find events. Choose **Mark** to add the interval to the timeline.
3. Scan **Data health** for gaps, duplicate timestamps and reversals. The missing sample estimate assumes a periodic signal. Select an anomaly to jump to it. Expand **Compare topic timestamps** and select two scanned topics that share a timebase. Set a pairing tolerance and check unmatched samples and P95 absolute skew. Jump to the greatest skew or export all pairs and unmatched timestamps. Pairing uses mutually nearest samples with the earlier sample winning ties.
4. Use **Open → Compare** to load a second XVP or an MCAP recording. For a large MCAP, choose its start position in seconds to load a window. Align the starts or set the offset in milliseconds. A positive offset delays the second recording. Use **Bind B separately** when the names differ, read the B − A curve, and export the table as CSV or HTML. **3D comparison** synchronizes orbit and zoom while each recording keeps its own scene origin. Open **Detection comparison** and select two complete lists for the current instant. Set each array path, shared business ID field and optional 3D entity ID field. Compare matches, one-sided and duplicate IDs. Designate A as ground truth only if it is complete. The CSV includes both recording timestamps.
5. Use **Recording library** to index recordings. An exported JSON catalog includes shareable addresses and event notes. Preview a catalog before merging. Searching across recordings reads the listed sources, so recipients need access to them.

If a browser model is available locally, **Suggest rule** can turn a request into a numeric condition. Check the condition before running the search. You can type conditions directly at any time. Export a PNG or recording from the camera wall. Capturing the whole tab from the command palette requires browser permission.

## Project 3D wireframes on the camera wall

Open **Panel settings → 3D wireframes** on the camera wall. Set **Object topic** to a JSON SceneUpdate stream that contains cubes. If the lane lines come from a separate stream, set **Lane topic** as well. Enable **Project on all cameras**, or use **3D** in a camera header to toggle a single view.

Use **Camera override** to choose calibration, camera frame and layers for a specific camera. Automatic matching uses the image frame ID and topic path. If multiple calibrations match, choose the corresponding CameraInfo or CameraCalibration manually. Image and calibration frames must agree. Entities in another frame require a connected TF path. The affected tile reports missing data or conflicting frames and skips wireframes it cannot place.

Each view projects at its displayed frame time. Select a box to highlight the same object in cameras and 3D views that share the object topic and entity ID. Select it again to clear the highlight.

## Where to go next

- [Concepts](/guide/concepts) explains packages, tracks, time, layouts and the panels.
- [Command line](/reference/cli/) has every command and option.
- [Self-hosting the viewer](/guide/deploy) covers putting packages behind nginx, object storage or a CDN.
