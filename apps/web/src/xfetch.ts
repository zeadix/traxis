import { boundedBody, checkLength, FALLBACK_LIMIT, pinVersion, rangeExtent, RangeIntegrityError, type ByteVersion } from "./rangeResponse.ts";
import {deviceToken} from "./deviceAccess.ts";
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
  validator?: string;
  /** Cache hits and mixed cache+network responses report only the bytes fetched over the network. */
  networkBytes?: number;
  stream?: ReadableStream<Uint8Array> | null;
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

export interface ByteRequest {
  method?: string;
  headers?: Record<string,string>;
  signal?: AbortSignal;
  onProgress?: (bytes: number) => void;
  maxBytes?: number;
  version?: ByteVersion;
}

export function httpBytes(resp: Response): XResponse {
  return {
    ok: resp.ok, status: resp.status, stream: resp.body,
    arrayBuffer: () => resp.arrayBuffer(),
    length: resp.headers.get("content-length") ? Number(resp.headers.get("content-length")) : null,
    contentRange: resp.headers.get("content-range") ?? "",
    validator: resp.headers.get("etag") ?? resp.headers.get("last-modified") ?? "",
  };
}

/** Shared by HTTP, local resolvers and persistent cache. Validate before any cache write. */
type Resume = (received:number)=>Promise<ReadableStream<Uint8Array>>;
export function checkedResponse(resp: XResponse, init?: ByteRequest, resume?:Resume): XResponse {
  if (!resp.ok || init?.method === "HEAD") return resp;
  const range = init?.headers?.Range;
  let extent;
  const max = init?.maxBytes ?? (range && resp.status === 200 ? FALLBACK_LIMIT : Infinity);
  try {
    if (resp.status === 206 && range) extent = rangeExtent(range, resp.contentRange);
    else if (resp.status !== 200 || resp.contentRange) throw new RangeIntegrityError("Unexpected range response");
    if (extent) checkLength(extent.bytes, max);
    if (resp.length !== null) checkLength(resp.length, max, extent?.bytes);
  } catch (error) {
    void resp.stream?.cancel().catch(() => {});
    throw error;
  }
  const expected = extent?.bytes;
  const total = extent?.total;
  return {
    ...resp,
    arrayBuffer: async () => {
      const limit = expected ?? max;
      const buf = resp.stream && (Number.isFinite(limit) || init?.onProgress)
        ? await boundedBody(resp.stream, limit, init?.onProgress, expected, resume) : await resp.arrayBuffer();
      checkLength(buf.byteLength, max, expected);
      init?.signal?.throwIfAborted();
      pinVersion(init?.version, total ?? buf.byteLength, resp.validator);
      return buf;
    },
  };
}

/** 与 fetch 同形；有 resolver 且 URL 是本地源（local: 开头）时由 resolver 应答。 */
export const sampleHost="https://traxis.zeadix.com/";
export async function readSavedSample(url:string,init?:ByteRequest) {
  const {sampleResponse}=await import("./start/offline.ts");
  const stored=await sampleResponse(url,init);
  return stored&&checkedResponse(stored,init);
}

export async function xFetch(
  url: string,
  init?: ByteRequest,
): Promise<XResponse> {
  if(url.startsWith(sampleHost)){
    const stored=await readSavedSample(url,init);
    if(stored)return stored;
  }
  const res = activeResolver();
  // resolver 专属 scheme：local:/mem:（F2/F3）与 s3:（V2 对象存储直连，SigV4 签名在其 resolver 内做）
  if (res !== null && /^(local:|mem:|s3:)/.test(url)) {
    const method = init?.method ?? "GET";
    const r = rangeOf(init);
    const answer = await res(url, { method, range: r, signal: init?.signal, rangeHeader: init?.headers?.Range });
    if (answer) return checkedResponse(answer, init);
    return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), length: null, contentRange: "" };
  }
  const token = deviceToken(url);
  // One retry per idempotent range request, including a partial-body resume.
  // Version errors, authentication failures and cancellations are terminal.
  const request = (headers=init?.headers) => fetch(url, { method: init?.method ?? "GET", signal: init?.signal,
    headers: token ? {...headers, Authorization:"Bearer "+token} : headers,
    // Chromium can queue independent byte ranges behind one HTTP cache entry
    // when all camera packs share a URL. CacheStorage already keys by interval.
    ...(token ? {redirect:"error" as const} : {}),
    ...(token || init?.headers?.Range ? {cache:"no-store" as const} : {}) });
  const range = init?.headers?.Range && (!init.method || init.method === "GET");
  if (!range) return checkedResponse(httpBytes(await request()), init);
  let resp: Response;
  try {
    resp = await request();
    // Only splice byte representations with a strong entity tag. Never
    // resume a compressed stream, an authentication failure or a full 200.
    const tag=resp.headers.get("etag");
    if (resp.status===206 && tag && /^"[^"]*"$/.test(tag) && !resp.headers.has("content-encoding")) {
      const original=httpBytes(resp);
      return checkedResponse(original,init,async received=>{
        init?.signal?.throwIfAborted();
        const {from,to,total}=rangeExtent(init!.headers!.Range,original.contentRange);
        const Range="bytes="+(from+received)+"-"+to;
        const tail=await request({...init?.headers,Range,"If-Range":tag});
        try {
          init?.signal?.throwIfAborted();
          if (tail.status!==206 || !tail.body || tail.headers.get("etag")!==tag ||
              tail.headers.has("content-encoding")) throw new RangeIntegrityError("Recording changed during resume");
          const rest=rangeExtent(Range,tail.headers.get("content-range")??"");
          if (rest.total!==total) throw new RangeIntegrityError("Recording length changed during resume");
          const length=tail.headers.get("content-length");
          if(length!==null) checkLength(Number(length),rest.bytes,rest.bytes);
          return tail.body;
        } catch(error) {
          void tail.body?.cancel().catch(()=>{});
          throw error;
        }
      });
    }
    if (![408, 502, 503, 504].includes(resp.status) || resp.headers.has("retry-after"))
      return checkedResponse(httpBytes(resp), init);
    void resp.body?.cancel().catch(() => {});
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  const signal = init?.signal;
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", cancel); resolve(); }, 100);
    signal?.addEventListener("abort", cancel, {once:true});
  });
  signal?.throwIfAborted();
  return checkedResponse(httpBytes(await request()), init);
}
