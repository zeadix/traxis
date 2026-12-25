import {deviceToken} from "./deviceAccess";
/**
 * F2：资源解析层。本地目录包（File System Access）不起服务器也能打开——
 * 所有包内资源的读取走 xFetch：默认等价 fetch；设置 resolver 后由它应答
 * （支持 Range 请求头，本地文件天然支持切片）。
 */

export interface XResponse {
  ok: boolean;
  status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
  /** content-length（HEAD 用）；未知为 null */
  length: number | null;
  /** Content-Range 原文（206 时有，解析总长用） */
  contentRange: string;
  /** 缓存层写缓存失败时为 false（空间不足 / 单个条目超过浏览器的上限）；读到数据本身不受影响 */
  stored?: boolean;
}

/**
 * range：标准区间 bytes=a-b 解析成 [a, b]（右端开着是 Infinity）；别的写法（后缀区间 bytes=-N）是 null。
 * rangeHeader：Range 头原文——需要后缀区间的取数层（桌面的单文件包）自己解析。
 */
type Resolver = (url: string, init: { method: string; range: [number, number] | null; rangeHeader?: string; signal?: AbortSignal }) => Promise<XResponse | null>;

let resolver: Resolver | null = null;

export function setResolver(r: Resolver | null): void {
  resolver = r;
  // 同步到 window：vite 的 ?t= 时间戳会让 import() 拿到不同模块实例，
  // 全局一份才能保证 setResolver 之后所有取数点都看到
  try {
    (window as unknown as { __xvResolver?: Resolver | null }).__xvResolver = r;
  } catch {
    /* 非 DOM 环境 */
  }
}

function activeResolver(): Resolver | null {
  try {
    const g = (window as unknown as { __xvResolver?: Resolver | null }).__xvResolver;
    if (g !== undefined) return g;
  } catch {
    /* 非 DOM 环境 */
  }
  return resolver;
}

export function hasResolver(): boolean {
  return activeResolver() !== null;
}

/** 解析出 Range 头（bytes=from-to）。 */
function rangeOf(init?: { headers?: Record<string, string> }): [number, number] | null {
  const h = init?.headers?.Range;
  if (!h) return null;
  const m = /bytes=(\d+)-(\d+)?/.exec(h);
  if (!m) return null;
  return [Number(m[1]), m[2] !== undefined ? Number(m[2]) : Number.POSITIVE_INFINITY];
}

/** 分块读响应体，每读到一块就报进度（播放头闸门靠它区分「链路慢」和「链路断了」）。 */
async function readWithProgress(body: ReadableStream<Uint8Array>, onProgress: (bytes: number) => void): Promise<ArrayBuffer> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    onProgress(value.byteLength);
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out.buffer;
}

/** 与 fetch 同形；有 resolver 且 URL 是本地源（local: 开头）时由 resolver 应答。 */
export async function xFetch(
  url: string,
  init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal; onProgress?: (bytes: number) => void },
): Promise<XResponse> {
  const res = activeResolver();
  // resolver 专属 scheme：local:/mem:（F2/F3）与 s3:（V2 对象存储直连，SigV4 签名在其 resolver 内做）
  if (res !== null && /^(local:|mem:|s3:)/.test(url)) {
    const method = init?.method ?? "GET";
    const r = rangeOf(init);
    const answer = await res(url, { method, range: r, signal: init?.signal, rangeHeader: init?.headers?.Range });
    if (answer) return { ...answer, contentRange: answer.contentRange ?? "" };
    return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), length: null, contentRange: "" };
  }
  const token = deviceToken(url);
  const resp = await fetch(url, { method: init?.method ?? "GET", signal: init?.signal,
    headers: token ? {...init?.headers, Authorization:"Bearer "+token} : init?.headers,
    ...(token ? {redirect:"error" as const, cache:"no-store" as const} : {}) });
  return {
    ok: resp.ok,
    status: resp.status,
    arrayBuffer: init?.onProgress && resp.body ? () => readWithProgress(resp.body!, init.onProgress!) : () => resp.arrayBuffer(),
    length: resp.headers.get("content-length") ? Number(resp.headers.get("content-length")) : null,
    contentRange: resp.headers.get("content-range") ?? "",
  };
}
