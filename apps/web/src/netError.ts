import {deviceToken} from "./deviceAccess.ts";
/**
 * 取数失败的分类（W2）。原因与建议的文字在 netErrorText.ts（那里才碰 i18n）——这个模块是纯函数，
 * netError.test.mts 在 node 里直接测。
 *
 * 分类只看错误文字。取数链路上的错误要穿过 worker 边界（帧 worker 里取页，错误经 postMessage
 * 传回时只剩 message），所以取数层抛的错统一成这里认得的写法：
 *   `HTTP <状态码>：<url>`     xfetch 的调用方（loader / rangeLoader / cacheLayer / sparsePack），
 *                              用 `httpError(status, url)` 造
 *   `pack 读取失败：<路径>`     整包装载没拿到字节
 *   `…invalid magic bytes`     index.bin 的魔数不对（地址指到了别的东西上）
 *   浏览器的网络错误（Failed to fetch / NetworkError / Load failed）——断网、跨域被拒、
 *                              混合内容被拦在 fetch 这一层长得一模一样，靠页面与包地址的关系再细分
 */

export type NetErrorKind =
  | "offline"
  | "mixed-content"
  | "unreachable"
  | "not-found"
  | "forbidden"
  | "server"
  | "range"
  | "not-package"
  | "pack"
  | "unknown";

export interface NetErrorInfo {
  kind: NetErrorKind;
  /** HTTP 状态码（取数层报了才有） */
  status?: number;
  /** 出错的地址（HTTP 错误文字里带的才有） */
  url?: string;
}

const HTTP_RE = /\bHTTP[ \/](\d{3})\b(?:\s*[:：]\s*(\S+))?/;

/** 取数层的统一写法 `HTTP <状态码>：<url>`：文字能被 classifyNetError 认回来（穿过 worker 也认得）。 */
export function httpError(status: number, url: string): Error {
  // i18n-ignore：取数层错误的统一写法（见文件头），classifyNetError 按它解析；界面文字在 netErrorText.ts
  const e = new Error(`HTTP ${status}：${url}`);
  e.name = "HttpError";
  return e;
}

/** 从错误文字里抠出 HTTP 状态码与地址。 */
export function httpStatusOf(msg: string): { status: number; url?: string } | null {
  const m = HTTP_RE.exec(msg);
  return m ? { status: Number(m[1]), url: m[2] } : null;
}

/** 错误的文字（去掉 `Error:` 前缀——穿过一层层转发会叠上好几个）；字符串原样。 */
export function errorText(err: unknown): string {
  const raw = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
  return raw.replace(/^(?:Error:\s*)+/, "").trim();
}

/** 这个错误是不是「请求被取消」（让路、换目标）：取消是取数链路的常态，不是失败。 */
export function isCancelledError(err: unknown): boolean {
  const name = typeof err === "object" && err !== null ? String((err as { name?: unknown }).name ?? "") : "";
  return name === "AbortError" || /\babort(ed)?\b/i.test(errorText(err));
}

export function classifyNetError(err: unknown): NetErrorInfo {
  const msg = errorText(err);
  const http = httpStatusOf(msg);
  if (http) {
    const { status, url } = http;
    if (status === 404 || status === 410) return { kind: "not-found", status, url };
    if (status === 401 || status === 403) return { kind: "forbidden", status, url };
    if (status === 416) return { kind: "range", status, url };
    return { kind: "server", status, url };
  }
  if (/invalid magic|魔数|不是 XVP 索引|not an xvp/i.test(msg)) return { kind: "not-package" };
  if (/pack 读取失败/.test(msg)) return { kind: "pack" };
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { kind: "offline" };
  if (/failed to fetch|networkerror|load failed|network request failed|ERR_NETWORK|ERR_CONNECTION|ERR_INTERNET|ERR_ADDRESS/i.test(msg)) {
    return { kind: "unreachable" };
  }
  return { kind: "unknown" };
}

/** 是不是取数链路的失败（而不是解码、录制这类界面 / 解码错误）。 */
export function isNetError(err: unknown): boolean {
  return classifyNetError(err).kind !== "unknown";
}

/** 页面是 HTTPS、包地址是 HTTP：浏览器直接拦掉（混合内容）。 */
export function isMixedContent(url?: string): boolean {
  return !!url && typeof location !== "undefined" && location.protocol === "https:" && /^http:/i.test(url);
}

/**
 * 取数失败的集中呈现（W2）：视频面板放弃自动重试时登记（holdNetFault），状态栏显示原因和「重试」；
 * 「重试」广播给登记过的面板，各面板自己重发当前帧。每一路取回数据或卸载时销掉自己那一笔
 * （releaseNetFault），全部恢复后状态栏的提示才消失。不依赖 React，主线程与测试都能用。
 */
export interface NetFault {
  message: string;
  at: number;
}
let netFault: NetFault | null = null;
let netFaultHolds = 0;
const faultListeners = new Set<() => void>();
const retryListeners = new Set<() => void>();

export function currentNetFault(): NetFault | null {
  return netFault;
}
/** 某一路取数失败、不再自动重试：登记一笔（多路同时失败时记最后一路的原因）。 */
export function holdNetFault(message: string): void {
  netFault = { message, at: performance.now() };
  netFaultHolds += 1;
  for (const fn of faultListeners) fn();
}
/** 登记过的那一路恢复了（取回数据 / 面板卸载 / 用户点了重试）。 */
export function releaseNetFault(): void {
  if (netFaultHolds === 0) return;
  netFaultHolds -= 1;
  if (netFaultHolds === 0) netFault = null;
  for (const fn of faultListeners) fn();
}
export function subscribeNetFault(fn: () => void): () => void {
  faultListeners.add(fn);
  return () => {
    faultListeners.delete(fn);
  };
}
/** 状态栏的「重试」：通知所有登记过的面板重发。 */
export function requestRetryAll(): void {
  for (const fn of retryListeners) fn();
}
export function onRetryAll(fn: () => void): () => void {
  retryListeners.add(fn);
  return () => {
    retryListeners.delete(fn);
  };
}

/**
 * 服务器认不认字节区间：对目标要 1 个字节，回 206 才算认。不认的服务器只能整包下载，按块取数
 * （稀疏装载）退回整包装载，打开和跳转都慢。读不到（网络错误）返回 null。
 * 不走缓存层：这是个探针，别往缓存里写东西；服务器回 200 时立刻把整个响应体丢掉。
 */
export async function probeRangeSupport(url: string): Promise<boolean | null> {
  try {
    if (url.startsWith("https://traxis.zeadix.com/")) {
      const {sampleResponse}=await import("./start/offline.ts");
      const local=await sampleResponse(url,{headers:{Range:"bytes=0-0"}});
      if(local)return local.status===206;
    }
    const token = deviceToken(url);
    const resp = await fetch(url, { headers: { Range: "bytes=0-0", ...(token ? {Authorization:"Bearer "+token} : {}) },
      ...(token ? {redirect:"error" as const} : {}), cache: "no-store" });
    void resp.body?.cancel().catch(() => {});
    return resp.status === 206;
  } catch {
    return null;
  }
}
