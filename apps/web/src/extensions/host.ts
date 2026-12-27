/**
 * 扩展宿主（X1.2）：给一个扩展实例开沙箱、收发消息、按清单里的能力放行调用。
 *
 * 沙箱是 <iframe sandbox="allow-scripts"> 指到 /ext-sandbox/index.html（public/ext-sandbox/）：不透明源，
 * 拿不到宿主的 DOM 与同源存储，只通 postMessage。一个扩展可以有多个沙箱——面板实例各一个（面板要出自己的 DOM，
 * 一个 iframe 只能显示在一个地方），另有后台贡献（图层 / 转换 / 数据源）时再开一个不显示的。它们互不共享状态。
 *
 * 这里不碰 React，也不直接碰数据源：数据访问由应用启动时注入的 ExtHostBindings 提供（App.tsx）。
 */
import type { ExtManifest, ExtPermission } from "./manifest";
import { isSandMessage, METHOD_PERMISSION, type ExtEventName, type HostMessage } from "./protocol";
import { getLocale,t } from "../i18n";

/** 给沙箱的设计令牌（扩展的样式照常用 var(--xv-accent) 这些）。只给颜色 / 字体 / 间距，布局尺寸类的不给。 */
export const SANDBOX_TOKENS = [
  "--xv-bg", "--xv-bg-elevated", "--xv-bg-hover", "--xv-bg-active", "--xv-surface-sunken",
  "--xv-text", "--xv-text-mid", "--xv-text-dim", "--xv-text-faint",
  "--xv-border", "--xv-border-strong", "--xv-border-subtle",
  "--xv-accent", "--xv-accent-contrast", "--xv-accent-soft", "--xv-accent-strong",
  "--xv-ok", "--xv-warn", "--xv-danger", "--xv-highlight",
  "--xv-font-ui", "--xv-font-mono", "--xv-font-size-2xs", "--xv-font-size-xs", "--xv-font-size-sm", "--xv-font-size-lg",
  "--xv-radius-sm", "--xv-radius-md", "--xv-radius-lg",
  "--xv-space-2", "--xv-space-4", "--xv-space-6", "--xv-space-8", "--xv-space-12",
  "--xv-series-1", "--xv-series-2", "--xv-series-3", "--xv-series-4", "--xv-series-5", "--xv-series-6", "--xv-series-7", "--xv-series-8",
] as const;

export interface ExtChannel {
  id: number;
  topic: string;
  encoding: string;
  schemaName?: string;
  recommendedPanel?: string;
}

export interface ExtSeries {
  times: number[];
  values: (number | null)[];
}

/** 数据源扩展推来的一条消息 */
export interface ExtPublished {
  video?: import("./recordingMedia").VideoSample;
  topic: string;
  schemaName?: string;
  /** 消息编码：json / cdr / ros1 … */
  encoding: string;
  /** ROS 消息的定义文本（cdr / ros1 解码用） */
  schema?: string;
  logTimeNs: number;
  base64: string;
}

/**
 * 应用侧的能力（App 启动时注入一次）。没打开包时各查询返回空值，不抛错。
 * 这些方法在扩展发来调用时才被执行，实现里不要信任参数（通道 id 越界、时间超出范围都要自己兜住）。
 */
export interface ExtHostBindings {
  /** 当前数据源的概要；没打开包时 null */
  source(): { url: string; channels: ExtChannel[]; startNs: number; endNs: number } | null;
  rawMessage(channelId: number, tNs: number): { tNs: number; topic: string; base64: string; size: number } | null;
  message(channelId: number, tNs: number): unknown;
  series(channelId: number, path: string, t0Ns: number, t1Ns: number, filter?: string): ExtSeries;
  tfTree(tNs: number): unknown;
  /** 时刻 t 之前最新一条消息的 logTime；没有返回 -1（只查索引，给订阅用） */
  latestLogTime(channelId: number, tNs: number): number;
  /** 播放头 / 播放状态变了（约 10 Hz）；返回退订函数 */
  onPlayhead(fn: (state: { timeNs: number; playing: boolean; rate: number }) => void): () => void;
  /** 数据源换了（打开 / 切换 / 关闭）；参数是 source() 的结果（关闭时 null）；返回退订函数 */
  onSourceChange(fn: (info: ReturnType<ExtHostBindings["source"]>) => void): () => void;
  seek(tNs: number): void;
  play(): void;
  pause(): void;
  setPlaybackRate(rate: number): void;
  layout(): unknown;
  query(channelId:number,start:number,end:number,limit:number):unknown[];
  bytes(channelId:number,tNs:number):Uint8Array|undefined;
  playbackState():{timeNs:number;playing:boolean;rate:number};
}

