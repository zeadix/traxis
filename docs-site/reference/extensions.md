---
title: Extensions
outline: [2, 3]
---

An extension adds panels, 3D layers, message transforms, data sources or themes to the viewer. It is a small
package — a `.xvext` file, a zip with a `manifest.json` at its root — and it runs in a **sandbox**: every
extension instance gets its own iframe with an opaque origin, no access to the viewer's page, and only the
capabilities its manifest asks for. Each call for data goes over `postMessage` to the host, which checks it
against the manifest's `permissions` before doing anything.

::: tip API v3
Install `.xvext` packages through **Tools → Extensions**. The `xvdata` global is available only inside the extension sandbox. Try **Channel inspector** for message previews, formatted JSON and seeking, or **Origin marker** for a 3D layer. Disabling or removing the package clears the layer.
:::

## Plugin store and GPS maps

Open **Tools → Extensions** to browse the [plugin store](https://traxis.zeadix.com/en/plugins/). When plugins are installed the viewer checks for updates at startup and on reconnection. Click Update to install a new version. The viewer checks the package name, version and SHA-256 digest first. The bundled catalog is available offline.

1. Bind a GPS topic and open the map layers menu. Select a provider and install its plugin. Streets and NASA imagery only require network consent.
2. Enter a browser token for [Tianditu](https://lbs.tianditu.gov.cn/server/MapService.html) and enable WMTS. Switch between vector and imagery layers with labels.
3. [Google](https://developers.google.com/maps/documentation/maps-static/start), [AMap](https://lbs.amap.com/api/webservice/guide/api/staticmaps) and [Baidu](https://lbsyun.baidu.com/docs/webapi/static/heightStatic) support manual snapshots. Download the [local helper](https://traxis.zeadix.com/map-bridge.mjs) and run `node map-bridge.mjs` with Node 22.18+. Set `GOOGLE_MAPS_KEY`, `AMAP_KEY` or `BAIDU_AK` in its environment and leave the panel field empty. Keep server credentials in the helper environment.
4. Request a snapshot while a valid GPS fix is available. This sends the point and zoom to the provider and may incur charges. Close the layers menu to compare the snapshot and track. Playback never refreshes the snapshot automatically. Google, AMap and Baidu use WGS 84, GCJ-02 and BD-09 respectively. Display transforms are approximate.

## Quick start

```sh
npm create xvdata-extension@latest my-ext        # a panel (default template)
cd my-ext && node pack.mjs                       # → dist/my-ext-1.0.0.xvext
```

Then, in the viewer, open **Tools → Extensions → install from file** and pick the `.xvext`. The panel
appears in the **Panels** menu. For iterating without reinstalling, put the package somewhere the viewer
can fetch it from and add `?ext=<url>` to the viewer's address: it is loaded for this session only.

With the CLI: `xvdata ext pack . -o my-ext.xvext` (also validates the manifest) and
`xvdata ext validate my-ext.xvext`.

## Workbench API 3

Run these commands at the repository root to create a working example with `api3.d.ts`. Use `"engines": ">=3.0.0"` in the manifest and the sandbox global `xvdata` in the entry module. Installation and startup both reject older packages and packages without an engine declaration.

```sh
node packages/create-xvdata-extension/index.mjs my-lab --template workbench
node my-lab/pack.mjs
```

Alternatively, install **Signal Lab** from **Tools → Extensions** and open `lab:wave` or a `.labdata` file containing `[1,2,3]`. Choose distinct schemes and suffixes if both examples are installed.

Declare arrays under `contributes`. Action IDs must be unique within the package. Windows and dialogs reference a local panel `type`. Each entry point references a local action ID with `command`.

| Contribution | Host behavior |
| --- | --- |
| `panels`, `windows`, `dialogs`, `icons` | Mount with `registerPanel`. Windows support docking. Icons accept SVG path data. |
| `commands`, `analyzers`, `exporters`, `recorders` | `registerCommand` can return `message` or `panel`. Exporters may return `download` for a user-confirmed text download. Recording callbacks receive no device access. |
| `menus`, `toolbars`, `statusBar`, `keybindings`, `contextMenus` | Use `menubar.edit`, `menubar.window`, `menubar.tools` or `menubar.new`. Contexts include `topic`, `panel` and `timeline`. Users opt into top-level menus, header buttons and Ctrl+Alt shortcuts with one letter or digit. |
| `settings`, `languages`, `themes` | Fields support text, numbers, checkboxes and panel overrides. Read `xvdata.settings` and `locale` and listen for corresponding events. Provide `strings` or a JSON `path` for translations. Themes accept `tokens` plus optional `light` and `dark`. |
| `layouts`, `samples`, `connections`, `fileHandlers` | Layouts list panel types. Sample URLs reference a local source. Associate a suffix with `source` to receive a selected file in `open(url, file)`. |
| `decoders`, `derivedTopics` | `registerDecoder` returns base64. `registerDerivedTopic` returns a serializable value. Both integrate with the Raw panel. |
| `imageOverlays`, `mapLayers`, `timelineTracks` | `registerOverlay` returns up to 512 visible markers. Use normalized `x,y,w,h` on images and camera walls, `lat,lon` on maps or `timeNs` on the timeline. Use `registerLayer` for 3D. |

`bytes`, `query` and `sendEvent` require `data:read`. Check `truncated` on range queries. Users allow cross-package recipients in the sender’s settings. Pass a self-contained function to `runWorker` and use `runWasm` for numeric exports. Statistics cover calls, subscriptions, pending requests, average duration and bytes transferred. Digests verify package contents. Authors are self-declared. Users can block an installation source.

## The package

A `.xvext` is a zip (stored, not deflated). `manifest.json` sits at the root:

| Field | Meaning |
| --- | --- |
| `name` | Lower-case letters, digits and hyphens (`my-ext`). Also the storage namespace. |
| `version` | Semantic version (`1.2.0`). |
| `engines` | Required extension engine target (`>=3.0.0`). The engine version is independent of the viewer's own version. |
| `displayName`, `description`, `author`, `license`, `homepage` | Shown in the Extensions view and in registries. |
| `entry` | Entry module, a relative path inside the package. Default `main.js`. Must be an ES module; it may not import anything but blobs and data URLs it creates itself. |
| `permissions` | What the extension may do; see below. Anything not listed is refused at run time. |
| `dependencies` | Up to 16 required packages as `{ "name": "my-provider", "version": "^1.0.0" }`. Use an exact version, `>=`, `^` or `~`. Install and enable the required versions first. If a dependency becomes unavailable, the viewer pauses the dependent package until the requirement is met again. |
| `hosts` | With the `network` permission: the addresses it may connect to, written as Content-Security-Policy sources (`https://api.example.com`, `wss://robot.local:9001`, `https://*.example.com`). No `hosts` means no connections at all. |
| `contributes` | `panels`, `layers`, `transforms`, `dataSources`, `themes` and the workbench contributions above. |

Example:

```json
{
  "name": "hello-panel",
  "version": "1.0.0",
  "engines": ">=3.0.0",
  "permissions": ["data:read", "playback:control"],
  "contributes": { "panels": [{ "type": "clock", "title": "Playhead clock" }] }
}
```

A panel's full type is `<extension>/<type>` (`hello-panel/clock`); that is what layouts refer to.

## Permissions

| Permission | Unlocks |
| --- | --- |
| `data:read` | `channels`, `timeRange`, `rawMessage`, `message`, `series`, `tfTree`, `subscribe`, `unsubscribe`. |
| `playback:control` | `seek`, `play`, `pause`, `setPlaybackRate`, `playbackState`. |
| `layout:read` | `layout`. |
| `network` | Outgoing connections, to the hosts in `hosts` only. Without it `fetch`, `WebSocket`, `XMLHttpRequest` and `EventSource` are blocked twice over: by the sandbox's Content Security Policy (`connect-src 'none'`) and by the runtime, which replaces them with functions that throw. |
| `storage` | The extension's own key/value store. |

A call that needs a permission the manifest does not have rejects with `error.code === "permission_denied"`,
and the host logs it; the **Extensions** view shows how many calls were refused. `log`, `publishMessage` and
`finishSource` need no permission (publishing is only possible for a registered data source).

## What an extension can contribute

### Panels

| Member | Description |
| --- | --- |
| `panel: string` | Panel type (the short name inside the extension, the first argument of `registerPanel`) |
| `instance: string` | Id of this panel instance (different for two windows showing the same panel; key stored state by it to keep them apart) |
| `onEvent: (name: ExtEventName, fn: (params: unknown) =&gt; void) =&gt; () =&gt; void` | Subscribes to events: `source` (data source changed), `time` (playhead), `message` (a subscribed channel has a new message), `resize`, `theme`. Returns an unsubscribe function |
| `onResize: (fn: (size: { width: number; height: number }) =&gt; void) =&gt; () =&gt; void` | The panel container was resized; the argument is `{ width, height }` in CSS pixels |

`mount` is called when the panel instance opens. It gets the element to render into and a context, and may
return a cleanup function that runs when the panel closes or the package changes. Events keep the panel
current without React in the way: subscribe with `ctx.onEvent("time", …)`, `ctx.onEvent("message", …)` after
`xvdata.subscribe([...])`, and `ctx.onEvent("resize", …)`.

```js
xvdata.registerPanel("latest", {
  mount(body, ctx) {
    const out = document.createElement("pre");
    body.appendChild(out);
    const off = ctx.onEvent("message", ({ topic, value }) => (out.textContent = `${topic}\n${JSON.stringify(value, null, 2)}`));
    xvdata.channels().then((cs) => xvdata.subscribe([cs[0].id]));
    return off;
  },
});
```

### 3D layers

`registerLayer(name, { build })`: before every scene rebuild the host calls `build({ timeNs })` in the
extension's background sandbox and merges the returned entities — the `foxglove.SceneUpdate` shape, with
`frame_id` resolved through TF — into the scene. If `build` throws, that layer is skipped for the frame and
the rest of the scene is not affected.

### Message transforms

`registerTransform(name, { transform })` matches a topic, prefix or `*` via `topicPattern`. The callback receives base64 bytes and `{ topic, channelId }`. Return UTF-8 JSON encoded as base64. The Raw panel initially shows the original message, then refreshes asynchronously. Select **Original bytes** to bypass processing. The recording is unchanged.

### Data sources

A data source extension turns something the viewer cannot open by itself — a CSV file, a private binary
format, a vendor's WebSocket protocol — into messages:

```js
xvdata.registerDataSource("csv", {
  probe: (filename) => /\.csv$/i.test(filename),
  open: async (url) => {
    for (const row of await readCsv(url)) {
      await xvdata.publishMessage({ topic: "/csv/row", schemaName: "json", encoding: "json", logTimeNs: row.t * 1e9, base64: b64(row) });
    }
    await xvdata.finishSource();
  },
});
```

Enter `csv:<url>` in **Open**. The `<id>:` prefix selects a source and `open` receives the remaining URL. For HTTP(S) and relative URLs, `probe` receives only the filename without a query or fragment. Use the explicit prefix when a source needs the complete URL. While `open` runs the host builds a replayable source from the pushed
messages, so scrubbing back works; a message older than the previous one on its topic is dropped. `encoding`
is `json`, or `cdr` / `ros1` with the message definition in `schema`. Video tracks and TF snapshots are not
available for extension sources.

### Themes

A theme contributes design tokens (`--xv-*`) and shows up in the skin switcher as `<extension>.<id>`. It
uses the viewer's existing `data-skin` mechanism, so its entry module can be empty.

```json
"contributes": { "themes": [{ "id": "night", "title": "Night", "tokens": { "--xv-accent": "#2dd4bf" } }] }
```

## The sandbox

- **Opaque origin.** The iframe has `sandbox="allow-scripts"` only: `self.origin` is `null`, and the
  viewer's DOM, `localStorage` and cookies are unreachable (`parent.document` throws). Use the `storage` API
  instead of `localStorage`.
- **Content Security Policy.** Scripts: only the runtime itself and blobs created inside the sandbox. Styles:
  inline only. Images: `data:` and `blob:`. Connections: `hosts`, or nothing. No frames, no plugins, no forms.
  Workers are allowed from blobs (they inherit the same policy).
- **One sandbox per panel instance**, plus one hidden sandbox for the background contributions (layers,
  transforms, data sources). They do not share module state; a panel and a layer of the same extension
  communicate through host APIs if they need to.
- **Isolation from the viewer.** An exception in an extension is shown inside its panel (with a reload
  button) and listed in the Extensions view; it does not reach the rest of the interface. A layer or
  transform that throws is skipped for that call.
- **Theming.** The host passes the current design tokens into the sandbox; style with
  `color: var(--xv-accent)` and they follow the viewer's theme and skin (the `theme` event tells you they
  changed).

## API v3 — `xvdata` in the sandbox

| Member | Description |
| --- | --- |
| `version: 3` | API major version (currently `3`) |
| `extName: string` | The extension's name from its manifest |
| `registerPanel(type, def): void` | Registers a panel. It appears in the **Panels** menu; its type name is `<extension>/<type>` |
| `registerLayer(name, def): void` | Registers a 3D layer. `build` is called before every scene rebuild and returns entities in the `foxglove.SceneUpdate` shape (`frame_id` is resolved through TF) |
| `registerTransform(name, def): void` | Registers a message transform: turns the raw bytes of a private schema (base64) into text (JSON that the built-in panels can read) |
| `registerDataSource(id, def): void` | Registers a data source. Addresses that start with `<id>:` in the address bar go to it. `probe` returning a truthy value claims an address; in `open`, push messages with `publishMessage` and call `finishSource` when done |
| `publishMessage(m): Promise&lt;unknown&gt;` | Pushes one message to the host (payload as base64). A message older than the previous one on the same topic is dropped |
| `finishSource(): Promise&lt;unknown&gt;` | The data source is done pushing; the host freezes it into a replayable source |
| `onEvent(name, fn): () =&gt; void` | Subscribes to events: `source` (data source changed), `time` (playhead), `message` (a subscribed channel has a new message), `resize`, `theme`. Returns an unsubscribe function |
| `channels(): Promise&lt;{ id: number; topic: string; encoding: string; schemaName?: string; recommendedPanel?: string }[]&gt;` | Channels of the current data source |
| `timeRange(): Promise&lt;{ startNs: number; endNs: number }&gt;` | Time range of the current data source (ns). Both ends are `0` when nothing is open |
| `rawMessage(channelId, tNs): Promise&lt;{ tNs: number; topic: string; base64: string; size: number } \| null&gt;` | The latest raw message at or before `t` (inclusive). `null` when there is none |
| `message(channelId, tNs): Promise&lt;unknown&gt;` | The same message decoded (a parsed object for JSON channels, a field tree for ROS messages). `null` when it cannot be decoded |
| `series(channelId, path, t0Ns, t1Ns, filter?): Promise&lt;{ times: number[]; values: (number \| null)[] }&gt;` | A numeric series: values at `path` within `[t0, t1]` (missing or non-finite values are `null`) |
| `tfTree(tNs): Promise&lt;unknown&gt;` | The TF tree at `t` (all TF channels merged; the same snapshot the 3D panel uses) |
| `subscribe(channelIds): Promise&lt;unknown&gt;` | Subscribes to channels: a `message` event is sent when the playhead passes a new message |
| `unsubscribe(): Promise&lt;unknown&gt;` | Unsubscribes from all channels |
| `seek(tNs): Promise&lt;void&gt;` | Seeks the playhead (ns, absolute time) |
| `play(): Promise&lt;void&gt;` | Starts playback |
| `pause(): Promise&lt;void&gt;` | Pauses playback |
| `setPlaybackRate(rate): Promise&lt;void&gt;` | Sets the playback rate (the same steps as the player bar) |
| `playbackState(): Promise&lt;{ timeNs: number; playing: boolean; rate: number }&gt;` | The current playback state: playhead, whether it is playing, rate |
| `layout(): Promise&lt;unknown&gt;` | The current layout (the same JSON that **Share layout** exports) |
| `storage: { get(key: string): Promise&lt;string \| null&gt;; set(key: string, value: string): Promise&lt;void&gt;; delete(key: string): Promise&lt;void&gt;; keys(): Promise&lt;string[]&gt; }` | The extension's own key/value store (isolated per extension, kept in the browser) |
| `log(...args): Promise&lt;void&gt;` | Writes one line to the host's console (prefixed with the extension name) |
| `locale: string` | Current interface language |
| `settings: Readonly&lt;Record&lt;string,unknown&gt;&gt;` | Current extension and panel instance settings |
| `query(channelId, startNs, endNs, limit?): Promise&lt;{messages:unknown[];truncated:boolean}&gt;` | Query a nanosecond range. Check truncated for omitted results |
| `bytes(channelId, tNs): Promise&lt;ArrayBuffer\|null&gt;` | Read raw binary data at the specified time |
| `sendEvent(name, value): Promise&lt;void&gt;` | Send an event to other instances of this extension and approved recipients |
| `runWorker(job, data, timeout?): Promise&lt;R&gt;` | Execute a self-contained function in a separate worker |
| `runWasm(buffer, method, args?): Promise&lt;number&gt;` | Call a numeric WASM export in a worker |
| `registerCommand(id, fn): void` | Register a handler for a declared command |
| `registerOverlay(id, fn): void` | Register a marker callback for images, maps or the timeline |
| `registerDerivedTopic(id, fn): void` | Register a derived topic for the Raw panel |
| `registerDecoder(id, fn): void` | Register a decoder returning a base64 message |

Events (`onEvent`) carry:

| Event | Parameter |
| --- | --- |
| `source` | `{ channels, startNs, endNs }` for the new data source, or `null` when it closes. |
| `time` | `{ timeNs, playing, rate }`, about 10 times per second while playing. |
| `message` | `{ channelId, tNs, topic, value }` for each new message on a subscribed channel. |
| `resize` | `{ width, height }` of the panel container, in CSS pixels. |
| `theme` | The new design tokens. |

## Installing and distributing

In the viewer, **Tools → Extensions**:

- **From a file** — pick a `.xvext`.
- **From a URL** — any `http(s)://…xvext`.
- **From a registry** — a static `registry.json` that lists packages with their SHA-256; the viewer
  downloads, verifies the hash and validates the manifest before installing. Every deployment ships with
  the official registry at `/registry/registry.json`; anyone can host their own:

```json
{
  "schema": 1,
  "extensions": [
    { "name": "hello-panel", "title": "Hello panel", "version": "1.0.0",
      "url": "extensions/hello-panel-1.0.0.xvext", "sha256": "7798…", "permissions": ["data:read"] }
  ]
}
```

Installed extensions are stored in the browser (IndexedDB) per viewer origin. The **Extensions** view
lists them with their permissions and contributions, lets you disable, remove or reload them, and shows
errors and refused calls. After an update from the same source and author, use **Restore previous
version** to switch to the locally retained executable release, even offline. Confirm the previous
release's permissions before switching. Removing the package deletes its rollback copy.

To authenticate an executable extension publisher, sign each catalog entry with your P-256
private key. Keep the private key outside the checkout.

```sh
node --experimental-strip-types registry/sign-publisher.mjs package.xvext entry.json /secure/publisher.pem
```

Publish the resulting `entry` in the catalog. It includes the detached signature and the archive digest.
Give users a trusted JSON descriptor with `registry` (the exact HTTPS catalog URL), `name`, `author`, and
`key` (the returned `publicKey`). They paste it in **Extensions → Publisher signatures** and compare
the SHA-256 public key fingerprint with the publisher before confirming. A pinned package requires a
matching signed catalog entry for future installations. A signed listing requires its key to be pinned first.
Rotation requires a fresh public key pin. An archived version remains eligible for rollback while its signature
fingerprint and publisher match the pin. The signature uses [Web Crypto ECDSA P-256 with SHA-256](https://www.w3.org/TR/webcrypto/#ecdsa)
over the UTF-8 JSON array `["traxis.xvext.publisher.v1",name,version,author,sha256]`.

With the CLI:

```sh
xvdata ext pack my-ext -o my-ext.xvext            # build (prints the sha256 and a registry entry)
xvdata ext validate my-ext.xvext                   # manifest, entry file, entry names
xvdata ext list  --registry https://example.com/registry.json
xvdata ext install hello-panel --registry https://example.com/registry.json
xvdata ext install https://example.com/my-ext-1.0.0.xvext   # from a URL (--sha256 pins the content)
xvdata ext remove hello-panel
```

The CLI installs into a directory (`~/.xvdata/extensions`, or `--dir`) and writes an `index.json` there —
a registry with relative URLs and hashes. Serve that directory with any static server and point the viewer
at its `index.json`.

### Layouts that need extensions

A layout can list the extensions it was made with:

```json
{ "version": 2, "extensions": [{ "name": "hello-panel", "version": "^1.0.0" }], "outerWindows": { … }, "inner": { … } }
```

When such a layout is opened (a shared link, a package's bundled `layout.json`) and an extension is
missing, the viewer lists what is missing together with the permissions it asks for and offers to install
it from the layout's own URL or from a registry.

### Developing

`?ext=<url>` loads a package for the current session without installing it (it shows up as *development* in
the Extensions view). The package is fetched fresh on every reload, so `node pack.mjs` + browser reload is
the whole loop. Errors and refused calls of an extension appear in the Extensions view; its `xvdata.log`
lines go to the browser console prefixed with `[xv-ext:<name>]`.

## Versioning and deprecation

Inside the sandbox, `xvdata.version` is always `3`. Supported `engines` declarations are `>=3.0.0`, `3.0.0`, `^3.0.0` and `~3.0.0`. The package’s own `version` is independent. Adapt older packages to API 3 and rebuild them. There is no runtime fallback.
