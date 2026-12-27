/**
 * 扩展沙箱与宿主之间的消息（X1.2 / X1.3）。两边都只认这里定义的形状；每条消息都带 `xv: 3`，
 * 别的 postMessage（浏览器扩展、嵌进来的第三方页面发的）一律不理。
 *
 * 宿主一侧在 host.ts；沙箱一侧是一份独立的普通脚本 public/ext-sandbox/runtime.js
 * （它不能 import 应用里的代码，消息形状照着这里手写一份——改了这里要同步改那边）。
 */
import type { ExtPermission } from "./manifest";

/** 宿主 → 沙箱 */
export type HostMessage =
  /** 沙箱发来 ready 之后发：这个扩展是谁、有哪些能力、这次是面板还是后台，以及入口模块的源码 */
  | {
      xv: 3;
      kind: "init";
      locale:string;
      settings?:Record<string,unknown>;
      ext: string;
      permissions: ExtPermission[];
      mount: ExtMount | null;
      /** 设计令牌（--xv-* → 值），扩展的样式照常用 var() */
      theme: Record<string, string>;
      /** CSP connect-src 的来源列表；空数组 = 不许联网 */
      connectSrc: string[];
      /** 入口模块源码（ES module） */
      source: string;
    }
  /** 一次调用的应答 */
  | { xv: 3; kind: "reply"; id: number; ok: true; result: unknown }
  | { xv: 3; kind: "reply"; id: number; ok: false; error: { code: string; message: string } }
  /** 事件 */
  | { xv: 3; kind: "event"; name: ExtEventName; params: unknown }
  /** 宿主调沙箱里登记的处理函数（图层的 build、消息转换、数据源的 probe / open）：结果走 kind:"result" */
  | { xv: 3; kind: "invoke"; id: number; key: string; args: unknown };

export type ExtEventName =
  /** 数据源换了（打开 / 切换 / 关闭）：{ channels, startNs, endNs } 或 null */
  | "source"
  /** 播放头（约 10 Hz，播放中才有）：{ timeNs, playing, rate } */
  | "time"
  /** 订阅的通道有了新消息（播放头经过时）：{ channelId, tNs, topic, value } */
  | "message"
  /** 面板容器尺寸变了：{ width, height } */
  | "resize"
  /** 主题 / 皮肤换了：设计令牌表 */
  | "theme" | "locale" | "settings" | "unmount" | "bus";

export interface ExtMount {
  /** 面板类型（扩展内的短名） */
  panel: string;
  /** 实例 id（窗口 id） */
  instance: string;
  settings?:Record<string,unknown>;
}

/** 沙箱 → 宿主 */
export type SandMessage =
  /** 文档就绪，等 init */
  | { xv: 3; kind: "ready" }
  /** 入口模块的顶层代码跑完了（登记都发生在那一步） */
  | { xv: 3; kind: "loaded" }
  /** 扩展里的未捕获错误 / 入口执行失败 / 该登记的没登记 */
  | { xv: 3; kind: "error"; message: string }
  | { xv: 3; kind: "call"; id: number; method: string; params: unknown }
  /** 运行期登记：清单里声明过的贡献项有了处理函数 */
  | { xv: 3; kind: "reg"; what: "panel" | "layer" | "transform" | "datasource" | "command" | "draw" | "derive"; key: string }
  /** 宿主发起的调用的结果 */
  | { xv: 3; kind: "result"; id: number; ok: true; result: unknown }
  | { xv: 3; kind: "result"; id: number; ok: false; error: string };

/** 登记项的键：`panel:<type>`、`layer:<name>`、`transform:<name>`、`datasource:<id>:probe|open` */
export const regKey = {
  panel: (type: string) => `panel:${type}`,
  layer: (name: string) => `layer:${name}`,
  transform: (name: string) => `transform:${name}`,
  probe: (id: string) => `datasource:${id}:probe`,
  open: (id: string) => `datasource:${id}:open`,
};

export const XV_EXT_MARKER = 3;

type Permission = ExtPermission;