// Share decoded snapshots only within a display frame. postMessage clones before delivery.
const decoded=new Map<string,unknown>();
let clearFrame=0;
function sharedMessage(host:ExtHostBindings,id:number,time:number){
  const key=id+"/"+time;
  if(decoded.has(key))return decoded.get(key);
  const value=host.message(id,time);
  if(decoded.size<64)decoded.set(key,value);
  if(!clearFrame)clearFrame=requestAnimationFrame(()=>{decoded.clear();clearFrame=0;});
  return value;
}
let bindings: ExtHostBindings | null = null;

export function setExtHostBindings(b: ExtHostBindings | null): void {
  bindings = b;
}

export function extHostBindings(): ExtHostBindings | null {
  return bindings;
}

/** 沙箱文档的地址：相对页面（应用可以部署在子路径下） */
export function sandboxDocumentUrl(): string {
  return new URL("ext-sandbox/index.html", document.baseURI).href;
}

export function currentThemeTokens(): Record<string, string> {
  const cs = getComputedStyle(document.documentElement);
  const out: Record<string, string> = {};
  for (const name of SANDBOX_TOKENS) out[name] = cs.getPropertyValue(name).trim();
  return out;
}

/** 有 network 能力且清单写了地址才放开；别的都是不许联网 */
export const connectSourcesOf = (manifest: ExtManifest): string[] =>
  manifest.permissions.includes("network") ? manifest.hosts ?? [] : [];

export interface SandboxSpec {
  settings?:Record<string,unknown>;
  manifest: ExtManifest;
  /** 入口模块源码 */
  source: string;
  /** 面板实例（null = 后台沙箱） */
  mount?: { panel: string; instance: string; settings?:Record<string,unknown> } | null;
}

/** 所有活着的沙箱（后台的 + 面板实例的）：广播事件用 */
const liveSandboxes = new Set<Sandbox>();

/** 给所有沙箱发一个事件（time / source / theme） */
export function broadcastToSandboxes(name: ExtEventName, params: unknown): void {
  if(name==="source")decoded.clear();
  for (const sb of liveSandboxes) sb.emit(name, params);
}

/** 某个扩展全部沙箱里被拒绝的调用（方法 → 次数合计；「扩展」视图里给人看） */
export function deniedOf(name: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const sb of liveSandboxes) {
    if (sb.manifest.name !== name) continue;
    for (const [method, n] of sb.denied) out.set(method, (out.get(method) ?? 0) + n);
  }
  return out;
}

export interface SandboxHooks {
  /** 扩展里的错误（未捕获的、入口执行失败、该登记的没登记） */
  onError?: (message: string) => void;
}

/** 宿主发起的调用最多等多久：扩展的处理函数卡死不能把宿主拖住 */
const INVOKE_TIMEOUT_MS = 30_000;

export class Sandbox {
  readonly manifest: ExtManifest;
  readonly iframe: HTMLIFrameElement;
  /** 入口模块跑完（loaded）时兑现；沙箱在等 init 时还没发完的登记之后不会再有 */
  readonly ready: Promise<void>;
  /** 运行期登记上的项（`panel:<type>`、`layer:<name>` …）；清单里声明了却没登记的不会出现 */
  readonly registered = new Set<string>();
  /** 被拒绝的调用：方法 → 次数（「扩展」视图里给人看） */
  readonly denied = new Map<string, number>();

  private readonly hooks: SandboxHooks;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private win: Window | null = null;
  private readyResolve!: () => void;
  private subscribed = new Set<number>();
  private unsubPlayhead: (() => void) | null = null;
  private lastSeen = new Map<number, number>();
  private disposed = false;
  peers="";
  publisher:{publish(m:ExtPublished):boolean;finish():void}|null=null;
  get load(){return {pending:this.pending.size,subscriptions:this.subscribed.size,calls:this.calls,ms:this.elapsed,bytes:this.bytes};}
  private calls=0;
  private elapsed=0;
  private bytes=0;

