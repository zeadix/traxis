---
title: 扩展
outline: [2, 3]
---

扩展给查看器加面板、3D 图层、消息转换、数据源或皮肤。它是一个小包——`.xvext` 文件，根下有 `manifest.json` 的 zip——并且跑在**沙箱**里：
每个扩展实例有自己的 iframe，是不透明源，碰不到查看器的页面，只有清单里要来的那些能力。每一次取数都经 `postMessage` 到宿主，
宿主先对照清单的 `permissions` 再办事。

::: tip API v3
只加载 `.xvext` 包。`xvdata` 仅在插件自己的沙箱内提供。可以在「工具 → 扩展」安装「通道消息」体验消息预览、JSON 格式化和回跳，或安装「原点标记」查看 3D 图层。停用或卸载后图层移除。
:::

## 插件商店与地图

在「工具 → 扩展」查看[插件商店](https://traxis.zeadix.com/zh/plugins/)。已安装插件时，启动和恢复联网会检查更新。点击更新前查看版本变化。工作台校验包名、版本和 SHA-256 后替换旧包。断网时可安装内置版本。

1. 打开地图面板，绑定 GPS 话题。在图层菜单中选择服务，可直接安装相应插件。街道和 NASA 底图不需要密钥，联网前仍需确认。
2. [天地图](https://lbs.tianditu.gov.cn/server/MapService.html)使用浏览器 tk。填写后点击启用，选择矢量或影像。地名标注随底图切换。
3. [Google](https://developers.google.com/maps/documentation/maps-static/start)、[高德](https://lbs.amap.com/api/webservice/guide/api/staticmaps)和[百度](https://lbsyun.baidu.com/docs/webapi/static/heightStatic)为手动静态图。下载[本机服务](https://traxis.zeadix.com/map-bridge.mjs)，用 Node.js 22.18 以上执行 `node map-bridge.mjs`。推荐在本机服务环境配置 `GOOGLE_MAPS_KEY`、`AMAP_KEY` 或 `BAIDU_AK`，面板留空。服务端 AK 应留在本机服务中。
4. 在有定位的时刻点击取图。该操作会发送当前点和缩放级别，可能产生费用。关闭图层菜单可继续对照快照和轨迹，播放时不会自动重复请求。静态图依次使用 WGS 84、GCJ-02、BD-09，显示坐标换算仅为近似值。

## 快速开始

```sh
npm create xvdata-extension@latest my-ext        # 面板（默认模板）
cd my-ext && node pack.mjs                       # → dist/my-ext-1.0.0.xvext
```

然后在查看器里打开「工具 → 扩展 → 从文件安装」，选这个 `.xvext`。面板出现在「功能面板」菜单里。开发时不想反复重装，把包放在查看器能取到的地方，
在查看器地址后加 `?ext=<地址>`：只在这次会话里加载。

用 CLI：`xvdata ext pack . -o my-ext.xvext`（顺带校验清单）与 `xvdata ext validate my-ext.xvext`。

## 工作台 API 3

在仓库根目录生成带 `api3.d.ts` 的工作台示例。清单声明 `"engines": ">=3.0.0"`，入口使用沙箱全局对象 `xvdata`。新装与启动恢复均校验清单。旧版包和未声明引擎的包不会加载。

```sh
node packages/create-xvdata-extension/index.mjs my-lab --template workbench
node my-lab/pack.mjs
```

也可以直接在「工具 → 扩展」安装 Signal Lab，打开链接 `lab:wave` 或选择内容为 `[1,2,3]` 的 `.labdata` 文件。两份示例并用时请分别指定不同的协议和后缀。

在 `contributes` 中为每个贡献点声明数组。每个动作的 `id` 在包内唯一。窗口和对话框引用本包面板的 `type`，各入口的 `command` 引用本包动作的 `id`。

| 贡献点 | 接入方式 |
| --- | --- |
| `panels`、`windows`、`dialogs`、`icons` | 用 `registerPanel` 挂载。窗口可停靠，图标使用 SVG 路径数据。 |
| `commands`、`analyzers`、`exporters`、`recorders` | `registerCommand` 可返回 `message` 或 `panel`。导出动作返回 `download`，用户确认后保存文本。录制回调不获得设备权限。 |
| `menus`、`toolbars`、`statusBar`、`keybindings`、`contextMenus` | 菜单位置为 `menubar.edit`、`menubar.window`、`menubar.tools` 或 `menubar.new`。右键位置为 `topic`、`panel`、`timeline`。一级菜单、顶栏和 `Ctrl+Alt+字母或数字` 需用户在扩展卡片中开启。 |
| `settings`、`languages`、`themes` | 设置支持文本、数字、复选框及面板实例配置。通过 `xvdata.settings`、`locale` 和同名事件刷新。语言提供 `strings` 或包内 JSON 的 `path`。皮肤提供 `tokens` 和可选 `light`、`dark`。 |
| `layouts`、`samples`、`connections`、`fileHandlers` | 布局列出面板类型，样例 URL 使用本包数据源。文件后缀绑定 `source`，`open(url, file)` 得到用户选择的文件。 |
| `decoders`、`derivedTopics` | `registerDecoder` 返回 base64。`registerDerivedTopic` 返回可序列化的派生值。两者在原始消息面板使用。 |
| `imageOverlays`、`mapLayers`、`timelineTracks` | `registerOverlay` 返回标记数组。图像与相机墙使用归一化 `x,y,w,h`，地图支持 `lat,lon`，时间轴支持 `timeNs`。每层最多展示 512 项。3D 继续使用 `registerLayer`。 |

`data:read` 控制 `bytes`、`query` 和 `sendEvent`。范围查询应检查 `truncated`。跨包事件接收方由用户在发送方配置中指定。`runWorker` 的函数必须能脱离外层闭包运行，`runWasm` 用于调用数值导出。运行统计包括调用、订阅、等待、平均耗时与传输量。包摘要用于内容校验，作者为自报信息。可按来源停用和阻止安装。

## 包

`.xvext` 是 zip（store，不压缩）。`manifest.json` 在根下：

| 字段 | 含义 |
| --- | --- |
| `name` | 小写字母、数字与连字符（`my-ext`）。也是存储的命名空间。 |
| `version` | 语义化版本（`1.2.0`）。 |
| `engines` | 必填的扩展引擎版本声明（`>=3.0.0`）。引擎版本与查看器自己的版本号无关。 |
| `displayName`、`description`、`author`、`license`、`homepage` | 显示在「扩展」视图与注册表里。 |
| `entry` | 入口模块，包内的相对路径。缺省 `main.js`。必须是 ES module，除了自己建的 blob / data 地址外不能 import 任何东西。 |
| `permissions` | 扩展能做什么，见下表。没写的运行时一律拒绝。 |
| `dependencies` | 最多 16 条必需扩展，例如 `{ "name": "my-provider", "version": "^1.0.0" }`。版本支持精确值、`>=`、`^` 和 `~`。先安装并启用所需版本。依赖失效时应用暂停使用相关扩展，条件恢复后继续加载。 |
| `hosts` | 有 `network` 能力时可连的地址，按内容安全策略的来源写法（`https://api.example.com`、`wss://robot.local:9001`、`https://*.example.com`）。不写就是哪儿都不许连。 |
| `contributes` | `panels`、`layers`、`transforms`、`dataSources`、`themes` 和上方的工作台贡献点。 |

示例：

```json
{
  "name": "hello-panel",
  "version": "1.0.0",
  "engines": ">=3.0.0",
  "permissions": ["data:read", "playback:control"],
  "contributes": { "panels": [{ "type": "clock", "title": "播放头时钟" }] }
}
```

面板的完整类型名是 `<扩展名>/<type>`（`hello-panel/clock`），布局里写的就是它。

## 能力

| 能力 | 放开什么 |
| --- | --- |
| `data:read` | `channels`、`timeRange`、`rawMessage`、`message`、`series`、`tfTree`、`subscribe`、`unsubscribe`。 |
| `playback:control` | `seek`、`play`、`pause`、`setPlaybackRate`、`playbackState`。 |
| `layout:read` | `layout`。 |
| `network` | 对外连接，只限 `hosts` 里的地址。没有它时 `fetch`、`WebSocket`、`XMLHttpRequest`、`EventSource` 被拦两道：沙箱的内容安全策略（`connect-src 'none'`），以及运行时把它们换成了会抛错的函数。 |
| `storage` | 扩展自己的键值存储。 |

要用没声明的能力，调用被拒绝，`error.code` 是 `"permission_denied"`，宿主记一条日志；「扩展」视图里能看到被拒绝了几次。
`log`、`publishMessage`、`finishSource` 不需要能力（推数据的前提是清单里登记了这个数据源）。

## 能贡献什么

### 面板

| 成员 | 说明 |
| --- | --- |
| `panel: string` | 面板类型（扩展内的短名，就是 registerPanel 的第一个参数） |
| `instance: string` | 这个面板实例的 id（同一个面板开两个窗口时各不相同；存储按它分开就不会串） |
| `onEvent: (name: ExtEventName, fn: (params: unknown) =&gt; void) =&gt; () =&gt; void` | 订阅事件：source（数据源换了）、time（播放头）、message（订阅的通道有新消息）、theme（令牌表）；返回退订函数 |
| `onResize: (fn: (size: { width: number; height: number }) =&gt; void) =&gt; () =&gt; void` | 面板容器尺寸变了：参数 { width, height }（CSS 像素） |

面板实例打开时调 `mount`：给它要渲染进去的元素和一个上下文，可以返回清理函数（面板关闭或换包时调）。靠事件保持更新，中间没有 React：
`ctx.onEvent("time", …)`、`xvdata.subscribe([...])` 之后的 `ctx.onEvent("message", …)`、`ctx.onEvent("resize", …)`。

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

### 3D 图层

`registerLayer(name, { build })`：每次场景重建之前，宿主在扩展的后台沙箱里调 `build({ timeNs })`，把返回的实体（`foxglove.SceneUpdate` 的形状，`frame_id` 走 TF）
并进场景。`build` 抛错时这一帧跳过这个图层，场景的其余部分不受影响。

### 消息转换

`registerTransform(name, { transform })` 通过 `topicPattern` 匹配完整话题、前缀或 `*`。回调接收 base64 字节和 `{ topic, channelId }`，建议返回 base64 编码的 UTF-8 JSON。原始消息面板先显示原文，后台完成后刷新结果。可以勾选「原始字节」绕过转换。转换不会写回录制。

### 数据源

数据源扩展把查看器自己打不开的东西——CSV 文件、私有二进制格式、某家厂商的 WebSocket 协议——变成消息：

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

在「打开」菜单中输入 `csv:<地址>`。前缀 `<id>:` 直接指定扩展，`open` 接收去掉前缀后的地址。对普通 HTTP(S) 和相对地址，`probe` 仅收到去掉路径、查询参数与片段的文件名。需要完整地址时请使用显式前缀。`open` 运行期间宿主用推来的消息攒一个可回放的源，所以能拖回去看；
同一话题上时间早于上一条的消息会被丢掉。`encoding` 是 `json`，或带消息定义（`schema`）的 `cdr` / `ros1`。扩展提供的数据源没有视频轨，也没有 TF 快照。

### 皮肤

皮肤贡献一组设计令牌（`--xv-*`），出现在皮肤切换里，名字是 `<扩展名>.<id>`。走查看器现有的 `data-skin` 机制，所以入口模块可以是空的。

```json
"contributes": { "themes": [{ "id": "night", "title": "Night", "tokens": { "--xv-accent": "#2dd4bf" } }] }
```

## 沙箱

- **不透明源。** iframe 只有 `sandbox="allow-scripts"`：`self.origin` 是 `null`，查看器的 DOM、`localStorage`、cookie 都够不着（访问 `parent.document` 会抛错）。存东西用 `storage` API。
- **内容安全策略。** 脚本：只有运行时自己和沙箱里建的 blob。样式：只许内联。图片：`data:` 与 `blob:`。连接：`hosts` 里的地址，否则一个不许。不放子框架、插件、表单。Worker 可以从 blob 起（继承同一份策略）。
- **面板实例各一个沙箱**，后台贡献（图层、转换、数据源）另有一个不显示的沙箱。它们不共享模块级状态；同一个扩展的面板和图层要通信，走宿主的 API。
- **与查看器隔离。** 扩展抛错只显示在它自己的面板里（带「重新加载」按钮），并在「扩展」视图里列出来；到不了界面的其余部分。图层或转换抛错，那一次调用跳过它。
- **主题。** 宿主把当前的设计令牌传进沙箱；样式里写 `color: var(--xv-accent)` 就跟着查看器的主题与皮肤走（变了会发 `theme` 事件）。

## API v3——沙箱里的 `xvdata`

| 成员 | 说明 |
| --- | --- |
| `version: 3` | API 主版本（现在是 3） |
| `extName: string` | 这个扩展在清单里的名字 |
| `registerPanel(type, def): void` | 登记一个面板：出现在「功能面板」菜单里，类型名是 `<扩展名>/<type>` |
| `registerLayer(name, def): void` | 登记一个 3D 图层：每次场景重建时调用 build，返回 SceneUpdate 的实体（frame_id 走 TF） |
| `registerTransform(name, def): void` | 登记一个消息转换器：把私有 schema 的原始字节（base64）转成文本（JSON 的话面板就能直接读） |
| `registerDataSource(id, def): void` | 登记一个数据源：地址栏里以 `<id>:` 开头的地址交给它。probe 返回真值表示认这个地址；open 里用 publishMessage 往宿主推消息、推完调 finishSource |
| `publishMessage(m): Promise&lt;unknown&gt;` | 数据源往宿主推一条消息（负载 base64）；时间早于同一话题上一条的会被丢掉 |
| `finishSource(): Promise&lt;unknown&gt;` | 数据源推完了：宿主把它冻结成可回放的源 |
| `onEvent(name, fn): () =&gt; void` | 订阅事件：source（数据源换了）、time（播放头）、message（订阅的通道有新消息）、resize、theme；返回退订函数 |
| `channels(): Promise&lt;{ id: number; topic: string; encoding: string; schemaName?: string; recommendedPanel?: string }[]&gt;` | 当前数据源的通道表 |
| `timeRange(): Promise&lt;{ startNs: number; endNs: number }&gt;` | 当前数据源的时间范围（纳秒）；没打开包时两端都是 0 |
| `rawMessage(channelId, tNs): Promise&lt;{ tNs: number; topic: string; base64: string; size: number } \| null&gt;` | 时刻 t（含）之前最新一条消息的原始字节；没有返回 null |
| `message(channelId, tNs): Promise&lt;unknown&gt;` | 同一条消息解码后的值（json 通道是解析后的对象，ROS 消息是字段树）；解不了返回 null |
| `series(channelId, path, t0Ns, t1Ns, filter?): Promise&lt;{ times: number[]; values: (number \| null)[] }&gt;` | 一条数值曲线：[t0, t1] 内按 path 取值（缺值 / 非有限值是 null） |
| `tfTree(tNs): Promise&lt;unknown&gt;` | 时刻 t 的 TF 树（所有 TF 通道合并；与 3D 面板用的是同一个快照） |
| `subscribe(channelIds): Promise&lt;unknown&gt;` | 订阅通道：播放头经过新消息时发 message 事件 |
| `unsubscribe(): Promise&lt;unknown&gt;` | 退订全部通道 |
| `seek(tNs): Promise&lt;void&gt;` | 跳转播放头（纳秒，绝对时间） |
| `play(): Promise&lt;void&gt;` | 开始播放 |
| `pause(): Promise&lt;void&gt;` | 暂停 |
| `setPlaybackRate(rate): Promise&lt;void&gt;` | 设播放倍速（与播放条里的档位一致） |
| `playbackState(): Promise&lt;{ timeNs: number; playing: boolean; rate: number }&gt;` | 当前的播放状态：播放头、是否在播、倍速 |
| `layout(): Promise&lt;unknown&gt;` | 当前布局（与「分享布局」导出的是同一份 JSON） |
| `storage: { get(key: string): Promise&lt;string \| null&gt;; set(key: string, value: string): Promise&lt;void&gt;; delete(key: string): Promise&lt;void&gt;; keys(): Promise&lt;string[]&gt; }` | 这个扩展自己的键值存储（按扩展名隔离，存在浏览器本地） |
| `log(...args): Promise&lt;void&gt;` | 往宿主控制台记一条（带扩展名前缀） |
| `locale: string` | 当前界面语言 |
| `settings: Readonly&lt;Record&lt;string,unknown&gt;&gt;` | 当前扩展和面板实例的配置 |
| `query(channelId, startNs, endNs, limit?): Promise&lt;{messages:unknown[];truncated:boolean}&gt;` | 查询纳秒区间内的消息，检查 truncated 判断是否还有结果 |
| `bytes(channelId, tNs): Promise&lt;ArrayBuffer\|null&gt;` | 读取指定时刻的原始二进制消息 |
| `sendEvent(name, value): Promise&lt;void&gt;` | 向同一扩展实例组和获准的接收方发送事件 |
| `runWorker(job, data, timeout?): Promise&lt;R&gt;` | 在独立 Worker 中执行可序列化、无闭包依赖的函数 |
| `runWasm(buffer, method, args?): Promise&lt;number&gt;` | 在 Worker 中调用 WASM 的数值导出函数 |
| `registerCommand(id, fn): void` | 登记清单声明的命令回调 |
| `registerOverlay(id, fn): void` | 登记图像、地图或时间轴上的标记绘制回调 |
| `registerDerivedTopic(id, fn): void` | 登记原始消息面板的派生话题 |
| `registerDecoder(id, fn): void` | 登记解码器并返回 base64 编码的消息 |

事件（`onEvent`）带的参数：

| 事件 | 参数 |
| --- | --- |
| `source` | 新数据源的 `{ channels, startNs, endNs }`；关闭时是 `null`。 |
| `time` | `{ timeNs, playing, rate }`，播放时约每秒 10 次。 |
| `message` | 订阅的通道上每条新消息的 `{ channelId, tNs, topic, value }`。 |
| `resize` | 面板容器的 `{ width, height }`（CSS 像素）。 |
| `theme` | 新的设计令牌表。 |

## 安装与分发

查看器的「工具 → 扩展」：

- **从文件**——选一个 `.xvext`。
- **从地址**——任何 `http(s)://…xvext`。
- **从注册表**——一份静态的 `registry.json`，列着包和它们的 SHA-256；查看器下载后先核对哈希、校验清单，再装。每个部署都自带官方注册表（`/registry/registry.json`）；任何人都能自建：

```json
{
  "schema": 1,
  "extensions": [
    { "name": "hello-panel", "title": "Hello panel", "version": "1.0.0",
      "url": "extensions/hello-panel-1.0.0.xvext", "sha256": "7798…", "permissions": ["data:read"] }
  ]
}
```

装上的扩展存在浏览器里（IndexedDB，按查看器的源分开）。「扩展」视图列出它们的能力与贡献，可以停用、移除、重新加载，也显示错误与被拒绝的调用。
同来源、同作者的可执行扩展升级后，可点击「恢复上一版本」切换到本机保留的旧版本，离线时也能操作。切换前会显示旧版本的权限，移除扩展时同时删除回退副本。

可执行扩展的发布者可以用 P-256 私钥为每个目录条目签名。私钥须保存在仓库外。

```sh
node --experimental-strip-types registry/sign-publisher.mjs package.xvext entry.json /secure/publisher.pem
```

把输出的 `entry` 加入目录。条目包含独立签名和扩展包摘要。通过可信渠道分发公钥配置 JSON，字段是
`registry`（完整 HTTPS 目录地址）、`name`、`author` 和 `key`（输出的 `publicKey`）。
用户在「扩展 → 发布者签名」粘贴配置，与发布者核对 SHA-256 公钥指纹后确认。受信任公钥约束的扩展
后续只能通过匹配的签名目录安装。安装签名扩展前须先信任公钥，轮换后要重新配置。
回退时，本机存档的公钥指纹及发布者也须与当前公钥配置一致。
签名使用 [Web Crypto ECDSA P-256 与 SHA-256](https://www.w3.org/TR/webcrypto/#ecdsa)，
签名内容是 UTF-8 编码的 JSON 数组 `["traxis.xvext.publisher.v1",name,version,author,sha256]`。

用 CLI：

```sh
xvdata ext pack my-ext -o my-ext.xvext            # 打包（打印 sha256 与一条可直接用的注册表条目）
xvdata ext validate my-ext.xvext                   # 清单、入口文件、条目名
xvdata ext list  --registry https://example.com/registry.json
xvdata ext install hello-panel --registry https://example.com/registry.json
xvdata ext install https://example.com/my-ext-1.0.0.xvext   # 按地址（--sha256 可以钉死内容）
xvdata ext remove hello-panel
```

CLI 装进一个目录（`~/.xvdata/extensions`，或 `--dir`），并在目录里写一份 `index.json`——地址是相对文件名、带哈希的注册表。用任何静态服务器把这个目录提供出去，
再把查看器的注册表地址指向它的 `index.json` 就行。

### 依赖扩展的布局

布局可以写明它是配着哪些扩展做的：

```json
{ "version": 2, "extensions": [{ "name": "hello-panel", "version": "^1.0.0" }], "outerWindows": { … }, "inner": { … } }
```

打开这样的布局（分享链接、包里带的 `layout.json`）时缺扩展，查看器把缺的列出来、连同它们要的能力，并提供一键安装（布局里给了地址就用它，否则去注册表找）。

### 开发

`?ext=<地址>` 只在当前会话里加载一个包，不安装（在「扩展」视图里标为「开发」）。每次刷新都重新取，所以 `node pack.mjs` + 刷新浏览器就是整个循环。
扩展的错误与被拒绝的调用显示在「扩展」视图里；`xvdata.log` 的内容带 `[xv-ext:<名字>]` 前缀进浏览器控制台。

## 版本与弃用

沙箱中的 `xvdata.version` 固定为 `3`。`engines` 接受 `>=3.0.0`、`3.0.0`、`^3.0.0` 或 `~3.0.0`。扩展包自身的 `version` 可独立编号。旧包需按 API 3 适配并重新打包，运行时不做版本回退。
