/**
 * E4 缓存分层：浏览器持久缓存（Cache API）。
 *
 * - 所有种类的资源读取走 cachedBytes：先查精确键（URL + Range）的缓存，命中直接返回（零网络）。
 * - 区间覆盖查询：精确键没命中时，看缓存里已有哪些区间与请求相交——盖住的部分直接切出来，
 *   只有缺的缝隙走网络。离线整包按块存的、从前稠密模式整包存下的、上次打开时按别的分批
 *   取过的页，二次打开（换了位置 / 布局也一样）都不必重新下载。
 * - 键规则：无 Range → 原始 URL；有 Range → `${url}?xv-range=<起>-<止>`
 *   （后缀区间 bytes=-n 的起点记成 -Infinity）。带 Range 的请求回了 200（服务器不支持
 *   Range）时拿到的是整个资源，按原始 URL 存——不然每个不同的区间都会留一份整包。
 * - local:（本地目录）不经缓存——file.slice 本身零网络。
 * - "离线整包"：prepareOffline() 把给定字节区间拉进缓存；大资源分块存（浏览器对单个
 *   缓存条目有大小上限）。
 */
import { FALLBACK_LIMIT, pinVersion, RangeIntegrityError, type ByteVersion } from "./rangeResponse.ts";
import { xFetch, checkedResponse, readSavedSample, sampleHost, type ByteRequest, type XResponse } from "./xfetch.ts";
import { httpError } from "./netError.ts";

const CACHE_NAME = "xvp-packs-v1";
const RANGE_TAG = "?xv-range=";
/** 离线整包的分块大小：单个缓存条目太大写不进去（实测一台机器上 128MB 能写、256MB 就报内部错误） */
export const OFFLINE_CHUNK = 32 * 1024 * 1024;
/** 离线整包：不超过这个大小的资源整个存——稠密模式（整包读取）也能直接命中 */
const OFFLINE_WHOLE_LIMIT = 64 * 1024 * 1024;
function keyUrl(url: string, range: [number, number] | null): string {
  const abs = url.startsWith("http") ? url : `${location.origin}${url.startsWith("/") ? "" : "/"}${url}`;
  // 注意：Cache API 会剥掉 URL 的 #fragment——Range 键必须用查询串（查询串保留）
  return range ? `${abs}${RANGE_TAG}${range[0]}-${range[1]}` : abs;
}

async function cache(): Promise<Cache | null> {
  try {
    if (typeof caches === "undefined") return null;
    return await caches.open(CACHE_NAME);
  } catch {
    return null; // 隐私模式/无 Cache API：退化为纯网络
  }
}

function rangeOf(init?: { headers?: Record<string, string> }): [number, number] | null {
  const h = init?.headers?.Range;
  if (!h) return null;
  // bytes=a-b / bytes=a- / bytes=-n（后缀区间：起点事先未知，记成 -∞）。
  // 后缀区间曾经匹配不上而被当成「无 Range」——单文件包的尾部探测把 64KiB 的尾巴存进了整包的键里
  const m = /bytes=(\d*)-(\d*)/.exec(h);
  if (!m || (m[1] === "" && m[2] === "")) return null;
  return [m[1] === "" ? Number.NEGATIVE_INFINITY : Number(m[1]), m[2] === "" ? Number.POSITIVE_INFINITY : Number(m[2])];
}

/** 一个缓存条目覆盖的字节区间 */
interface Span {
  key: string;
  from: number;
  to: number;
  /** 整个资源（原始 URL 键）：止点事先未知，读到后按实际长度算 */
  whole: boolean;
}

/** 各资源的区间索引：首次需要时扫一遍缓存建立，之后写入时追加 */
const spanIndex = new Map<string, Span[]>();
const scans = new Map<string, Promise<Span[]>>();

function spanOfKey(base: string, key: string): Span | null {
  if (key === base) return { key, from: 0, to: Number.POSITIVE_INFINITY, whole: true };
  if (!key.startsWith(base + RANGE_TAG)) return null;
  const rest = key.slice(base.length + RANGE_TAG.length);
  // 后缀区间的起点在键里记不成数，不参与覆盖查询（它有自己的精确键）
  if (rest.startsWith("-Infinity-")) return null;
  const dash = rest.indexOf("-");
  const from = Number(rest.slice(0, dash));
  return Number.isFinite(from) ? { key, from, to: Number(rest.slice(dash + 1)), whole: false } : null;
}

