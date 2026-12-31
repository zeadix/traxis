<h1 align="center">
  <a href="https://traxis.zeadix.com/en/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="apps/web/src/brand/traxis-dark.svg">
      <img src="apps/web/src/brand/traxis-light.svg" width="244" alt="traxis">
    </picture>
  </a>
</h1>

**English**　·　[简体中文](README.zh-CN.md)　·　[Deutsch](README.de.md)　·　[日本語](README.ja.md)

**One timeline for every sensor.** traxis is an open-source visualization tool for vehicles, robots, aircraft and vessels. Replay cameras, 3D point clouds and control signals together to investigate an event frame by frame.

[Free for commercial use under MIT](LICENSE)　·　Windows / Linux / macOS (Intel x64)

## [Download Traxis](https://traxis.zeadix.com/en/download/)

**Installers and portable builds**

| Windows x64 / ARM64 | macOS Intel x64 | Linux x64 / ARM64 |
| --- | --- | --- |
| EXE · MSI (x64) · ZIP | DMG · ZIP | DEB · RPM · AppImage |

Starting with 0.3.4, macOS downloads and updates are for Intel Macs only. Native Apple silicon and Universal builds are discontinued. On Apple silicon, [try the browser version](https://traxis.zeadix.com/app/?lang=en).

In the desktop app, open the multi-camera drive, seek to 14 seconds and select the pedestrian in the front camera to locate the same person in the point cloud.

[Website](https://traxis.zeadix.com/en/)　·　[Try in your browser](https://traxis.zeadix.com/app/?lang=en&sample=fusion)　·　[All examples](https://traxis.zeadix.com/en/examples/)　·　[Download](https://traxis.zeadix.com/en/download/)　·　[Tutorials](https://traxis.zeadix.com/docs/guide/learn.html)

[![Multi-camera drive at 14 s with the panel list, street point cloud, four cameras, steering wheel and speed plot](docs/images/projects/fusion.webp)](https://traxis.zeadix.com/app/?sample=fusion&t=14&lang=en&skin=cloud&theme=light)

[Driving and parking](#driving-and-parking) · [Light themes](#light-themes) · [Highlights](#highlights) · [Project gallery](#project-gallery) · [Local development](#local-development) · [Build and packaging](#build-and-packaging) · [Tests](#tests) · [Using traxis](#using-traxis) · [Extensions](#extensions)

## 0.3.4 · Driver assistance and parking

Open [Driver takeover at 16 s](https://traxis.zeadix.com/app/?sample=takeover&t=16&lang=en). The system requests a takeover at 13 s. The driver steers at 16 s and brakes at 19 s. Use the replay button beside the steering event to review the five seconds on either side, then filter the events and export them as JSON.

- **Review five 3D drives.** Try APA parking assist, HAVP memory parking, highway and urban NOA, or driver takeover. Each example has two layouts and three key moments. Both layouts show driving mode and steering alongside the scene.
- **Map your own signals.** Match Autoware, Apollo or custom reports by message type. Save field paths and enum mappings with the layout, apply them across driving panels or share a JSON profile.
- **Inspect device inputs.** In the examples, compare steering with the road, robot joint angles with foot contacts, RC inputs with aircraft attitude, or rudder angle with propeller speeds.
- **Set up the workspace.** Examples open on **Panels**, next to **Topics** and **Layouts** on the left. In a blank workspace the panel list and layout list are both visible.

[From capture to a review report ↗](https://traxis.zeadix.com/docs/guide/toolchain.html) · [CLI](docs-site/reference/cli/index.md) · [Python SDK](crates/xvdata-py/README.md)

## Light themes

All project screenshots use the English interface. Select an image to open that example at the same time, with the same layout and theme.

| Steering and lane changes | Quadruped inspection |
| --- | --- |
| [![Steering and lane changes — Cockpit · Compare steering input with front wheel angle.](docs/images/projects/steering-light.webp)](https://traxis.zeadix.com/app/?sample=steering&t=11.95&lang=en&skin=cockpit&theme=light) | [![Quadruped inspection — Paper · Check foot placement against the support polygon.](docs/images/projects/quadruped-light.webp)](https://traxis.zeadix.com/app/?sample=quadruped&t=12.08&lang=en&skin=paper&theme=light&layout=demo:quadruped:1) |
| Cockpit · Compare steering input with front wheel angle. [Full size](docs/images/projects/steering-light.webp) | Paper · Check foot placement against the support polygon. [Full size](docs/images/projects/quadruped-light.webp) |

| Quadrotor survey | Robot arm force control |
| --- | --- |
| [![Quadrotor survey — Cloud · Follow the field of view and altitude on the return flight.](docs/images/projects/quad-flight-light.webp)](https://traxis.zeadix.com/app/?sample=quad-flight&t=24&lang=en&skin=cloud&theme=light) | [![Robot arm force control — Studio · Inspect joint motion and force at the tool tip.](docs/images/projects/force-light.webp)](https://traxis.zeadix.com/app/?sample=force&t=12.48&lang=en&skin=studio&theme=light&layout=demo:force:1) |
| Cloud · Follow the field of view and altitude on the return flight. [Full size](docs/images/projects/quad-flight-light.webp) | Studio · Inspect joint motion and force at the tool tip. [Full size](docs/images/projects/force-light.webp) |

## Highlights

- **Stream large recordings.** Seek to a timestamp and traxis fetches the indexed XVP chunks and video frames first, then prefetches the next interval over HTTP Range. [Playback measurements](https://traxis.zeadix.com/en/performance/)
- **Trace an event.** Drop an MCAP file into the viewer. Compare camera overlays, 3D objects and raw messages, then loop an interval on the plot. [Signal analysis](https://traxis.zeadix.com/docs/guide/panels/signals.html)
- **Arrange your workspace.** Split windows, stack tabs or generate layouts from topics. Share layouts as JSON. Four skins support light and dark modes in five languages. [71 layouts](https://traxis.zeadix.com/en/templates/)
- **Record remotely.** Control a Linux recorder from the viewer, split recordings and download the results. Convert MCAP files in batches. [Tools](https://traxis.zeadix.com/docs/guide/toolchain.html)
- **Integrate your tools.** Add panels, windows and menu commands with API v3 or embed the viewer in your own page. [Extension guide](https://traxis.zeadix.com/docs/guide/extend.html)

### Change a model without editing the recording

Open **3D → Models and devices**. Try the city braking example, choose **Built-in models → SUV**, rotate the preview and apply. The street and time cursor stay in place. Select **Automatic** to restore the original view.

- Choose the recorded model, one of 15 built-ins, an installed pack or a local GLB. **Add device** attaches another model to a TF frame or pose topic. **Scene entity** replaces a single model by topic, entity ID and zero-based index.
- Install the 11 optional resource packs from the model picker or **Tools → Extensions**. They provide 12 additional designs, run no scripts and work offline. Layouts retain the pack version. Missing assets and incompatible joints are flagged.
- A local GLB stays in memory by default. You can opt in to saving a copy on this device. Traxis checks its digest when reopening it and lets you remove it later. The importer accepts static triangle meshes and base colors up to 32 MiB and 120,000 triangles. For articulated robots use URDF with its meshes and joint feedback.

### Urban LiDAR up close

[![Urban LiDAR point cloud — Street scan colored by return intensity](docs/images/projects/lidar.webp)](https://traxis.zeadix.com/app/?sample=lidar&t=3&lang=en&skin=cockpit&theme=dark)

## Project gallery

The 42 linked screenshots cover 34 synthetic projects in seven groups. Select an image to open the example or a panel name to read its guide.

[Sensors and ROS](#sensors-and-ros) · [Vehicles and energy](#vehicles-and-energy) · [Arms and tactile sensing](#arms-and-tactile-sensing) · [Legged robots and humanoids](#legged-robots-and-humanoids) · [Mobile bases and loads](#mobile-bases-and-loads) · [Aircraft and flight control](#aircraft-and-flight-control) · [Marine navigation and sonar](#marine-navigation-and-sonar)

### Sensors and ROS

| Multi-camera drive | Urban LiDAR point cloud |
| --- | --- |
| [![Multi-camera drive — Find the oncoming bus in both the image and the scan.](docs/images/projects/fusion-alt.webp)](https://traxis.zeadix.com/app/?sample=fusion&lang=en&skin=studio&theme=light&t=24&layout=demo:fusion:1) | [![Urban LiDAR point cloud — Color by height and seek to the stop.](docs/images/projects/lidar-alt.webp)](https://traxis.zeadix.com/app/?sample=lidar&lang=en&skin=cloud&theme=light&t=14&layout=demo:lidar:1) |
| Find the oncoming bus in both the image and the scan. [Image](https://traxis.zeadix.com/docs/guide/panels/image.html) · [Full size](docs/images/projects/fusion-alt.webp) | Color by height and seek to the stop. [3D scene](https://traxis.zeadix.com/docs/guide/panels/scene3d.html) · [Full size](docs/images/projects/lidar-alt.webp) |

| ROS2 mixed | Mobile navigation |
| --- | --- |
| [![ROS2 mixed — Trace a laser scan to its source message.](docs/images/projects/misc-ros2.webp)](https://traxis.zeadix.com/app/?sample=misc-ros2&lang=en&skin=studio&theme=light&panel=topicGraph) | [![Mobile navigation — Compare the planned route with odometry.](docs/images/projects/amr.webp)](https://traxis.zeadix.com/app/?sample=amr&lang=en&skin=studio&theme=light&t=8) |
| Trace a laser scan to its source message. [Topic graph](https://traxis.zeadix.com/docs/guide/panels/topicGraph.html) · [Raw](https://traxis.zeadix.com/docs/guide/panels/raw.html) · [Full size](docs/images/projects/misc-ros2.webp) | Compare the planned route with odometry. [Robot navigation](https://traxis.zeadix.com/docs/guide/panels/navigation.html) · [Full size](docs/images/projects/amr.webp) |

### Vehicles and energy

| APA parking assist | HAVP memory parking |
| --- | --- |
| [![APA parking assist · 17.5 s](docs/images/projects/apa.webp)](https://traxis.zeadix.com/app/?sample=apa&lang=en&skin=studio&theme=light&t=17.5) | [![HAVP memory parking · 22 s](docs/images/projects/havp.webp)](https://traxis.zeadix.com/app/?sample=havp&lang=en&skin=cloud&theme=dark&t=22) |
| 17.5 s · Find the obstacle that pauses parking at 42%. [Smart parking](https://traxis.zeadix.com/docs/guide/panels/driveParking.html) · [Full size](docs/images/projects/apa.webp) | 22 s · Check who controls steering and speed in reverse. [Driving mode](https://traxis.zeadix.com/docs/guide/panels/driveMode.html) · [Full size](docs/images/projects/havp.webp) |

| Highway NOA | Urban NOA |
| --- | --- |
| [![Highway NOA · 10.5 s](docs/images/projects/highway-noa.webp)](https://traxis.zeadix.com/app/?sample=highway-noa&lang=en&skin=cockpit&theme=dark&t=10.5) | [![Urban NOA · 13 s](docs/images/projects/urban-noa.webp)](https://traxis.zeadix.com/app/?sample=urban-noa&lang=en&skin=paper&theme=light&t=13) |
| 10.5 s · Check automatic lane change (ALC) in 3D. [Driving functions](https://traxis.zeadix.com/docs/guide/panels/driveFunctions.html) · [Full size](docs/images/projects/highway-noa.webp) | 13 s · Trace the warning at 11 s and braking at 12 s. [Driving timeline](https://traxis.zeadix.com/docs/guide/panels/driveTimeline.html) · [Full size](docs/images/projects/urban-noa.webp) |

| Driver takeover | Fleet GPS recovery |
| --- | --- |
| [![Driver takeover · 16 s](docs/images/projects/takeover.webp)](https://traxis.zeadix.com/app/?sample=takeover&lang=en&skin=studio&theme=light&t=16) | [![Fleet GPS recovery · 23 s](docs/images/projects/gps-recovery.webp)](https://traxis.zeadix.com/app/?sample=gps-recovery&lang=en&skin=cloud&theme=dark&t=23) |
| 16 s · Measure the delay between request and steering. [Takeovers and incidents](https://traxis.zeadix.com/docs/guide/panels/driveEvents.html) · [Full size](docs/images/projects/takeover.webp) | 23 s · Compare the turn with the recovered GPS track. [Map](https://traxis.zeadix.com/docs/guide/panels/map.html) · [Full size](docs/images/projects/gps-recovery.webp) |

| Urban emergency braking | Motorcycle cornering |
| --- | --- |
| [![Urban emergency braking — When does braking begin as the gap closes?](docs/images/projects/aeb.webp)](https://traxis.zeadix.com/app/?sample=aeb&t=19.6&lang=en&skin=cockpit&theme=dark) | [![Motorcycle cornering — Compare lean angle and wheel speeds.](docs/images/projects/motorcycle.webp)](https://traxis.zeadix.com/app/?sample=motorcycle&t=11.95&lang=en&skin=cloud&theme=light) |
| When does braking begin as the gap closes? [Driver assistance](https://traxis.zeadix.com/docs/guide/panels/demoAssist.html) · [Full size](docs/images/projects/aeb.webp) | Compare lean angle and wheel speeds. [Cockpit](https://traxis.zeadix.com/docs/guide/panels/demoCockpit.html) · [Vehicle status](https://traxis.zeadix.com/docs/guide/panels/demoWheels.html) · [Full size](docs/images/projects/motorcycle.webp) |

| Regenerative braking | CAN bus decoding |
| --- | --- |
| [![Regenerative braking — Check power flow and all 96 cells.](docs/images/projects/regen.webp)](https://traxis.zeadix.com/app/?sample=regen&t=19.8&lang=en&skin=paper&theme=light) | [![CAN bus decoding — Match raw bytes to a decoded signal.](docs/images/projects/can.webp)](https://traxis.zeadix.com/app/?sample=can&t=19.6&lang=en&skin=studio&theme=dark) |
| Check power flow and all 96 cells. [Battery power](https://traxis.zeadix.com/docs/guide/panels/demoPower.html) · [Cells](https://traxis.zeadix.com/docs/guide/panels/demoCells.html) · [Full size](docs/images/projects/regen.webp) | Match raw bytes to a decoded signal. [CAN frames](https://traxis.zeadix.com/docs/guide/panels/demoBus.html) · [DBC decoder](https://traxis.zeadix.com/docs/guide/panels/demoDbc.html) · [Full size](docs/images/projects/can.webp) |

### Arms and tactile sensing

| Vision-guided grasp | Six-axis robot arm |
| --- | --- |
| [![Vision-guided grasp — Check the wrist camera when the gripper closes.](docs/images/projects/grasp.webp)](https://traxis.zeadix.com/app/?sample=grasp&lang=en&skin=cloud&theme=light&t=6) | [![Six-axis robot arm — Inspect joint limits and tool pose.](docs/images/projects/arm.webp)](https://traxis.zeadix.com/app/?sample=arm&lang=en&skin=cockpit&theme=light&t=7) |
| Check the wrist camera when the gripper closes. [Camera wall](https://traxis.zeadix.com/docs/guide/panels/wall.html) · [Gripper](https://traxis.zeadix.com/docs/guide/panels/gripper.html) · [Episode](https://traxis.zeadix.com/docs/guide/panels/episode.html) · [Full size](docs/images/projects/grasp.webp) | Inspect joint limits and tool pose. [Joint tracking](https://traxis.zeadix.com/docs/guide/panels/jointplot.html) · [Tool pose](https://traxis.zeadix.com/docs/guide/panels/endpose.html) · [Full size](docs/images/projects/arm.webp) |

| Robot arm force control | Mobile manipulation |
| --- | --- |
| [![Robot arm force control — Follow the contact force across six axes.](docs/images/projects/force.webp)](https://traxis.zeadix.com/app/?sample=force&t=18.32&lang=en&skin=paper&theme=light) | [![Mobile manipulation — Track the tool as the base moves.](docs/images/projects/mobile-pick.webp)](https://traxis.zeadix.com/app/?sample=mobile-pick&t=12&lang=en&skin=cloud&theme=light) |
| Follow the contact force across six axes. [Joint motion](https://traxis.zeadix.com/docs/guide/panels/demoJointCurve.html) · [Full size](docs/images/projects/force.webp) | Track the tool as the base moves. [Mobile manipulation](https://traxis.zeadix.com/docs/guide/panels/proR8.html) · [Full size](docs/images/projects/mobile-pick.webp) |

| Dual-arm handoff | Dual-arm handoff |
| --- | --- |
| [![Dual-arm handoff — Inspect pressure at each fingertip.](docs/images/projects/bimanual-alt.webp)](https://traxis.zeadix.com/app/?sample=bimanual&lang=en&skin=cloud&theme=light&t=4&layout=demo:bimanual:1) | [![Dual-arm handoff — Compare both hands during the transfer.](docs/images/projects/bimanual.webp)](https://traxis.zeadix.com/app/?sample=bimanual&t=12&lang=en&skin=cockpit&theme=dark) |
| Inspect pressure at each fingertip. [Hand & touch](https://traxis.zeadix.com/docs/guide/panels/proR7.html) · [Full size](docs/images/projects/bimanual-alt.webp) | Compare both hands during the transfer. [Dual-arm coordination](https://traxis.zeadix.com/docs/guide/panels/proR6.html) · [Full size](docs/images/projects/bimanual.webp) |

### Legged robots and humanoids

| Quadruped inspection | Biped weight transfer |
| --- | --- |
| [![Quadruped inspection — Which feet carry the load?](docs/images/projects/quadruped.webp)](https://traxis.zeadix.com/app/?sample=quadruped&t=12.08&lang=en&skin=cloud&theme=dark) | [![Biped weight transfer — Compare forces during single support.](docs/images/projects/biped.webp)](https://traxis.zeadix.com/app/?sample=biped&t=12.5&lang=en&skin=studio&theme=light) |
| Which feet carry the load? [Foot contacts](https://traxis.zeadix.com/docs/guide/panels/proR1.html) · [Full size](docs/images/projects/quadruped.webp) | Compare forces during single support. [Support & balance](https://traxis.zeadix.com/docs/guide/panels/proR4.html) · [Full size](docs/images/projects/biped.webp) |

| Hexapod walk | Humanoid and dual arms |
| --- | --- |
| [![Hexapod walk — Watch the middle leg sensor resume reporting.](docs/images/projects/hexapod.webp)](https://traxis.zeadix.com/app/?sample=hexapod&lang=en&skin=paper&theme=light&t=14) | [![Humanoid and dual arms — Compare hand paths and full-body joint states.](docs/images/projects/humanoid.webp)](https://traxis.zeadix.com/app/?sample=humanoid&lang=en&skin=paper&theme=light&t=7) |
| Watch the middle leg sensor resume reporting. [Actuators](https://traxis.zeadix.com/docs/guide/panels/proC2.html) · [Full size](docs/images/projects/hexapod.webp) | Compare hand paths and full-body joint states. [Tool paths](https://traxis.zeadix.com/docs/guide/panels/toolpath.html) · [Attitude and balance](https://traxis.zeadix.com/docs/guide/panels/robotstate.html) · [Full size](docs/images/projects/humanoid.webp) |

### Mobile bases and loads

| Wheel-legged crossing | Tracked ascent |
| --- | --- |
| [![Wheel-legged crossing — Follow each wheel as it clears the obstacle.](docs/images/projects/wheel-leg.webp)](https://traxis.zeadix.com/app/?sample=wheel-leg&lang=en&skin=studio&theme=light&t=12.08) | [![Tracked ascent — Compare left and right drive loads on the slope.](docs/images/projects/tracked.webp)](https://traxis.zeadix.com/app/?sample=tracked&lang=en&skin=cockpit&theme=light&t=12.08) |
| Follow each wheel as it clears the obstacle. [Wheel & leg motion](https://traxis.zeadix.com/docs/guide/panels/proR5.html) · [Full size](docs/images/projects/wheel-leg.webp) | Compare left and right drive loads on the slope. [Actuators](https://traxis.zeadix.com/docs/guide/panels/proC2.html) · [Full size](docs/images/projects/tracked.webp) |

| Omnidirectional base | Quadruped load shift |
| --- | --- |
| [![Omnidirectional base — Check heading and speed during lateral motion.](docs/images/projects/omni.webp)](https://traxis.zeadix.com/app/?sample=omni&t=11&lang=en&skin=paper&theme=dark) | [![Quadruped load shift — Inspect the extra load on the front left foot.](docs/images/projects/quad-load.webp)](https://traxis.zeadix.com/app/?sample=quad-load&lang=en&skin=cloud&theme=light&t=13) |
| Check heading and speed during lateral motion. [Base path](https://traxis.zeadix.com/docs/guide/panels/demoPath.html) · [Attitude](https://traxis.zeadix.com/docs/guide/panels/demoImu.html) · [Full size](docs/images/projects/omni.webp) | Inspect the extra load on the front left foot. [Foot contacts](https://traxis.zeadix.com/docs/guide/panels/proR1.html) · [Plot](https://traxis.zeadix.com/docs/guide/panels/plot.html) · [Full size](docs/images/projects/quad-load.webp) |

### Aircraft and flight control

| Quadrotor survey | Quadrotor survey |
| --- | --- |
| [![Quadrotor survey — Follow the gimbal through a waypoint turn.](docs/images/projects/quad-flight.webp)](https://traxis.zeadix.com/app/?sample=quad-flight&t=14&lang=en&skin=studio&theme=dark) | [![Quadrotor survey — Compare stick input and motor speeds.](docs/images/projects/quad-flight-alt.webp)](https://traxis.zeadix.com/app/?sample=quad-flight&lang=en&skin=cockpit&theme=light&t=14&layout=demo:quad-flight:1) |
| Follow the gimbal through a waypoint turn. [Flight display](https://traxis.zeadix.com/docs/guide/panels/proA1.html) · [Gimbal & FOV](https://traxis.zeadix.com/docs/guide/panels/proA4.html) · [Full size](docs/images/projects/quad-flight.webp) | Compare stick input and motor speeds. [RC inputs](https://traxis.zeadix.com/docs/guide/panels/proC3.html) · [Flight events](https://traxis.zeadix.com/docs/guide/panels/proA3.html) · [Full size](docs/images/projects/quad-flight-alt.webp) |

| Drone crosswind recovery | Fixed-wing mission |
| --- | --- |
| [![Drone crosswind recovery — Relate crosswind to drift and roll.](docs/images/projects/gust-flight.webp)](https://traxis.zeadix.com/app/?sample=gust-flight&t=15&lang=en&skin=cockpit&theme=light) | [![Fixed-wing mission — Compare altitude and ground track in a turn.](docs/images/projects/fixed-wing.webp)](https://traxis.zeadix.com/app/?sample=fixed-wing&t=14&lang=en&skin=cloud&theme=light) |
| Relate crosswind to drift and roll. [Wind](https://traxis.zeadix.com/docs/guide/panels/proC4.html) · [Map](https://traxis.zeadix.com/docs/guide/panels/map.html) · [Full size](docs/images/projects/gust-flight.webp) | Compare altitude and ground track in a turn. [Route & altitude](https://traxis.zeadix.com/docs/guide/panels/proA2.html) · [Full size](docs/images/projects/fixed-wing.webp) |

### Marine navigation and sonar

| Catamaran survey | Catamaran survey |
| --- | --- |
| [![Catamaran survey — Follow heading and depth as the boat turns.](docs/images/projects/usv.webp)](https://traxis.zeadix.com/app/?sample=usv&t=13&lang=en&skin=studio&theme=dark) | [![Catamaran survey — Compare port and starboard thrust commands.](docs/images/projects/usv-alt.webp)](https://traxis.zeadix.com/app/?sample=usv&lang=en&skin=cloud&theme=light&t=13&layout=demo:usv:1) |
| Follow heading and depth as the boat turns. [Navigation bridge](https://traxis.zeadix.com/docs/guide/panels/proM1.html) · [Full size](docs/images/projects/usv.webp) | Compare port and starboard thrust commands. [Helm & propulsion](https://traxis.zeadix.com/docs/guide/panels/proM2.html) · [RC inputs](https://traxis.zeadix.com/docs/guide/panels/proC3.html) · [Full size](docs/images/projects/usv-alt.webp) |

| Harbor encounters | Survey boat over a shoal |
| --- | --- |
| [![Harbor encounters — Check the distance to nearby vessels.](docs/images/projects/harbor-ais.webp)](https://traxis.zeadix.com/app/?sample=harbor-ais&t=15&lang=en&skin=cloud&theme=light) | [![Survey boat over a shoal — Match sonar echoes to the depth profile.](docs/images/projects/shoal.webp)](https://traxis.zeadix.com/app/?sample=shoal&t=15&lang=en&skin=cloud&theme=dark) |
| Check the distance to nearby vessels. [AIS encounters](https://traxis.zeadix.com/docs/guide/panels/proM3.html) · [Full size](docs/images/projects/harbor-ais.webp) | Match sonar echoes to the depth profile. [Sonar](https://traxis.zeadix.com/docs/guide/panels/proM5.html) · [Depth profile](https://traxis.zeadix.com/docs/guide/panels/proM4.html) · [Full size](docs/images/projects/shoal.webp) |

## Local development

> **[Download the latest desktop release](https://traxis.zeadix.com/en/download/)** You can run and package it locally. Online updates are off in local builds by default. Nine full-resolution streams with dense point clouds can still miss update targets under load. [Test conditions](docs/dev-plan.md)

### Web viewer

Use Node.js 22.18+ and pnpm 10. The prebuilt WASM modules let you start without Rust or a backend. Run Bash commands from the repository root. Keep the server running in a separate terminal and stop it with `Ctrl+C`.

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile
python3 scripts/restore-fixtures.py
pnpm --dir apps/web dev --port 5183 --strictPort
```

[Viewer](http://localhost:5183/?lang=en) · [Driver takeover](http://localhost:5183/?sample=takeover&t=16&lang=en) · [Multi-camera drive](http://localhost:5183/?lang=en&sample=fusion) · [Urban LiDAR point cloud](http://localhost:5183/?lang=en&sample=lidar) · [Video decoding](http://localhost:5183/?lang=en&pkg=/samples/drive)

The desktop app and browser tests use port 5183. Keep private XVP directories in `apps/web/.dev-samples/my-drive/` and open `?pkg=/my-drive`. Development and preview serve these files locally. Keep them out of `public/` and never expose the server to the internet.

### Website and Cloudflare Pages

Run `pnpm --dir website dev` for the [website alone](http://127.0.0.1:5192/). To preview the viewer, examples and tutorials together, build first.

```sh
test -d website || git clone https://github.com/zeadix/traxis-website.git website
pnpm install --frozen-lockfile
pnpm --dir website build
pnpm --dir website preview
```

[Local preview](http://127.0.0.1:5194/en/) · [Pages configuration](https://github.com/zeadix/traxis-website)

Use the language menu to switch languages or restore automatic selection. On an unprefixed URL, Pages checks the language parameter, your saved preference, the region of your IP address and your browser languages in that order. English is the fallback.

### Rust CLI and live relay

Install stable Rust. The CLI retains the original name `xvdata`. The following example inspects a package and connects a relay to a WebSocket source.

```sh
cargo run --locked -p xv-cli -- --help
cargo run --locked -p xv-cli -- inspect apps/web/public/samples/drive
```

```sh
cargo run --release --locked -p xvp-agent -- --connect ws://127.0.0.1:9097 --serve 127.0.0.1:9120
```

### Desktop development

For Debian or Ubuntu, install the native build tools first. On other systems follow the [desktop checklist](docs/desktop-release-checklist.md).

```sh
sudo apt-get update
sudo apt-get install -y build-essential pkg-config libssl-dev libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf rpm file jq xvfb
```

```sh
pnpm install --frozen-lockfile
(cd apps/desktop && pnpm exec tauri dev)
```

### Rebuild WASM after Rust changes

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --locked

pnpm --dir apps/web build:wasm
pnpm --dir apps/web check:wasm
```

## Build and packaging

Run `pnpm package` for a local desktop build. The [release workflow](.github/workflows/release.yml) publishes signed updates, installers and portable builds for Windows, Intel Macs and Linux. The additional tools below are built locally from source.

```sh
pnpm package:desktop
pnpm package:desktop --bundles deb
pnpm package:cli
pnpm package:agent
pnpm package:sdk
pnpm package:verify
pnpm package
```

Desktop installers go to `target/release/bundle/` and other packaged artifacts to `target/packages/`. Set `CARGO_TARGET_DIR` to change the output root. Build the website separately with `pnpm --dir website build`.

### Preview the embedded interface locally

```sh
pnpm --dir apps/web check:wasm
pnpm --dir apps/web build
mkdir -p target/packages
pnpm --dir apps/web preview --host 127.0.0.1 --port 5297 --strictPort
```

[Preview](http://127.0.0.1:5297/?pkg=/samples/drive&lang=en) · [Static hosting and HTTP Range](deploy/README.md)


### CLI archive and smoke test

```sh
cargo build --release --locked -p xv-cli
target/release/xvdata --version
```

```sh
host=$(rustc -vV | awk '/^host:/ {print $2}')
version=$(target/release/xvdata --version | awk '{print $2}')
archive=$(bash packaging/make-cli-archive.sh "$host" target/release/xvdata "$version" "$PWD/target/packages")
echo "$archive"

smoke=$(mktemp -d)
tar -xf "$archive" -C "$smoke"
bash packaging/smoke-cli.sh "$smoke/xvdata-$version-$host/xvdata" "$version"
```

### Desktop installers and updates

```sh
pnpm package:desktop
```

Open **About traxis** at the bottom right of the start page or click the version in the workspace toolbar. Contact the author [Kunpeng Wang](mailto:msr.rsm@qq.com), copy the email address, visit the website, [browse the source](https://github.com/zeadix/traxis), [report an issue](https://github.com/zeadix/traxis/issues), or read the [MIT License](LICENSE) offline. The gear in the top right opens the app settings.

With a feed and public key configured, desktop checks daily, supports stable and beta releases and verifies signatures before installation. See [packaging](packaging/README.md).

### Remote recording on Linux

From the extracted `traxis-agent` directory, test with synthetic data before sourcing the matching ROS environment. The second recording splits at 10 minutes or 4 GB.

```sh
./traxis-agent record --source synthetic --seconds 5 -o ./sample
source /opt/ros/humble/setup.bash
./traxis-agent record --source ros2 --topics /tf,/tf_static,/odom --split-duration 10m --split-size 4GB -o ./captures
```

For lossless compression of recorded message blocks, add `--compression zstd` to `record` or `manage`. The default is `none`. Test CPU headroom and queue depth on the device before enabling compression. This option leaves video encoding unchanged.

Camera topics keep their original messages by default. In **Device recording → Camera policies**, opt into JPEG, H.264 or HEVC per topic, cap dimensions and frame rate, or retain both the source and a smaller copy. Transcoding uses FFmpeg on the device. Events always capture originals within the available memory window.

HTTP playback requests just the keyframe pages when paused at a video keyframe. New native XVP conversions can also share verified identical video pages across relayed camera topics. Savings depend on duplicate content. The encoded bitrate and independent tracks are preserved.

For lossless MCAP conversion, select `--compression fast`, `balanced` (default) or `compact`. Use `--format bundle` for a single file that supports HTTP range requests.

For viewer control, configure the token, origin and port in the [agent guide](crates/xvp-agent/README.md), start `manage` and open device recording. Sources include ROS 1, ROS 2, Foxglove WebSocket and rosbridge. After interruption, `./traxis-agent recover damaged -o recovered.xvp` copies complete chunks into a new package.

### Convert, validate and download

With one or two logical CPUs available to the process, both scripts automatically lower the priority of conversion and validation and process one file at a time. This leaves more CPU time for playback, though conversion can take longer. If the system denies the automatic priority change, the scripts warn and keep the single-file limit. With more CPUs or an unknown count, they keep the current priority and process up to two files at once.

Use `--background` to request lower priority on any machine or `--foreground` to keep the current priority. Choose one. An explicit `--jobs` overrides the file limit in either mode. Output quality and validation stay the same.

```sh
./scripts/mcap-to-xvp.sh drive.mcap output.xvp
./scripts/batch-convert.sh ./recordings ./converted --jobs 2 --resume --report report.csv
./scripts/validate.sh output.xvp
python3 scripts/pull.py http://127.0.0.1:9121 RECORDING_ID downloaded.xvp
```

### Documentation and SDKs

```sh
export XV_CLI="$PWD/target/release/xvdata"
pnpm --filter @xvdata/docs-site check
pnpm --filter @xvdata/docs-site build
pnpm --filter @xvdata/docs-site preview
```

Activate a Python virtual environment before building the wheel. The final commands pack the viewer and extension scaffold locally.

```sh
python -m pip install 'maturin>=1.5,<2'
maturin develop --release -m crates/xvdata-py/Cargo.toml
maturin build --release -m crates/xvdata-py/Cargo.toml -o target/wheels
```

```sh
mkdir -p target/packages
pnpm --dir packages/viewer pack --pack-destination "$PWD/target/packages"
pnpm --dir packages/create-xvdata-extension pack --pack-destination "$PWD/target/packages"
```

## Tests

```sh
pnpm --dir apps/web test:unit
pnpm --dir apps/web check:i18n
pnpm --dir apps/web check:tokens
pnpm --dir apps/web check:contrast
pnpm --dir apps/web check:inline

cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --exclude xv-desktop
cargo test -p xv-desktop
```

Run browser tests with the development server on port 5183. Build the viewer before checking CSP.

```sh
pnpm --dir apps/web exec playwright install chromium
pnpm --dir apps/web check:devserver
pnpm --dir apps/web e2e
pnpm --dir apps/web e2e:list
pnpm --dir apps/web exec node e2e/launch.mjs
pnpm --dir apps/web exec node e2e/telemetry.mjs
pnpm --dir apps/web exec node e2e/workspace-shell.mjs
pnpm --dir apps/web exec node e2e/sidebar-docks.mjs
pnpm --dir apps/web exec node e2e/timeline-transport.mjs
pnpm --dir apps/web exec node e2e/project-layout.mjs
pnpm --dir apps/web exec node e2e/launch-directory.mjs
pnpm --dir apps/web exec node e2e/workbench-modes.mjs
pnpm --dir apps/web exec node e2e/panel-catalog.mjs
pnpm --dir apps/web exec node e2e/map.mjs
pnpm --dir apps/web e2e:all

pnpm --dir apps/web check:csp

XV_CSP_PORT=5289 pnpm --dir apps/web check:csp dist telemetry.mjs
```

This offline check of the recorded nine-stream benchmarks returns 1 for known misses. See the `failed` column.

```sh
node apps/web/scripts/check-nine.mjs --check docs/perf/2026-12-18/nine-retest
```

```sh
pnpm --dir website build
pnpm --dir website test
node apps/web/scripts/capture-portal.mjs --readme --check
```

## Using traxis

### Start page and layouts

The start page lists 47 synthetic projects. The browser generates 35 on demand. Eleven use existing sample packages. Camera replay offers three published single-file XVP profiles plus a local 9 × 1080p30 profile. Choose a card for its recommended layout or a recent project to resume your draft. Press `Esc` to enter the workspace. Click the traxis logo to return. To change the interface language, open the globe menu to the right of the light/dark toggle.

Of the 47 examples, 41 show instruments for the device or signals involved. The six ROS examples focus on messages, images and spatial data. Use **Panels** on the left to add a view, **Topics** to find the source signal and **Layouts** to switch views. Resizing the window preserves docks you moved or closed.

Open **Featured** for tracking, A/B comparison, camera replay or fault diagnosis. Use **By feature** to find other projects. Each **Quick guide** links to a specific time and explains what to check. Reopen it from the timeline. **Hands-on labs** offers eight exercises, including recording, conversion, redaction and private library search. Progress stays on this device.

For local camera replay, run `cargo build --release -p xv-cli`, then `python3 -B tests/synth/gen_stream.py --missing` at the repository root. See the [generator instructions](tests/synth/README.md) for FFmpeg and Python requirements and the updated AMR and arm recordings. To try conversion with synthetic messages, install Python `mcap`, run `cargo build -p xv-cli` and then `python3 scripts/practice.py convert`.

On supported official sample cards, save a copy before disconnecting. Each file is verified against a pinned SHA-256 digest. You can recheck or delete a copy on the same card. You still need the desktop client or a loaded web application to open it.

Drag a window to split it or stack it as a tab. Workspaces can stack only with other workspaces. Use the plus and copy buttons to add one. Editing a template creates a personal copy. Import and export JSON from the layout list. Use `Ctrl+Z` to undo.

Use `Ctrl+K` to find panels, topics and fields. Topic search ignores case and surrounding spaces. `VhStAtE` matches `/vehicle/state`. Confirm with Enter. For custom devices, bind fields in panel settings and verify units. A multiplier of `3.6` converts m/s to km/h. Coordinate labels alone do not transform data.

[Basics](https://traxis.zeadix.com/docs/guide/basics.html) · [Projects](https://traxis.zeadix.com/docs/guide/projects.html) · [81 panels and tools](https://traxis.zeadix.com/en/panels/)

<details>
<summary>Local shortcuts for all 47 projects</summary>

| Project | What to inspect |
| --- | --- |
| [Crosswalk tracking](http://localhost:5183/?sample=tracking&lang=en) | Lost and reacquired tracks across views |
| [Detection A/B test](http://localhost:5183/?sample=regression&lang=en) | Align clocks and inspect missed and false detections |
| [Nine-camera replay](http://localhost:5183/?sample=streaming&lang=en) | H.264 · Streamed point cloud |
| [Sensor fault investigation](http://localhost:5183/?sample=faults&lang=en) | Clock drift, gaps and lost fixes |
| [Multi-file replay](http://localhost:5183/?sample=sequence&lang=en) | Three MCAPs, braking and a gap |
| [Fleet GPS recovery](http://localhost:5183/?sample=gps-recovery&lang=en) | Two vehicles, route deviation |
| [Raw protocol logs](http://localhost:5183/?sample=protocols&lang=en) | CAN + DBC · MAVLink · ULog · AIS |
| [Motor audio and video](http://localhost:5183/?sample=acoustics&lang=en) | Bearing rattle and vibration |
| [APA parking assist](http://localhost:5183/?sample=apa&lang=en) | Bay choice · Pause · Replan |
| [HAVP memory parking](http://localhost:5183/?sample=havp&lang=en) | Localization · Saved route · Park in |
| [Highway NOA](http://localhost:5183/?sample=highway-noa&lang=en) | Assistance · Lane change · Centering |
| [Urban NOA](http://localhost:5183/?sample=urban-noa&lang=en) | Crossing · Braking · Restart |
| [Driver takeover](http://localhost:5183/?sample=takeover&lang=en) | Request · Steering override · Brake |
| [Urban emergency braking](http://localhost:5183/?sample=aeb&lang=en) | Cockpit · Brake response · AEB |
| [Regenerative braking](http://localhost:5183/?sample=regen&lang=en) | 96 cells · Current · Motor |
| [Robot arm force control](http://localhost:5183/?sample=force&lang=en) | Joint angles · Wrist force and torque |
| [CAN bus decoding](http://localhost:5183/?sample=can&lang=en) | Raw frames · DBC · Decoded signals |
| [Omnidirectional base](http://localhost:5183/?sample=omni&lang=en) | Wheel speeds · Path · Attitude |
| [Steering and lane changes](http://localhost:5183/?sample=steering&lang=en) | Steering · Target vs. feedback · Wheels |
| [Motorcycle cornering](http://localhost:5183/?sample=motorcycle&lang=en) | Handlebars · Lean · Front and rear wheels |
| [Urban LiDAR point cloud](http://localhost:5183/?sample=lidar&lang=en) | 10 Hz synthetic scan · Intensity or height |
| [Multi-camera drive](http://localhost:5183/?sample=fusion&lang=en) | Four synced views · 3D point cloud · Object projection |
| [Multi-stream video decoding](http://localhost:5183/?sample=drive&lang=en) | Four color test patterns · PointCloud2 · XVP |
| [Six-axis robot arm](http://localhost:5183/?sample=arm&lang=en) | Joints · Tracking error · Tool pose |
| [Mobile navigation](http://localhost:5183/?sample=amr&lang=en) | Grid map · Plan · Odometry |
| [Vision-guided grasp](http://localhost:5183/?sample=grasp&lang=en) | Cameras · Gripper · Episode |
| [Humanoid and dual arms](http://localhost:5183/?sample=humanoid&lang=en) | Tool paths · Joints · Balance |
| [ROS2 mixed](http://localhost:5183/?sample=misc-ros2&lang=en) | LaserScan / Path / OccupancyGrid / TF: see the 2D trajectory and 3D scene panels |
| [ROS2 single-file bundle](http://localhost:5183/?sample=misc-ros2-bundle&lang=en) | The same mixed ROS 2 sample as one file: a single .xvp file is a whole package |
| [ROS markers](http://localhost:5183/?sample=markers-ros2&lang=en) | MarkerArray all types + car model |
| [ROS 2 images](http://localhost:5183/?sample=images-ros2&lang=en) | Color and depth image snapshots |
| [ROS 1 poses and messages](http://localhost:5183/?sample=simple-ros1&lang=en) | 3D position and heading · PoseStamped · Numbers and text |
| [ROS 2 messages](http://localhost:5183/?sample=simple-ros2&lang=en) | Message structure · raw data |
| [Quadruped inspection](http://localhost:5183/?sample=quadruped&lang=en) | Contact forces · Gait timing |
| [Wheel-legged crossing](http://localhost:5183/?sample=wheel-leg&lang=en) | Rolling · Stepping · Landing |
| [Tracked ascent](http://localhost:5183/?sample=tracked&lang=en) | Drive sides · Attitude |
| [Hexapod walk](http://localhost:5183/?sample=hexapod&lang=en) | Support patterns · Dropout |
| [Dual-arm handoff](http://localhost:5183/?sample=bimanual&lang=en) | Tool poses · Touch |
| [Mobile manipulation](http://localhost:5183/?sample=mobile-pick&lang=en) | Base motion · Tool error |
| [Quadruped load shift](http://localhost:5183/?sample=quad-load&lang=en) | Front-left load · Balance recovery |
| [Biped weight transfer](http://localhost:5183/?sample=biped&lang=en) | Stance transitions · Foot forces |
| [Quadrotor survey](http://localhost:5183/?sample=quad-flight&lang=en) | Flight display · Gimbal |
| [Fixed-wing mission](http://localhost:5183/?sample=fixed-wing&lang=en) | Attitude · Airspeed · Altitude |
| [Catamaran survey](http://localhost:5183/?sample=usv&lang=en) | Helm · Twin propulsion |
| [Harbor encounters](http://localhost:5183/?sample=harbor-ais&lang=en) | AIS targets · History |
| [Drone crosswind recovery](http://localhost:5183/?sample=gust-flight&lang=en) | Wind gust · Cross-track error |
| [Survey boat over a shoal](http://localhost:5183/?sample=shoal&lang=en) | Multibeam sonar · Speed reduction |

</details>

[Full walkthrough in Chinese](README.zh-CN.md#启动页与项目布局)

### Driving and parking

Open [APA parking assist at 17.5 s](http://localhost:5183/?sample=apa&lang=en&t=17.5) locally. Compare the obstacle in the overhead and 3D views. The car is reversing into B23 and pauses at 42%. Play to 27 s to see the car finish parking after replanning, with 0 m remaining. In the steering wheel settings, choose **Cockpit** to show the speedometer and pedals.

Under **Panels → Automotive**, add **Driving mode**, **Driving functions**, **Smart parking**, **Driving timeline** or **Takeovers and incidents**. Check who controls steering and speed separately from the active function, phase and reason.

- **Panel settings → Signal mapping** lets you assign a topic, a dotted field path and one value per line, such as `1=SEARCHING`. Check the schema first. The value `4` means manual in Autoware `ControlModeReport.mode`, remote operation in `OperationModeState.mode` and emergency mode in Apollo `Chassis.driving_mode`. You can save profiles locally or load presets from extensions via `contributes.drivingProfiles`.
- **Scan loaded recording range** covers only the current window of a segmented recording. Expired reports leave gaps. Check for partial results before exporting. A scan covers up to 250,000 messages, 128 MiB of payloads and 24,000 state intervals.
- In the event JSON, `log_time_ns` is the original log time and `workspace_time_ns` includes the comparison offset. Both are nanosecond strings.

### Cameras and LiDAR

The 30-second street scene runs at 10 Hz with four 800 × 450 cameras. Seek to 14 s for the crossing or 24 s for oncoming traffic. Use the 3D control on the camera wall to toggle projections. Geometric overlays can include occluded objects. In the LiDAR example, switch between height and intensity on `/lidar/points`. Both layouts keep steering and the speed plot visible.

The render monitor reports actual refresh rates and fallback reasons. Automatic 3D rendering tries WebGPU, WebGL2 and Canvas 2D in order. WebCodecs alone does not confirm hardware decoding. Each 3D panel can follow the app theme or use custom colors.

### Robot playback

[Mobile navigation](http://localhost:5183/?lang=en&sample=amr) · [Six-axis robot arm](http://localhost:5183/?lang=en&sample=arm) · [Vision-guided grasp](http://localhost:5183/?lang=en&sample=grasp) · [Humanoid and dual arms](http://localhost:5183/?lang=en&sample=humanoid)

Load a local URDF with meshes, a bundled `robot.urdf` or a model description topic. Choose TF, forward kinematics or TF with joint fallback. A recording with only `/joint_states` still needs the matching model. Check the four synthetic recordings with `node tests/synth/check-robots.mjs`. Run these tests with the development server active.

```sh
(cd apps/web
node e2e/project-layout.mjs
node e2e/robot-model.mjs
node e2e/robot-indexed.mjs
node e2e/robot-preferences.mjs
node e2e/robot-workspaces.mjs
)
```

### Review a drive

[Engineering workspace](http://localhost:5183/?lang=en&pkg=/samples/drive&desk=engineering&t=15&skin=studio&theme=light) · [Focus mode](http://localhost:5183/?lang=en&pkg=/samples/drive&desk=focus&t=15)

![Point cloud, camera test patterns and plots at 15 s](docs/images/workbench.png)

The test patterns help check video synchronization. Double-click a camera to enlarge it or drag its title to swap positions.

Select **Layouts → Auto → From signals**. In **Signal analysis**, choose `speed_kph` on `/vehicle/state`. Enter `above 30 for 2 s` and select **Find events**. Select the third of five matches, then choose **Event track → Loop interval** to replay 12.4–17.6 s.

![Third speed event and loop selection](docs/images/review-event.png)

### Open your own recordings

Use **Open → Play multiple XVP or MCAP segments** to load a sequence on one clock. Each MCAP file needs a chunk index, matching channel definitions and a distinct time range. Open overlapping recordings separately. A combined index above the 128 MiB estimate requires a smaller batch or conversion to XVP.

For XVP, select up to 256 sealed files together. To serve a remote sequence, run `python3 scripts/xvp-sequence.py SEALED_DIRECTORY` and open the HTTP URL of **session.xvseq** next to those files. Traxis orders the segments by recording time and preloads the next index. Use matching channels, non-overlapping times and relative paths under one origin.

For remote capture, save a task in **Device recording** and choose the topics to collect. The [recording agent](crates/xvp-agent/README.md) can also create one independent XVP file per sealed segment with `--archive DIR`. Allow space for both copies.

Drop a local MCAP or ROS 1 bag into the viewer or use `Ctrl+O` (macOS `⌘O`). Processing stays on the device. Indexed MCAPs load in sections. Convert unindexed files larger than 64 MiB or files with a chunk larger than 64 MiB before or after decompression using the CLI. Choose a fresh output path.

```sh
cargo build --release -p xv-cli
target/release/xvdata convert recording.mcap -o out --video --codec avc
target/release/xvdata convert recording.mcap -o original.xvp --format bundle --compression balanced
target/release/xvdata verify original.xvp --source recording.mcap
target/release/xvdata benchmark original.xvp
target/release/xvdata validate out
target/release/xvdata serve out --port 8080
```

[Open converted recording](http://localhost:5183/?lang=en&pkg=http://127.0.0.1:8080)

Use **Data source → Track analysis** to see message counts, average frequency and stored block sizes without reading the payloads. Compression ratios describe XVP blocks. For a windowed MCAP, the figures cover only the active window. **Tools → Render monitor** exports up to 60 samples of rendering metrics as JSON, without topic names or source URLs.

The benchmark samples local block reads with the OS cache enabled. To recover a truncated directory at the end of a single file, write to a fresh path. Recovery requires intact entries and payloads and rejects appended generations.

```sh
target/release/xvdata repair truncated.xvp -o recovered.xvp
target/release/xvdata verify recovered.xvp
```

Use `-o recording.xvp --format bundle` for one file. For ROS 2 DB3, use the CLI or desktop converter. See `python3 tools/xvimport.py --help` for CSV, Parquet, Arrow, BLF, ASC and MF4. For live data connect rosbridge, Foxglove Bridge or an XVP stream.

Local MAVLink, PX4 ULog, NMEA 0183/2000, AIS and candump imports accept up to 250,000 messages and 64 MiB each for input and decoded data. A companion DBC file can be up to 2 MiB.

### Maps and GPS

The map detects `NavSatFix`, `LocationFix` and latitude/longitude pairs. Bind fields manually to overlay up to eight tracks. Click a track to seek. The default grid is offline. Online tile providers can see the area you view.

The footer counts duplicate timestamps and measures travel within the loaded window. Choose **Next fix after gap** to jump to the first valid fix after an outage. The distance excludes gaps and invalid intervals.

### Multi-camera streaming

Create reduced-width preview tracks in a new directory. The converter reads the recording twice.

```sh
python3 scripts/camera-preview.py recording.mcap drive-web --cli target/release/xvdata --width 640
target/release/xvdata serve drive-web --port 8081
```

Open `http://127.0.0.1:8081` in the viewer. Deploy `preview/` with the main package. Double-click a tile to inspect the original. Pixel readings and snapshots use the displayed resolution.

### Compare and share

Open the event center to scan the recording for gaps, warnings and signal conditions. Review incomplete topics before exporting. Filter the report, add a conclusion and attach up to six images. Check screenshots for sensitive content.

In the event center, group up to eight conditions across rows. For `(A OR B) AND C`, start the first expression with `(`, end the second with `)` and select the operators on rows two and three. Without parentheses AND takes precedence.

Projects and favorites are local to your device. The optional team index shares metadata and annotations. Run `python3 scripts/team-index.py index.sqlite` for local administration. For multiple users, put it behind an authenticated same-origin proxy, configure `--roles roles.json` and set `TRAXIS_TEAM_PROXY_SECRET` to a random secret of at least 32 ASCII characters. The proxy must overwrite both `X-Traxis-Proxy` and `X-Traxis-User` with the shared secret and authenticated user ID. Roles are `reader`, `editor` and `admin`. Administrators can restore up to 32 previous revisions. Forward `If-None-Match` and `X-Traxis-Delta` to refresh only changed rows. Use `--backup NEW_FILE` for a separate snapshot. Verify and restore it with `python3 scripts/team-index.py fresh.sqlite --restore-from NEW_FILE`. The destination must be new. Check roles before serving the restored database.

Align two recordings by start, peak or manual offset. The second source uses `B = A − offset`. Check source URLs, layout text and signal fields before sharing. Links carry no media or annotations. Recipients need access to the data. Export annotations as JSON if saving fails.

#### Private team recordings

In a self-hosted web workspace, open **Recordings and events → Team index → Private team recordings**. Search filenames and tags, upload a single-file XVP or indexed MCAP as an editor, and open results in the range-based player. Editors can retag their uploads and create seven-day bookmarks. Administrators can remove recordings. A bookmark opens a time interval for signed-in team members who already have access to the original recording. Upload a PNG thumbnail up to 512 KiB and 1,024 pixels per side. Share a layout by uploading its exported JSON. The service retains docking geometry, supported display settings, and topic bindings.

Run the optional service with Python 3.10+ and a private directory outside the checkout and website root.

```sh
python3 scripts/cloud-recordings.py /srv/traxis-private --roles /etc/traxis/roles.json
```

- Start the service with `TRAXIS_CLOUD_PROXY_SECRET` set to a random secret of at least 32 ASCII characters. The roles file maps verified user IDs to `reader`, `editor` or `admin`, as in `{"alex":"editor","lee":"reader","sam":"admin"}`. Changes apply on the next request.
- Serve the workspace over HTTPS behind an authenticated same-origin reverse proxy. Preserve and route `/cloud/api/` and `/cloud/media/` to `127.0.0.1:8766`. Replace browser-provided `X-Traxis-User` and `X-Traxis-Proxy` with the verified identity and the server-side secret. Forward `Range` and `If-Range` and disable intermediary caching for these paths. Restrict writes to the authenticated workspace origin. Set proxy body and timeout limits for your intended upload sizes.
- Data files are stored on the host volume in `objects/`. Metadata and access audit entries are stored in `recordings.sqlite`. Defaults are 1 GiB per recording, 20 GiB of recordings per service and two concurrent uploads. Use `--max-upload-bytes` and `--quota-bytes` to adjust them. Include the database and object directory in private backups. The separate read-only `s3://` source can open recordings from an object store.
- To share a filtered copy, export selected XVP topics and time bounds with `xvdata export-mcap --topics … --t0 … --t1 … --strip-metadata`, then review and upload the output. The option removes source channel metadata, auxiliary metadata and attachments. Topic names, schemas and fields within the selected messages are retained. The exporter excludes XVP video and image tracks. A bookmark only controls playback position and range.
- For field-level filtering of JSON-encoded topics, use `xvdata export-mcap source.xvp --redact-json policy.json -o share.mcap`. A policy such as `{"/drive":["/speed","/actors/*/id"]}` keeps speed and each actor ID. A path to a parent keeps its full subtree. Topic names, sequence numbers, and timestamps remain. Redacted channels are exported without a schema. Each path must match at least once in the export window. Select a new output file and inspect its retained fields before sharing.
- For binary topics, use `xvdata export-mcap source.xvp --redact-fields policy.json -o share.mcap` with the same allowlist. For example, `{"/odom":["/pose/pose/position/x"]}` keeps only the ROS pose's x coordinate. Binary input requires the matching schema. Supported inputs include Protobuf with a descriptor set, ROS1 .msg, plain CDR1/CDR2 with ROS2 .msg, and CDR1/CDR2 with ROS2 IDL, including PL_CDR and PL_CDR2. The shareable MCAP contains JSON channels and omits source schemas, metadata and attachments. [MCAP export options](docs-site/reference/cli/export-mcap.md)

New uploads get a thumbnail when the service can render one. Set `--analysis-cli` to the installed `xvdata` executable and install FFmpeg plus `prlimit` to enable camera previews. XVP uses an indexed H.264, HEVC, JPEG or PNG camera frame or falls back to a channel overview. Indexed MCAP uses ROS compressed camera frames. If the camera is unavailable, the recording remains playable and its owner can upload a PNG thumbnail.

For existing recordings, search the private library by name or tag and select **Generate missing thumbnails**. Editors can queue their own recordings and administrators can queue any result, up to 16 per batch. The list refreshes automatically. Existing images are preserved. S3-backed recordings can be queued for generation up to 512 MiB per file.

Use **Recording message search** on a private recording to search indexed JSON, UTF-8 text, or supported ROS .msg fields and open a hit at its recording time. New uploads queue indexing when `--analysis-cli` and `prlimit` are available. An editor who owns an existing recording or an administrator can build its index. The service indexes up to 512 MiB per recording and 50,000 messages, shows at most 50 hits, and reports omitted data and partial scans. Keep the private database backed up with the recording files.

Use **Search across recordings** in the private library to search the message indexes available to your team. Optionally narrow the search by recording name or tag. Results show the recording, topic, snippet, and playback position. The search reports how many recordings have a complete or partial index. Build an individual recording’s index to include it in later searches.

To put new uploads in a private AWS S3 or S3-compatible bucket, install `boto3>=1.36,<2` in the service environment and pass the bucket and a dedicated prefix. Credentials come from the AWS SDK credential chain. Give the service read, upload, multipart-abort and delete permissions on that prefix. Keep access to the bucket private.

```sh
python3 scripts/cloud-recordings.py /srv/traxis-private --roles /etc/traxis/roles.json \
  --s3-bucket private-recordings --s3-prefix team-archive
```

For other providers, set `--s3-endpoint` to the service HTTPS endpoint and choose its `--s3-region`. For Cloudflare R2 the region is `auto`. The backend stages uploads on disk for validation, then streams playback ranges from the bucket through the same authenticated service. Existing disk recordings stay readable. Back up the SQLite index, disk recordings and bucket objects together. Run one service process per library. If object cleanup fails, the service keeps the delete queued and the space reserved. Restarting with the same S3 settings retries cleanup. Incomplete multipart uploads after a process crash are also subject to the bucket's lifecycle policy. [AWS SDK credentials](https://docs.aws.amazon.com/boto3/latest/guide/credentials.html) · [Cloudflare R2 S3 endpoints](https://developers.cloudflare.com/r2/api/s3/api/)

### [Plugin store](https://traxis.zeadix.com/en/plugins/)

Open Tools → Extensions to install or update API 3 packages. The viewer checks the official catalog at startup when plugins are installed and uses its bundled catalog offline. Updates require a click and a matching SHA-256 digest.

In GPS map layers choose Tianditu and enter a temporary browser token for WMTS tiles. Google Maps, AMap and Baidu provide **manual snapshots** at the current GPS fix. Start the local helper with Node.js 22.18+ and configure the corresponding key locally. Requests share the location with the provider and may incur fees. OSM and NASA need no key.

```sh
node website/public/map-bridge.mjs
```

## Extensions

Only `.xvext` packages declaring API 3, for example `"engines": ">=3.0.0"`, load in the workspace. Install Signal Lab under Tools → Extensions. Open `lab:wave` to inspect 301 synthetic messages. Search for Signal Monitor with `Ctrl+K`. Menus, toolbar buttons and shortcuts require explicit permission.

```sh
node packages/create-xvdata-extension/index.mjs my-lab --template workbench
node my-lab/pack.mjs
```

Install the package from `my-lab/dist/` in the extension manager. Embedding uses the separate `xvdata.v2` messaging protocol.

## Source and contributions

The [Rust crates](crates/) import recordings and index XVP packages by time, channel and byte range. [The viewer](apps/web/) uses WASM to read the data, schedule playback and synchronize panels.

[CLI](crates/xv-cli/) · [Desktop](apps/desktop/) · [Python](crates/xvdata-py/) · [MCP](crates/xv-mcp/) · [Viewer SDK](packages/viewer/) · [XVP](docs/format-spec.md) · [API](docs-site/reference/extensions.md)

[Contributing](CONTRIBUTING.md) · [Development plan](docs/dev-plan.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md)

## License

The [MIT License](LICENSE) permits commercial use, modification and distribution. Retain the copyright notice and license text in copies or substantial portions of the software. Third-party components retain their respective licenses.

[NOTICE](NOTICE) · [Rust](licenses/rust.md) · [Web](licenses/web.md)

**English**　·　[简体中文](README.zh-CN.md)　·　[Deutsch](README.de.md)　·　[日本語](README.ja.md)
