# create-xvdata-extension

Scaffold an extension for the [traxis](../../README.md) viewer.

```sh
npm create xvdata-extension@latest my-ext                 # a panel (default)
npm create xvdata-extension@latest my-ext -- --template datasource
```

All templates target API 3 and include `api3.d.ts`. Older engine declarations are rejected when packaging or installing an extension.

Templates: `panel`, `datasource`, `theme`, `layer`, `workbench`, `channel-inspector`, `origin-marker`. The generated project has a `manifest.json`,
an entry module `main.js` and a dependency-free `pack.mjs`: `node pack.mjs` writes
`dist/<name>-<version>.xvext`, which you install in the viewer under **Tools → Extensions**
(or load for one session with `?ext=<url>`). The same templates build the extensions in the
official registry (`node registry/build.mjs` at the repository root).

For API 3, run `node packages/create-xvdata-extension/index.mjs my-lab --template workbench`
from the repository root. The project includes `api3.d.ts` for the sandbox global `xvdata`.
The example opens `lab:wave` and local `.labdata` files containing a JSON array of numbers.
Change the source ID and suffix if you install it alongside Signal Lab.

No dependencies; Node 18 or later.

### Recorded media in API 3

Use `await api.publishMessage(message)` in the data source open callback. The result is a boolean. Check every reply and call `await api.finishSource()` before returning. Track boundaries are finalized at that point. Keep log time and presentation time in nanoseconds on the same timeline.

- For video, set `encoding` to `xvp-avc` or `xvp-hevc` and use one topic per track. Supply one access unit as `base64` and `video: {key, ptsNs}`. Include `video.configBase64` with the first keyframe only. Use SPS/PPS for AVC or VPS/SPS/PPS for HEVC. Both payloads use a four-byte little-endian length before each NAL. Use increasing presentation timestamps in decode order. Reordered B-frames are unsupported. Up to 64 video tracks and 256 MiB of compressed video are indexed in memory. Larger recordings should use XVP.
- For transforms, publish decoded ROS TFMessage or Foxglove FrameTransforms JSON on `/tf` and `/tf_static`. Include complete rotations and translations. A query never uses a transform published later than its cursor.
- In Raw, select a derived topic and click **Add as workspace topic** to create a read-only JSON channel. Each snapshot requires 1–10,000 distinct message timestamps in the loaded window and up to 16 MiB of output. The source recording stays unchanged. Changing the recording or extension set clears the generated channels.