  constructor(spec: SandboxSpec, hooks: SandboxHooks = {}) {
    this.manifest = spec.manifest;
    this.spec = spec;
    this.hooks = hooks;
    this.ready = new Promise((resolve) => {
      this.readyResolve = resolve;
    });
    this.iframe = document.createElement("iframe");
    this.iframe.setAttribute("sandbox", "allow-scripts");
    // 面板实例挂到宿主给的容器里；后台沙箱不显示，但要真的在文档里才运行——自己挂上（dispose 时移除）
    if (!spec.mount) {
      this.iframe.setAttribute("aria-hidden", "true");
      this.iframe.tabIndex = -1;
      this.iframe.style.cssText = "position:fixed;width:2px;height:2px;left:-9px;top:-9px;border:0;opacity:0;pointer-events:none";
      document.body.appendChild(this.iframe);
    }
    this.iframe.title = t("ext.sandbox.title", { name: spec.manifest.displayName });
    liveSandboxes.add(this);
    // 监听先挂、地址后设：runtime 的 ready 不会丢（它在文档脚本里同步发）
    window.addEventListener("message", this.onMessage);
    this.readyTimeout=window.setTimeout(()=>{
      this.hooks.onError?.(t("ext.sandbox.loadFail"));
      this.dispose();
    },15000);
    this.iframe.src = sandboxDocumentUrl();
  }

  private send = (msg: HostMessage): void => {
    this.win?.postMessage(msg, "*");
  };

  private init(spec: SandboxSpec): void {
    if (this.iframe.dataset.initSent) return;
    this.iframe.dataset.initSent = "1";
    this.send({
      xv: 3,
      kind: "init",
      locale:getLocale(),
      settings:spec.settings,
      ext: spec.manifest.name,
      permissions: spec.manifest.permissions,
      mount: spec.mount ?? null,
      theme: currentThemeTokens(),
      connectSrc: connectSourcesOf(spec.manifest),
      source: spec.source,
    });
  }

  private onMessage = (ev: MessageEvent<unknown>): void => {
    if (this.disposed || !this.iframe.contentWindow || ev.source !== this.iframe.contentWindow) return;
    const d = ev.data;
    if (!isSandMessage(d)) return;
    switch (d.kind) {
      case "ready":
        this.win = ev.source as Window;
        this.init(this.spec);
        return;
      case "loaded":
        clearTimeout(this.readyTimeout);
        this.readyResolve();
        return;
      case "error":
        this.hooks.onError?.(d.message);
        return;
      case "reg":
        this.registered.add(`${d.what}:${d.key}`);
        return;
      case "result": {
        const p = this.pending.get(d.id);
        if (!p) return;
        this.pending.delete(d.id);
        if (d.ok) p.resolve(d.result);
        else p.reject(new Error(d.error));
        return;
      }
      case "call":
        void this.handleCall(d.id, d.method, d.params);
        return;
    }
  };

  private readonly spec: SandboxSpec;
  private readonly readyTimeout:number;

