# Migrating from other tools

traxis reads the recordings you already have. There is nothing to export or re-record: convert the files once, then open the package.

```sh
xvdata convert drive.mcap -o drive --video     # also .bag and .db3
xvdata validate drive
```

## From Foxglove or Lichtblick

Foxglove and Lichtblick are viewers for the same kinds of recordings, so most of what you do there has a counterpart here.

| There | Here | Notes |
| --- | --- | --- |
| 3D | 3D scene | Scene updates, TF, point clouds, URDF and glTF models, measurement |
| Image | Image, Video | Camera topics converted with `--video` become video tracks that seek by group of pictures |
| Plot | Plot | Several curves, filter expressions, a cursor |
| Raw Messages | Raw, Table | Raw bytes and the decoded message |
| Log | Log | Level and keyword filters |
| Gauge, Indicator | Gauge | Gauges and indicator lights |
| Diagnostics | Diagnostics | |
| State Transitions | State machine | |
| Map | Map or Trajectory | Geographic fixes open in Map. Local paths, laser scans and occupancy grids use Trajectory. Importing a layout does not enable online maps. |
| Topic table | Topics window | Every channel with its rate |
| Variable Slider | Variables window | Named values that plot expressions use |
| Parameters | Live connection | Read and set parameters |
| User Scripts | Extensions | A different API; see the [Extension API](/reference/extensions) |
| Layout | Layout | Import compatible Foxglove JSON layouts and review unmatched panels and ambiguous topics |

**Topic graph** lets you search topics, message types and configured panel bindings. With a Foxglove Bridge that advertises connectionGraph, opening the panel subscribes to publisher and subscriber updates. Closing the last graph panel stops the subscription. Offline mode shows configured bindings only.

**Audio** accepts complete clips such as WAV or Ogg Opus supported by the browser, up to 16 MiB per message. Select a channel and choose **Enable sound** to follow playback, speed and seeks. The panel starts muted. Raw Opus packets and fragmented streams are unsupported.

**Object inspection** supports opaque cubes with entity IDs. Select a cube in 3D or its projected box in a calibrated image. Enable **Follow selection** in Raw to inspect the entity in the current message on the same topic. Disable it to restore the original channel.

Teleop and XY plots remain unavailable.

Two things carry over without conversion. A **Foxglove Bridge** server works as a live source at the same address it uses there. And **sidecars** replace the habit of sending layout files around: put `layout.json`, `annotations.json` and `robot.urdf` next to the package, or into a single-file bundle with `xvdata sidecar set`, and whoever opens it gets them.

## From PlotJuggler

PlotJuggler plots time series from ROS bags and other sources. In traxis:

- Convert the bag. Plots bind to numeric field paths such as `pose.position.x`, draw several curves with shared or separate Y axes, and take filter expressions with `$variables`.
- `xvdata export` writes a channel to CSV or JSONL outside the viewer:

  ```sh
  xvdata export drive --channel 7 --path pose.position.x --t0 1700000000000000000 --t1 1700000060000000000 -o x.csv
  ```

- For live data, connect to a rosbridge server from the **Live connection** window.

The difference in one sentence: PlotJuggler opens bags directly, traxis asks for one conversion first and then serves the package over HTTP with seeking and 3D.

## Why there is a conversion step

A bag or an MCAP file is written for appending, not for random access over a network. Conversion builds the index, the groups of pictures and the summaries that make a package open fast anywhere. It takes from seconds to minutes per recording, it runs in batch (`xvdata convert-batch`, or the desktop app's **Batch convert**), and it runs once.

## Names

Foxglove is a trademark of Foxglove, Inc. Lichtblick and PlotJuggler are projects of their respective owners. traxis is not affiliated with any of them; the names are used here only to say what works with what.