/** 调用方法 → 需要的能力。表里没有的方法一律不给；`null` = 不需要能力 */
export const METHOD_PERMISSION: Record<string, Permission | null> = {
  bytes:"data:read",
  query:"data:read",
  bus:"data:read",
  channels: "data:read",
  timeRange: "data:read",
  rawMessage: "data:read",
  message: "data:read",
  series: "data:read",
  tfTree: "data:read",
  subscribe: "data:read",
  unsubscribe: "data:read",
  seek: "playback:control",
  play: "playback:control",
  pause: "playback:control",
  setPlaybackRate: "playback:control",
  playbackState: "playback:control",
  layout: "layout:read",
  storageGet: "storage",
  storageSet: "storage",
  storageDelete: "storage",
  storageKeys: "storage",
  // 日志谁都能发；数据源往宿主推数据不需要额外能力——能推的前提是清单里声明了这个数据源
  log: null,
  dsPublish: null,
  dsFinish: null,
};

export const isHostMessage = (d: unknown): d is HostMessage =>
  typeof d === "object" && d !== null && (d as { xv?: unknown }).xv === XV_EXT_MARKER;
export const isSandMessage = (d: unknown): d is SandMessage =>
  typeof d === "object" && d !== null && (d as { xv?: unknown }).xv === XV_EXT_MARKER;

/** 沙箱里 `xvdata.registerPanel` 传进来的上下文 */
export interface SandPanelCtx {
  /** 面板类型（扩展内的短名，就是 registerPanel 的第一个参数） */
  panel: string;
  /** 这个面板实例的 id（同一个面板开两个窗口时各不相同；存储按它分开就不会串） */
  instance: string;
  /** 订阅事件：source（数据源换了）、time（播放头）、message（订阅的通道有新消息）、theme（令牌表）；返回退订函数 */
  onEvent: (name: ExtEventName, fn: (params: unknown) => void) => () => void;
  /** 面板容器尺寸变了：参数 { width, height }（CSS 像素） */
  onResize: (fn: (size: { width: number; height: number }) => void) => () => void;
}

/**
 * API v3 工作台沙箱。数据访问经 RPC，由宿主校验清单权限。
 */