async function spansOf(store: Cache, url: string): Promise<Span[]> {
  const base = keyUrl(url, null);
  const pending = scans.get(base);
  if (pending) return pending;
  const previous = spanIndex.get(base);
  if (previous) return previous;
  // Nine camera ranges can hit the same URL at once. Scan just that URL
  // once, keeping any writes received while the Cache API is enumerating.
  const idx: Span[] = [];
  spanIndex.set(base, idx);
  const scan = store.keys(base, {ignoreSearch:true}).then(keys => {
    const added = new Set(idx.map(s => s.key));
    for (const req of keys) {
      const s = spanOfKey(base, req.url);
      if (s && !added.has(s.key)) idx.push(s);
    }
    return idx;
  }).catch(error => {
    spanIndex.delete(base);
    throw error;
  }).finally(() => scans.delete(base));
  scans.set(base, scan);
  return scan;
}

// The main thread and frame worker read different portions of shared packs.
// Share only successful writes. Each reader verifies contents and revision
// through CacheStorage before using a peer's hint.
type StoredHook = (url: string, key: string) => void;
const storedHooks = new Set<StoredHook>();
export function onStoredRange(hook: StoredHook): () => void {
  storedHooks.add(hook);
  return () => { storedHooks.delete(hook); };
}

function noteStored(url: string, key: string) {
  recordCachedRange(url, key);
  for (const hook of storedHooks) hook(url, key);
}

export function recordCachedRange(url: string, key: string): void {
  const base = keyUrl(url, null);
  const idx = spanIndex.get(base);
  if (!idx) return;
  const s = spanOfKey(base, key);
  if (s && !idx.some((x) => x.key === s.key)) idx.push(s);
}

function cachedResponse(hit: Response, init?: ByteRequest) {
  return checkedResponse({
    ok: true,
    status: hit.headers.get("x-xv-status") === "206" ? 206 : 200,
    arrayBuffer: () => hit.arrayBuffer(),
    stream: hit.body,
    length: Number(hit.headers.get("x-xv-total")) || null,
    contentRange: hit.headers.get("x-xv-content-range") ?? "",
    validator: hit.headers.get("x-xv-validator") ?? "",
    networkBytes: 0,
  }, init);
}

