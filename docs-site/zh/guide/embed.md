# 嵌入与 URL 参数

网页查看器是一个静态页面，因此可以放进 iframe，由其他页面驱动。本页列出地址可以携带的参数，以及查看器能理解的少量消息。

## 地址参数

| 参数 | 含义 |
| --- | --- |
| `pkg` | 包的地址：指向目录包（即包含 `index.bin` 的目录）或 `.xvp` 文件。可以是绝对地址，也可以相对查看器。 |
| `sample` | 公开示例 ID，例如 `fusion`。打开教程时省略 `pkg`。 |
| `panel` | [教程中心](/zh/guide/learn)中的内置面板或工具 ID，与 `sample` 一起使用。 |
| `t` | 起始位置，从包开头起以秒计。超出范围则忽略。 |
| `layout` | 分享布局或 `layout.json` 文件地址。示例教程使用预设 ID，如 `demo:fusion:0`、`project:arm` 或 `template:minimal`。 |
| `theme` | `light` 或 `dark`。不指定时跟随系统。 |
| `skin` | `studio`（首次使用的默认皮肤）、`cloud`（云屿）、`paper`（素纸）或 `cockpit`。旧链接中的 `air` 打开云屿。链接指定的皮肤只在本次访问生效。 |
| `lang` | `en`、`zh`、`de`、`fr`、`ja`。 |

```
https://viewer.example/?pkg=https://data.example/ride-42&layout=https://data.example/layouts/review.json&t=12.5
https://traxis.zeadix.com/app/?sample=fusion&panel=wall&layout=demo:fusion:0&t=14&lang=zh
```

参数可以组合使用。在各种布局来源中 `layout` 优先级最高；参见[核心概念](/zh/guide/concepts#布局)。

### 排查问题用的参数

这些参数会改变查看器的工作方式，用于定位问题，不建议日常使用。

| 参数 | 效果 |
| --- | --- |
| `renderer=2d` | 3D 场景跳过 WebGPU 和 WebGL2，改用 Canvas2D 绘制。 |
| `sparse=0` | 关闭按块加载，整条轨一次加载。 |
| `videoBudgetMB=<n>` | 懒加载页面的内存预算，单位 MiB。默认 256；设备报告 4 GB 和 2 GB 内存时分别降为 128 和 64。 |
| `worker=0` | 视频帧改在主线程解码，而不是在 worker 里解码。 |

## 用 `postMessage` 控制播放

向查看器的窗口发送消息。每条消息都是一个带有 `type: "xvdata.v2"` 和 `action` 的对象。

收到 `ready` 后，先探测当前接口支持的动作。请核对消息来源、协议、请求编号和动作清单。旧协议或未指定版本的消息会被忽略。无效时间、无效倍速和未知动作会收到带有 `ok: false`、`event: "error"` 和 `error` 错误码的应答。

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

| 动作 | 字段 | 效果 |
| --- | --- | --- |
| `getCapabilities` | | 获取动作、事件、时间单位和倍速范围。 |
| `seek` | `t`: number, required | 把播放头移到 `t`。 |
| `play` | | 继续播放。 |
| `pause` | | 暂停。 |
| `setSpeed` | `speed` (0.1–16) | 设置播放速度。 |
| `getState` | | 获取当前状态。 |

`t` 和回复中的时间都是**绝对纳秒**，与录制时一致。要跳到录制开始后若干秒的位置，把偏移量加到回复中的起始时间上。

查看器会回应每条消息，回发到发送消息的那个窗口，并使用该窗口的 origin：

```js
{
  type: "xvdata.v2",
  id, ok: true,
  event: "state",
  timeNs,   // 播放头当前位置（ns）
  playing,  // 发送 "play" 后为 true，发送 "pause" 后为 false
  speed,    // 当前播放速度
  t0, t1,   // 包的起止时间（ns）；未打开包时均为 0
}
```

`type` 不同、`action` 未知或缺少字段的消息一律忽略。


## 请求与事件

父页面或打开查看器的窗口可以发送播放命令，也可以用 `getLayout` 和 `getVariables` 查询布局与变量。回复会带上请求的 `id` 和 `ok: true`。没有版本号的旧消息会被忽略。

```json
{ "type": "xvdata.v2", "id": 7, "action": "seek", "t": 12500000000 }
```

```json
{ "type": "xvdata.v2", "id": 7, "ok": true, "event": "state", "timeNs": 12500000000 }
```

查看器还会主动向父页面（或 opener）推送事件：

| 事件 | 时机 | 附加字段 |
| --- | --- | --- |
| `ready` | 包加载完成。 | `url`、`channels`、`startNs`、`endNs` |
| `state` | 播放状态变化（播放/暂停/倍速）。 | `timeNs`、`playing`、`speed`、`t0`、`t1`、`src` |
| `error` | 打开包失败。 | `message` |
| `layoutChanged` | 工作区布局变化（节流至每秒一次）。 | `layout`（与分享链接同一份 JSON） |


## 示例

一个嵌入包的页面，点击按钮后跳到 12.5 秒处：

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
    if (!startNs) return;                       // 包还没打开
    send({ action: "seek", t: startNs + Math.round(12.5 * 1e9) });
    send({ action: "play" });
  };

  send({ action: "getState" });                 // 框架加载完成后先问一次
</script>
```

## 关于 iframe 嵌入的说明

- 查看器不需要跨域隔离。即使用[自托管](/zh/guide/deploy)推荐的 `Cross-Origin-Embedder-Policy: require-corp` 响应头来提供页面，它仍然能在普通页面里加载。
- 如果承载查看器的页面自身是跨域隔离的，查看器的响应需要 `Cross-Origin-Resource-Policy: cross-origin`，或者给 iframe 加 `credentialless` 属性（Chromium）。
- 桌面应用设置了 `frame-ancestors 'none'`，无法嵌入 iframe。