  /** 入口模块跑完后调它里面登记的处理函数（图层 build、消息转换、数据源 probe / open） */
  invoke<T = unknown>(key: string, args: unknown): Promise<T> {
    return this.ready.then(
      () =>
        new Promise<T>((resolve, reject) => {
          if (this.disposed) return reject(new Error(t("ext.sandbox.closed")));
          if(this.pending.size>=16)return reject(new Error(t("ext.busy")));
          const id = this.nextId++;
          const start=performance.now();
          this.calls++;
          const timer = setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(t("ext.invokeTimeout", { ext: this.manifest.name, key, sec: INVOKE_TIMEOUT_MS / 1000 })));
          }, INVOKE_TIMEOUT_MS);
          this.pending.set(id, {
            resolve: (v) => {
              clearTimeout(timer);
              this.elapsed+=performance.now()-start;
              resolve(v as T);
            },
            reject: (e) => {
              clearTimeout(timer);
              reject(e);
            },
          });
          this.send({ xv: 3, kind: "invoke", id, key, args });
        }),
    );
  }

  emit(name: ExtEventName, params: unknown): void {
    if(name==="source"){this.lastSeen.clear();this.unsubscribe();}
    if((name==="source"||name==="bus")&&!this.manifest.permissions.includes("data:read"))return;
    if(name==="time"&&!this.manifest.permissions.some(p=>p==="data:read"||p==="playback:control"))return;
    if (!this.disposed) this.send({ xv: 3, kind: "event", name, params });
  }

  /** 主题 / 皮肤换了：把新的令牌表发过去 */
  refreshTheme(): void {
    this.emit("theme", currentThemeTokens());
  }

  private async handleCall(id: number, method: string, params: unknown): Promise<void> {
    const reply = (ok: boolean, payload: Record<string, unknown>) => this.send({ xv: 3, kind: "reply", id, ok, ...payload } as HostMessage);
    const need = Object.prototype.hasOwnProperty.call(METHOD_PERMISSION, method) ? METHOD_PERMISSION[method] : undefined;
    if (need === undefined) {
      this.noteDenied(method);
      return reply(false, { error: { code: "unknown_method", message: t("ext.unknownMethod", { method }) } });
    }
    if (need !== null && !this.manifest.permissions.includes(need as ExtPermission)) {
      this.noteDenied(method);
      return reply(false, { error: { code: "permission_denied", message: t("ext.permissionDenied", { ext: this.manifest.name, permission: need, method }) } });
    }
    const b = bindings;
    try {
      const p = (params ?? {}) as Record<string, unknown>;
      const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
      switch (method) {
        case "query":{
          if(!b||!Number.isFinite(p.start)||!Number.isFinite(p.end)||Number(p.end)<Number(p.start))throw Error("Invalid time range");
          const limit=Math.max(1,Math.min(2048,Math.floor(num(p.limit)||256)));
          const rows=b.query(num(p.channelId),num(p.start),num(p.end),limit+1);
          if(!Array.isArray(rows))throw Error("Unsupported query");
          return reply(true,{result:{messages:rows.slice(0,limit),truncated:rows.length>limit}});
        }
        case "bytes": {
          const idChannel=num(p.channelId),stamp=num(p.tNs);
          // Detach only an owned copy. The original may be backed by the live buffer or WASM.
          const view=b?.bytes(idChannel,stamp);
          const raw=view?null:b?.rawMessage(idChannel,stamp);
          const bytes=view?new Uint8Array(view):raw?Uint8Array.from(atob(raw.base64),c=>c.charCodeAt(0)):null;
          if(!bytes?.length)return reply(true,{result:null});
          this.bytes+=bytes.byteLength;
          this.win?.postMessage({xv:3,kind:"reply",id,ok:true,result:bytes.buffer},"*",[bytes.buffer]);
          return;
        }
        case "bus":
          for(const peer of liveSandboxes){
            const target=peer.manifest.name;
            if(peer!==this&&(target===this.manifest.name||this.peers.split(",").map(x=>x.trim()).includes(target)))
              peer.emit("bus",{...p,from:this.manifest.name});
          }
          return reply(true,{result:null});
        case "channels":
          return reply(true, { result: b ? b.source()?.channels ?? [] : [] });
        case "timeRange": {
          const s = b?.source();
          return reply(true, { result: s ? { startNs: s.startNs, endNs: s.endNs } : { startNs: 0, endNs: 0 } });
        }
        case "rawMessage":
          return reply(true, { result: b ? b.rawMessage(num(p.channelId), num(p.tNs)) : null });
        case "message":
          return reply(true, { result: b ? sharedMessage(b,num(p.channelId),num(p.tNs)) : null });
        case "series":
          return reply(true, { result: b ? b.series(num(p.channelId), String(p.path ?? ""), num(p.t0Ns), num(p.t1Ns), typeof p.filter === "string" ? p.filter : undefined) : { times: [], values: [] } });
        case "tfTree":
          return reply(true, { result: b ? b.tfTree(num(p.tNs)) : null });
        case "subscribe":
          return reply(true, { result: this.subscribe(Array.isArray(p.channelIds) ? p.channelIds.map(num).filter((x) => x > 0) : []) });
        case "unsubscribe":
          return reply(true, { result: this.unsubscribe() });
        case "seek":
          b?.seek(num(p.tNs));
          return reply(true, { result: null });
        case "play":
          b?.play();
          return reply(true, { result: null });
        case "pause":
          b?.pause();
          return reply(true, { result: null });
        case "setPlaybackRate":
          b?.setPlaybackRate(num(p.rate));
          return reply(true, { result: null });
        case "playbackState": {
          const st=b?.playbackState()??{timeNs:0,playing:false,rate:1};
          return reply(true, { result: st });
        }
        case "layout":
          return reply(true, { result: b ? b.layout() : null });
        case "storageGet":
          return reply(true, { result: storageGet(this.manifest.name, String(p.key ?? "")) });
        case "storageSet":
          return reply(true, { result: storageSet(this.manifest.name, String(p.key ?? ""), String(p.value ?? "")) });
        case "storageDelete":
          return reply(true, { result: storageDelete(this.manifest.name, String(p.key ?? "")) });
        case "storageKeys":
          return reply(true, { result: storageKeys(this.manifest.name) });
        case "log":
          console.info(`[xv-ext:${this.manifest.name}]`, ...((Array.isArray(p.args) ? p.args : [p.args]) as unknown[]));
          return reply(true, { result: null });
        case "dsPublish":
          if(!this.publisher||!isPublished(p))throw Error("Inactive data source");
          return reply(true, { result: this.publisher.publish(p) });
        case "dsFinish":
          if(!this.publisher)throw Error("Inactive data source");
          this.publisher.finish();
          this.publisher=null;
          return reply(true, { result: null });
      }
      return reply(false, { error: { code: "unknown_method", message: t("ext.unknownMethod", { method }) } });
    } catch (e) {
      return reply(false, { error: { code: "error", message: e instanceof Error ? e.message : String(e) } });
    }
  }

  private noteDenied(method: string): void {
    this.denied.set(method, (this.denied.get(method) ?? 0) + 1);
    console.warn(`[xv-ext:${this.manifest.name}] 拒绝了没有声明的调用：${method}`);
  }

  /** 订阅通道：播放头走过新消息时推 message 事件（每个沙箱一份订阅，unsubscribe 全退） */
  private subscribe(ids: number[]): number {
    this.unsubscribe();
    for (const id of ids) this.subscribed.add(id);
    const b = bindings;
    if (!b || this.subscribed.size === 0) return this.subscribed.size;
    let scheduled = false;
    let lastState: { timeNs: number; playing: boolean; rate: number } | null = null;
    this.unsubPlayhead = b.onPlayhead((state) => {
      lastState = state;
      if (scheduled) return;
      scheduled = true;
      // 一帧最多推一轮：播放头高频推进时不逐次查
      requestAnimationFrame(() => {
        scheduled = false;
        if (this.disposed || !lastState) return;
        const src = bindings?.source();
        if (!src || !bindings) return;
        for (const channelId of this.subscribed) {
          const t = bindings.latestLogTime(channelId, lastState.timeNs);
          if (t < 0 || t === this.lastSeen.get(channelId)) continue;
          this.lastSeen.set(channelId, t);
          const ch = src.channels.find((c) => c.id === channelId);
          const value = sharedMessage(bindings,channelId,t);
          this.emit("message", { channelId, tNs: t, topic: ch?.topic ?? "", value });
        }
      });
    });
    return this.subscribed.size;
  }

  private unsubscribe(): number {
    this.unsubPlayhead?.();
    this.unsubPlayhead = null;
    this.subscribed.clear();
    this.lastSeen.clear();
    return 0;
  }

  dispose(): void {
    if (this.disposed) return;
    clearTimeout(this.readyTimeout);
    this.publisher=null;
    this.readyResolve();
    if(this.spec.mount)this.emit("unmount",{instance:this.spec.mount.instance});
    this.disposed = true;
    this.unsubscribe();
    window.removeEventListener("message", this.onMessage);
    for (const p of this.pending.values()) p.reject(new Error(t("ext.sandbox.closed")));
    this.pending.clear();
    liveSandboxes.delete(this);
    this.iframe.remove();
  }
}