/** Verify the actual stored interval before combining slices, including cached partial responses. */
async function readSpan(store: Cache, s: Span, version: ByteVersion) {
  const hit = await store.match(s.key);
  if (!hit) return null;
  const headers = s.whole ? undefined : { Range: `bytes=${s.from}-${s.to}` };
  if (s.whole === (hit.headers.get("x-xv-status") === "206")) return null;
  const response = cachedResponse(hit, {headers, version, maxBytes:s.whole ? FALLBACK_LIMIT : undefined});
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * 用缓存里已有的区间拼出 [from, to]：从头起贪心地盖，盖不住的缝走网络取回来（顺带写缓存）。
 * 开头就盖不住、或者缓存里没有相交的区间时返回 null——调用方按普通请求走（一次请求拿全）。
 */
async function assemble(store: Cache, url: string, from: number, to: number, init?: ByteRequest): Promise<XResponse | null> {
  const idx = await spansOf(store, url);
  const related = idx.filter((s) => s.from <= to && s.to >= from).sort((a, b) => a.from - b.from || b.to - a.to);
  if (related.length === 0 || related[0].from > from) return null;
  const out = new Uint8Array(to - from + 1);
  // 第一遍：从头起贪心地盖，盖不住的缝记下来（一直空到下一个区间的起点）
  const gaps: [number, number][] = [];
  let cursor = from;
  const version: ByteVersion = { ...init?.version };
  let networkBytes = 0;
  while (cursor <= to) {
    // 能接到 cursor 的区间里挑伸得最远的
    let best: Span | null = null;
    for (const s of related) {
      if (s.from <= cursor && s.to >= cursor && (!best || s.to > best.to)) best = s;
    }
    if (!best) {
      const next = related.reduce((m, s) => (s.from > cursor ? Math.min(m, s.from) : m), to + 1);
      gaps.push([cursor, Math.min(next - 1, to)]);
      cursor = next;
      continue;
    }
    const read = await readSpan(store, best, version);
    const a = cursor - best.from;
    const end = Math.min(to, best.to) - best.from + 1;
    if (!read || end > read.length) {
      // While readSpan awaited CacheStorage another reader may already have
      // removed the stale entry. Never splice the last healthy span at -1.
      const pos = idx.indexOf(best);
      if (pos >= 0) idx.splice(pos, 1);
      related.splice(related.indexOf(best), 1);
      continue;
    }
    out.set(read.subarray(a, end), cursor - from);
    cursor += end - a;
  }
  // 开头就盖不住：不如按普通请求走（一次请求拿全）
  if (gaps.length > 0 && gaps[0][0] === from) return null;
  // 第二遍：只把缝取回来
  let stored = true;
  for (const [g0, g1] of gaps) {
    const resp = await xFetch(url, { headers: { Range: `bytes=${g0}-${g1}` }, signal: init?.signal, onProgress: init?.onProgress, version });
    if (resp.status !== 206) {
      void resp.stream?.cancel().catch(() => {});
      return null;
    }
    const piece = new Uint8Array(await resp.arrayBuffer());
    if (piece.length !== g1 - g0 + 1) return null;
    out.set(piece, g0 - from);
    networkBytes += piece.byteLength;
    const gapKey = `${keyUrl(url, null)}${RANGE_TAG}${g0}-${g1}`;
    try {
      const headers = new Headers();
      headers.set("x-xv-status", "206");
      if (resp.validator) headers.set("x-xv-validator", resp.validator);
      if (resp.length) headers.set("x-xv-total", String(resp.length));
      headers.set("x-xv-content-range", resp.contentRange);
      await store.put(gapKey, new Response(piece, { headers }));
      noteStored(url, gapKey);
    } catch {
      stored = false; // 写不进缓存不影响这次读取，但要如实报给离线整包
    }
  }
  if (!version.total) return null;
  init?.signal?.throwIfAborted();
  pinVersion(init?.version, version.total, version.validator);
  return {
    ok: true,
    status: 206,
    arrayBuffer: async () => out.buffer,
    length: out.length,
    contentRange: `bytes ${from}-${to}/${version.total}`,
    validator: version.validator, networkBytes,
    stored,
  };
}

/** 带持久缓存的资源读取。返回 null 表示缓存层被禁用（调用方走 xFetch）。 */
export async function cachedBytes(
  url: string,
  init?: ByteRequest,
  disable = false,
): Promise<XResponse | null> {
  // local:/mem:/s3: 为 resolver 专属 scheme（缓存层直接放行给 xFetch；s3 的签名在其 resolver 内做）
  if (disable || url.includes("/cloud/media/") || url.includes("/v1/files/") || url.startsWith("local:") || url.startsWith("mem:") || url.startsWith("s3:") || (init?.method && init.method !== "GET")) {
    return null;
  }
  if(url.startsWith(sampleHost)){
    const stored=await readSavedSample(url,init);
    if(stored)return stored;
  }
  const range = rangeOf(init);
  const key = keyUrl(url, range);
  const store = await cache();
  if (!store) return null;
  try {
    const hit = await store.match(key);
    // 整包的键下必须是整包：早期版本把后缀区间的响应（文件尾部）存成了这个键，不能当整包用
    if (hit && !(range === null && hit.headers.get("x-xv-status") === "206")) {
      const version = init?.version;
      if (version?.validator === undefined || version.validator === (hit.headers.get("x-xv-validator") ?? "")) {
        return cachedResponse(hit, init);
      }
    }
    // 精确键没有：缓存里的其它区间也许盖得住（离线整包的块 / 从前整包存的 / 别的分批取过的页）。
    // 只对两头都明确的区间做（开区间 / 后缀区间的长度事先未知）
    if (range && range[0] >= 0 && Number.isFinite(range[1]) && range[1] - range[0] < FALLBACK_LIMIT) {
      const patched = await assemble(store, url, range[0], range[1], init);
      if (patched) return patched;
    }
  } catch (error) {
    if (error instanceof RangeIntegrityError || init?.signal?.aborted) throw error;
    /* 缓存读失败走网络 */
  }
  const resp = await xFetch(url, init);
  if (!resp.ok) return resp;
  const body = await resp.arrayBuffer();
  // 整份响应的总长以实际拿到的字节数为准：响应可以带 Content-Encoding（索引预压缩，N7），
  // 那时 Content-Length 是压缩后的大小
  const total = resp.status === 200 ? body.byteLength : resp.length;
  const headers = new Headers();
  headers.set("x-xv-status", String(resp.status));
  if (resp.validator) headers.set("x-xv-validator", resp.validator);
  if (total) headers.set("x-xv-total", String(total));
  if (resp.contentRange) headers.set("x-xv-content-range", resp.contentRange);
  // 带 Range 的请求回了 200：服务器不支持 Range，拿到的是整个资源——按整包的键存。
  //（按区间键存的话，每个不同的区间都会在缓存里留一份整包）
  const storeKey = resp.status === 200 ? keyUrl(url, null) : key;
  let stored = true;
  try {
    await store.put(storeKey, new Response(body.slice(0), { headers }));
  } catch {
    stored = false; // 写不进缓存（空间不足 / 单个条目超过浏览器的上限）：这次照常返回，调用方看 stored
  }
  if (stored) noteStored(url, storeKey);
  return {
    ok: resp.ok,
    status: resp.status,
    arrayBuffer: async () => body,
    length: total,
    contentRange: resp.contentRange,
    validator: resp.validator,
    stored,
  };
}

/** 整个资源已在缓存里时它的长度（不必问服务器——离线时也问不到）；没有返回 null。 */
export async function cachedLength(url: string): Promise<number | null> {
  if (url.startsWith("local:") || url.startsWith("mem:")) return null;
  const store = await cache();
  if (!store) return null;
  try {
    const hit = await store.match(keyUrl(url, null));
    const total = hit ? Number(hit.headers.get("x-xv-total") ?? 0) : 0;
    return total > 0 ? total : null;
  } catch {
    return null;
  }
}

/** 离线整包要存的字节区间：不给 range 就是整个资源 */
export interface OfflineSpan {
  url: string;
  range?: [number, number];
}

async function mustStore(resp: XResponse | null, url: string): Promise<void> {
  if (!resp) throw new Error(`浏览器不支持持久缓存：${url}`);
  if (!resp.ok) throw httpError(resp.status, url);
  if (resp.stored === false) throw new Error(`缓存写入失败（多半是存储空间不足）：${url}`);
}

/**
 * E4 离线整包：把给定字节区间拉进缓存（重复调用幂等——缓存已经盖住就跳过）。
 * 超过 OFFLINE_WHOLE_LIMIT 的资源分块存：单个缓存条目太大写不进去。小资源整个存，
 * 稠密模式（整包读取）也能直接命中。
 */
export async function prepareOffline(spans: OfflineSpan[], onProgress?: (done: number, total: number) => void): Promise<void> {
  let done = 0;
  for (const { url, range } of spans) {
    const from = range?.[0] ?? 0;
    let to = range?.[1] ?? Number.POSITIVE_INFINITY;
    if (!Number.isFinite(to)) {
      const head = await xFetch(url, { method: "HEAD" });
      const total = head.ok ? (head.length ?? 0) : 0;
      if (total <= OFFLINE_WHOLE_LIMIT) {
        // 不大（或服务器不答 HEAD、长度未知）：整个资源按整包存
        await mustStore(await cachedBytes(url, {maxBytes:OFFLINE_WHOLE_LIMIT}), url);
        done += 1;
        onProgress?.(done, spans.length);
        continue;
      }
      to = total - 1;
    }
    for (let a = from; ; a += OFFLINE_CHUNK) {
      const b = Math.min(a + OFFLINE_CHUNK - 1, to);
      await mustStore(await cachedBytes(url, { headers: { Range: `bytes=${a}-${b}` } }), url);
      if (b >= to) break;
    }
    done += 1;
    onProgress?.(done, spans.length);
  }
}
