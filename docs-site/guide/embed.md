# Embedding and URL parameters

The web viewer is a static page, so it can be framed and driven from another page. This page lists what the address can carry and the few messages the viewer understands.

## Address parameters

| Parameter | Meaning |
| --- | --- |
| `pkg` | The package: an address that points at a folder package (the directory holding `index.bin`) or at an `.xvp` file. Absolute or relative to the viewer. |
| `sample` | Public project ID, for example `fusion`. Omit `pkg` when opening a tutorial. |
| `panel` | A built-in panel or tool ID from [Tutorials](/guide/learn). Requires a sample. |
| `t` | Where to start, in seconds from the start of the package. Out of range is ignored. |
| `layout` | A shared layout or `layout.json` URL. In sample tutorials use a preset such as `demo:fusion:0`, `project:arm` or `template:minimal`. |
| `theme` | `light` or `dark`. Without it the viewer follows the system. |
| `skin` | `studio` (default for new users), `cloud`, `paper` or `cockpit`. Older `air` links open Cloud. A link overrides the saved skin for that visit only. |
| `lang` | `en`, `zh`, `de`, `fr`, `ja`. |
| `sparse` | `sparse=0` loads remote packages whole instead of by block. Useful as a fallback when a server does not support byte ranges. |
| `ext` | Comma-separated addresses of `.xvext` extension packages to load for this session only (see [Extensions](/reference/extensions)). |

```
https://viewer.example/?pkg=https://data.example/ride-42&layout=https://data.example/layouts/review.json&t=12.5
https://traxis.zeadix.com/app/?sample=fusion&panel=wall&layout=demo:fusion:0&t=14&lang=en
```

Parameters can be combined. `layout` has the highest priority among layouts; see [Concepts](/guide/concepts#layouts).

### Parameters for diagnosing problems

These change how the viewer works. They are meant for tracking down a problem, not for everyday use.

| Parameter | Effect |
| --- | --- |
| `renderer=2d` | The 3D scene skips WebGPU and WebGL2 and draws with Canvas2D. |
| `sparse=0` | Turns off loading by block; tracks are loaded whole. |
| `videoBudgetMB=<n>` | Memory budget for lazily loaded pages, in MiB. The default is 256, or 128 and 64 on devices that report 4 GB and 2 GB of memory. |
| `worker=0` | Video frames are decoded on the main thread instead of in a worker. |

## Controlling playback with `postMessage`

Send messages to the viewer's window. Every message is an object with `type: "xvdata.v2"` and an `action`.

After `ready`, probe the viewer before using a control. Check the source, origin, protocol, request ID and action list. The viewer ignores older and unversioned messages. Invalid times, unsupported speeds and unknown actions receive `ok: false`, `event: "error"` and an `error` code.

```js
const viewer = document.querySelector("iframe");
const origin = new URL(viewer.src).origin;
function probe(event) {
  const reply = event.data;
  if (event.source !== viewer.contentWindow || event.origin !== origin ||
      reply?.type !== "xvdata.v2" || reply.id !== 1) return;
  window.removeEventListener("message", probe);
  if (reply.ok && reply.event === "capabilities" && reply.protocol === "xvdata.v2" &&
      reply.timeUnit === "ns" && reply.actions.includes("getState")) {
    viewer.contentWindow.postMessage({ type: reply.type, id: 2, action: "getState" }, origin);
  }
}
window.addEventListener("message", probe);
viewer.contentWindow.postMessage({ type: "xvdata.v2", id: 1, action: "getCapabilities" }, origin);
setTimeout(() => window.removeEventListener("message", probe), 5000);
```

| Action | Fields | Effect |
| --- | --- | --- |
| `getCapabilities` | | List actions, events, time units and the speed range. |
| `seek` | `t`: number, required | Move the playhead to `t`. |
| `play` | | Resume playing. |
| `pause` | | Pause. |
| `setSpeed` | `speed` (0.1–16) | Set the playback speed. |
| `getState` | | Ask for the state. |

`t` and the times in the reply are **absolute nanoseconds**, as recorded. To go to a point so many seconds into the recording, add the offset to the start time from the reply.

The viewer answers every message by posting back to the window that sent it, at that window's origin:

```js
{
  type: "xvdata.v2",
  id, ok: true,
  event: "state",
  timeNs,   // where the playhead is now (ns)
  playing,  // true after "play", false after "pause"
  speed,    // current playback speed
  t0, t1,   // start and end of the package (ns); both 0 when no package is open
}
```

Messages with another `type`, an unknown `action`, or a missing field are ignored.

## Example

A page that frames a package and jumps to twelve and a half seconds when a button is clicked:

```html
<iframe id="viewer" width="960" height="600"
        src="https://viewer.example/?pkg=https://data.example/ride-42"></iframe>
<button id="jump">Jump to 12.5 s</button>

<script>
  const frame = document.getElementById("viewer");
  const viewerOrigin = new URL(frame.src).origin;
  let startNs = 0;

  window.addEventListener("message", (e) => {
    if (e.origin !== viewerOrigin || e.source !== frame.contentWindow) return;
    const d = e.data;
    if (d?.type !== "xvdata.v2" || d.event !== "state") return;
    startNs = d.t0;
    console.log(`${d.timeNs} ns, playing=${d.playing}`);
  });

  let sequence = 0;
  const send = (message) => frame.contentWindow.postMessage({ type: "xvdata.v2", id: ++sequence, ...message }, viewerOrigin);

  document.getElementById("jump").onclick = () => {
    if (!startNs) return;                       // the package is not open yet
    send({ action: "seek", t: startNs + Math.round(12.5 * 1e9) });
    send({ action: "play" });
  };

  send({ action: "getState" });                 // ask once the frame has loaded
</script>
```

## Notes on framing

- The viewer does not need cross-origin isolation. If you serve it with the `Cross-Origin-Embedder-Policy: require-corp` header recommended in [Self-hosting](/guide/deploy), it still loads inside an ordinary page.
- If the page that hosts the viewer is itself cross-origin isolated, the viewer's responses need `Cross-Origin-Resource-Policy: cross-origin`, or the iframe needs the `credentialless` attribute (Chromium).
- The desktop app sets `frame-ancestors 'none'` and cannot be framed.


## Requests and events

The parent or opener can control playback and query the layout and variables using `getLayout` and `getVariables`. Replies include the request `id` and `ok: true`. The viewer ignores unversioned messages.

```json
{ "type": "xvdata.v2", "id": 7, "action": "seek", "t": 12500000000 }
```

```json
{ "type": "xvdata.v2", "id": 7, "ok": true, "event": "state", "timeNs": 12500000000 }
```

The viewer also pushes events to its parent (or opener) as they happen:

| Event | When | Extra fields |
| --- | --- | --- |
| `ready` | A package finished loading. | `url`, `channels`, `startNs`, `endNs` |
| `state` | Playback state changed (play/pause/speed). | `timeNs`, `playing`, `speed`, `t0`, `t1`, `src` |
| `error` | Opening a package failed. | `message` |
| `layoutChanged` | The workspace layout changed (throttled to 1/s). | `layout` (the same JSON a shared link carries) |