function isPublished(p: Record<string, unknown>): p is Record<string, unknown> & ExtPublished {
  return typeof p.topic === "string" && typeof p.encoding === "string" && typeof p.base64 === "string" && typeof p.logTimeNs === "number";
}

// ---- 存储：每个扩展一个前缀，存在浏览器本地（沙箱是不透明源，自己用不了 localStorage） ----

export function extensionLoad(name:string){
  return [...liveSandboxes].filter(sb=>sb.manifest.name===name).map(sb=>sb.load);
}
const storagePrefix = (ext: string) => `xv-ext:${ext}:`;

function storageGet(ext: string, key: string): string | null {
  try {
    return localStorage.getItem(storagePrefix(ext) + key);
  } catch {
    return null;
  }
}
function storageSet(ext: string, key: string, value: string): void {
  try {
    localStorage.setItem(storagePrefix(ext) + key, value);
  } catch {
    /* 满了或被禁用：静默 */
  }
}
function storageDelete(ext: string, key: string): void {
  try {
    localStorage.removeItem(storagePrefix(ext) + key);
  } catch {
    /* ignore */
  }
}
function storageKeys(ext: string): string[] {
  const out: string[] = [];
  try {
    const prefix = storagePrefix(ext);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(prefix)) out.push(k.slice(prefix.length));
    }
  } catch {
    /* ignore */
  }
  return out.sort();
}