export interface ExtensionApi3 {
  /** API 主版本（现在是 3） */
  readonly version: 3;
  /** 这个扩展在清单里的名字 */
  readonly extName: string;
  /** 登记一个面板：出现在「功能面板」菜单里，类型名是 `<扩展名>/<type>` */
  registerPanel(type: string, def: { mount: (body: HTMLElement, ctx: SandPanelCtx) => void | (() => void) }): void;
  /** 登记一个 3D 图层：每次场景重建时调用 build，返回 SceneUpdate 的实体（frame_id 走 TF） */
  registerLayer(name: string, def: { build: (ctx: { timeNs: number }) => unknown[] }): void;
  /** 登记一个消息转换器：把私有 schema 的原始字节（base64）转成文本（JSON 的话面板就能直接读） */
  registerTransform(name: string, def: { transform: (base64: string, meta: { topic: string; channelId: number }) => string }): void;
  /** 登记一个数据源：地址栏里以 `<id>:` 开头的地址交给它。probe 返回真值表示认这个地址；open 里用 publishMessage 往宿主推消息、推完调 finishSource */
  registerDataSource(id: string, def: { probe?: (filename: string) => boolean; open: (url: string, file?: File) => void | Promise<void> }): void;
  /** 数据源往宿主推一条消息（负载 base64）；时间早于同一话题上一条的会被丢掉 */
  publishMessage(m: { topic: string; schemaName?: string; encoding: string; logTimeNs: number; base64: string; schema?: string }): Promise<unknown>;
  /** 数据源推完了：宿主把它冻结成可回放的源 */
  finishSource(): Promise<unknown>;
  /** 订阅事件：source（数据源换了）、time（播放头）、message（订阅的通道有新消息）、resize、theme；返回退订函数 */
  onEvent(name: ExtEventName, fn: (params: unknown) => void): () => void;
  /** 当前数据源的通道表 */
  channels(): Promise<{ id: number; topic: string; encoding: string; schemaName?: string; recommendedPanel?: string }[]>;
  /** 当前数据源的时间范围（纳秒）；没打开包时两端都是 0 */
  timeRange(): Promise<{ startNs: number; endNs: number }>;
  /** 时刻 t（含）之前最新一条消息的原始字节；没有返回 null */
  rawMessage(channelId: number, tNs: number): Promise<{ tNs: number; topic: string; base64: string; size: number } | null>;
  /** 同一条消息解码后的值（json 通道是解析后的对象，ROS 消息是字段树）；解不了返回 null */
  message(channelId: number, tNs: number): Promise<unknown>;
  /** 一条数值曲线：[t0, t1] 内按 path 取值（缺值 / 非有限值是 null） */
  series(channelId: number, path: string, t0Ns: number, t1Ns: number, filter?: string): Promise<{ times: number[]; values: (number | null)[] }>;
  /** 时刻 t 的 TF 树（所有 TF 通道合并；与 3D 面板用的是同一个快照） */
  tfTree(tNs: number): Promise<unknown>;
  /** 订阅通道：播放头经过新消息时发 message 事件 */
  subscribe(channelIds: number[]): Promise<unknown>;
  /** 退订全部通道 */
  unsubscribe(): Promise<unknown>;
  /** 跳转播放头（纳秒，绝对时间） */
  seek(tNs: number): Promise<void>;
  /** 开始播放 */
  play(): Promise<void>;
  /** 暂停 */
  pause(): Promise<void>;
  /** 设播放倍速（与播放条里的档位一致） */
  setPlaybackRate(rate: number): Promise<void>;
  /** 当前的播放状态：播放头、是否在播、倍速 */
  playbackState(): Promise<{ timeNs: number; playing: boolean; rate: number }>;
  /** 当前布局（与「分享布局」导出的是同一份 JSON） */
  layout(): Promise<unknown>;
  /** 这个扩展自己的键值存储（按扩展名隔离，存在浏览器本地） */
  storage: { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void>; delete(key: string): Promise<void>; keys(): Promise<string[]> };
  /** 往宿主控制台记一条（带扩展名前缀） */
  log(...args: unknown[]): Promise<void>;
  /** 当前界面语言 */
  readonly locale:string;
  /** 当前扩展和面板实例的配置 */
  readonly settings:Readonly<Record<string,unknown>>;
  /** 查询纳秒区间内的消息，检查 truncated 判断是否还有结果 */
  query(channelId:number,startNs:number,endNs:number,limit?:number):Promise<{messages:unknown[];truncated:boolean}>;
  /** 读取指定时刻的原始二进制消息 */
  bytes(channelId:number,tNs:number):Promise<ArrayBuffer|null>;
  /** 向同一扩展实例组和获准的接收方发送事件 */
  sendEvent(name:string,value:unknown):Promise<void>;
  /** 在独立 Worker 中执行可序列化、无闭包依赖的函数 */
  runWorker<T,R>(job:(data:T)=>R|Promise<R>,data:T,timeout?:number):Promise<R>;
  /** 在 Worker 中调用 WASM 的数值导出函数 */
  runWasm(buffer:ArrayBuffer,method:string,args?:number[]):Promise<number>;
  /** 登记清单声明的命令回调 */
  registerCommand(id:string,fn:(args:{timeNs?:number;target?:unknown})=>CommandResponse|Promise<CommandResponse>):void;
  /** 登记图像、地图或时间轴上的标记绘制回调 */
  registerOverlay(id:string,fn:(args:{timeNs?:number;panel:string;topic?:string;crs?:string;width?:number;height?:number;start?:number;end?:number})=>Marker[]|Promise<Marker[]>):void;
  /** 登记原始消息面板的派生话题 */
  registerDerivedTopic(id:string,fn:(args:DerivedTopicSample)=>unknown):void;
  /** 登记解码器并返回 base64 编码的消息 */
  registerDecoder(id:string,fn:(base64:string,meta:{topic:string;channelId:number})=>string):void;
}
type CommandResponse=void|{message?:string;panel?:string;download?:string};
type Marker={x?:number;y?:number;lat?:number;lon?:number;timeNs?:number;w?:number;h?:number;label?:string;series?:number};

/** Return a JSON value. Live calls are serialized per output and use source time, including during UI pause. */
export interface DerivedTopicSample {
  topic:string;base64:string;timeNs:number;encoding:string;schemaName?:string;
  mode:"preview"|"snapshot"|"live";
  /** Monotone input ordinal within this subscription, including dropped arrivals. */
  sequence?:number;
  /** Cumulative queue and size drops, separate from callback errors. */
  dropped?:number;
}
