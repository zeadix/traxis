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

### Driving profiles in API 3

In `manifest.json`, add a preset to `contributes.drivingProfiles`. A user can select it in the settings of a driving or parking panel. Traxis validates and applies the field mappings locally. Declaring a preset grants no permission to read messages or control playback.

```json
{
  "drivingProfiles": [{
    "id": "garage",
    "title": "Garage parking",
    "profile": {
      "name": "Garage",
      "rules": [
        {
          "field": "phase", "topic": "/garage/status", "path": "apa.stage",
          "schema": "example.ParkingStatus", "encoding": "protobuf",
          "values": {"1": "SEARCHING", "2": "PARKING_IN", "3": "COMPLETED"}
        },
        {
          "field": "functions.APA", "topic": "/garage/status", "path": "apa.enabled",
          "values": {"false": "OFF", "true": "READY"}
        }
      ]
    }
  }]
}
```

Use a unique preset ID and a single rule for each destination field. The `profile` object has the same shape as a JSON export from the panel. Each rule matches an exact topic, optionally narrowed by schema name and encoding. Use dot paths such as `reports.0.mode` and string keys and values for enum translations. Unmapped fields retain automatic recognition. If the topic or path of an explicit rule is missing, the panel leaves that reading empty.

Use separate fields for control authority (`control_mode`, `lateral`, `longitudinal`), running function (`active_function`), execution phase (`phase`) and incidents (`takeover_request`, `event`, `reason`, `fault_code`). Map a complete `functions` object or individual `functions.APA` style fields. Use `scene` only for coordinates in metres relative to the vehicle centre, with X forward and Y left. See the [driving state definition](../../apps/web/src/driving/types.ts) for geometry and function codes.

### Recorded media in API 3

Use `await api.publishMessage(message)` in the data source open callback. The result is a boolean. Check every reply and call `await api.finishSource()` before returning. Track boundaries are finalized at that point. Keep log time and presentation time in nanoseconds on the same timeline.

- For video, set `encoding` to `xvp-avc` or `xvp-hevc` and use one topic per track. Supply one access unit as `base64` and `video: {key, ptsNs}`. Include `video.configBase64` with the first keyframe only. Use SPS/PPS for AVC or VPS/SPS/PPS for HEVC. Both payloads use a four-byte little-endian length before each NAL. Use increasing presentation timestamps in decode order. Reordered B-frames are unsupported. Up to 64 video tracks and 256 MiB of compressed video are indexed in memory. Larger recordings should use XVP.
- For transforms, publish decoded ROS TFMessage or Foxglove FrameTransforms JSON on `/tf` and `/tf_static`. Include complete rotations and translations. A query never uses a transform published later than its cursor.
- In Raw, select a derived topic and click **Add as workspace topic** to create a read-only JSON channel. Each snapshot requires 1–10,000 distinct message timestamps in the loaded window and up to 16 MiB of output. The source recording stays unchanged. Changing the recording or extension set clears the generated channels.

### Live derived topics in API 3

Declare a `derivedTopics` contribution with a source topic and request `data:read`. Register the same ID in the extension background script. Return a JSON value or a promise for one.

```js
xvdata.registerDerivedTopic("speed", ({ base64, timeNs, mode, sequence, dropped }) => {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const { velocity } = JSON.parse(new TextDecoder().decode(bytes));
  return { speed: Math.abs(velocity), timeNs, mode, sequence, dropped };
});
```

In Raw, select the contributed topic and click **Start live derivation**. Bind other panels to `/derived/<extension>/<id>`. The subscription starts with the latest retained sample and continues while the display clock is paused. Equal timestamps and late arrivals are sent in arrival order. The output uses the source timestamp. **Stop live derivation**, disconnection, or changing extensions clears the subscription and its history.

The callback receives `mode` of `preview`, `snapshot` or `live`. Only live subscriptions provide an arrival ordinal `sequence` and cumulative `dropped` count. Each output processes one callback at a time. The queue holds 64 pending messages or 4 MiB and discards the oldest pending messages on overflow. Individual inputs and outputs are limited to 1 MiB. Raw displays counts for completed samples, limit drops and callback errors. Each output retains up to 30 seconds, 2,000 messages and 16 MiB. A workspace supports four live outputs, each bound directly to a source topic.
