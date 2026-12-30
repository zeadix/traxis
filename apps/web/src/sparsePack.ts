import {deviceToken} from "./deviceAccess";
/**
 * 稀疏 pack：视频轨的 GOP 级 Range 拉取 + 滑动窗口内存；普通消息轨的按块取回。
 *
 * 远程包（http / https）默认按块取数，?sparse=0 关闭（整包装载，对照 / 排查用）；
 * 本地目录 / 桌面 / 内存源读文件不走网络，整包更快（见 App 的 sparseFor）。
 * 目录包一个 pack 一个文件；单文件 .xvp 的 pack 是 bundle 里的一个条目（寻址见 locatePack）。
 * 视频：video_frame 前，问 wasm 这一帧所属 GOP 在 pack 里的字节区间，按当前 pack 的页大小换算成页号，
 * 向服务器发 HTTP Range 请求只拉缺失页（相邻页合并成一次请求）。
 * 普通消息（按块懒加载）：wasm 查询读到没装载的块时登记缺页，这里按页取回后重跑查询。
 *
 * 服务器不支持 Range（返回 200 而不是 206）或 HEAD 拿不到长度时退回整包加载，并记住该地址。
 *
 * 内存有界：页数据记在 wasm 侧，总量超过预算时按最近访问时间回收——各轨播放头前后若干个 GOP
 * 之内的页受保护，其余的页越久没读写越先回收（回收逻辑与窗口定义见 xv-wasm 的 gc_sparse_pages）。
 * 预算默认 256 MiB，按设备分档，可用 ?videoBudgetMB=<MiB> 覆盖（量测用）。
 */
import type { XvpPackage } from "./wasm";
import { FALLBACK_LIMIT, type ByteVersion } from "./rangeResponse";
import { RangeLoader, type RangeStats, type RangeTarget } from "./rangeLoader";
import { xFetch } from "./xfetch";
import { cachedBytes, cachedLength } from "./cacheLayer";
import { httpError } from "./netError";

import type { VideoPagePool } from "./videoPagePool";
const videoPools = new WeakMap<XvpPackage,VideoPagePool>();
export function registerVideoPool(pkg:XvpPackage, pool:VideoPagePool | undefined, budget=sparseBudgetBytes()) {
  if (pool) {
    pool.setBudget(budget);
    videoPools.set(baseOf(pkg),pool);
  }
}

const PAGE = 256 * 1024;
// On a small pack the first page per camera otherwise reads a disproportionate
// part of the recording. Preserve larger reads for sustained high-rate tracks.
const pageFor = (bytes:number) => bytes <= 2*1024*1024 ? 64*1024 : PAGE;
function sparseInfo(pkg:XvpPackage,path:string):{totalLen:number;pageSize:number} {
  return JSON.parse(pkg.sparse_pack_info(path));
}

/**
 * 最近一次取数失败的原因（W2）。取页失败会被吞成 null——取消是这条链路的常态，不能当错误抛——
 * 但帧取不到时面板得知道真正的原因（HTTP 状态、断网），而不是 wasm 那句「页未装载」。
 * 只记非取消的失败；取一次就清（takeFetchFault）：一次读失败只该由同一轮里的那次取数失败来解释，
 * 留着的话之后一次纯属被取消的读失败会冒用它。超过 FAULT_TTL_MS 没人取的也作废。
 */
let lastFault: { message: string; at: number } | null = null;
const FAULT_TTL_MS = 15_000;
export function noteFetchFault(err: unknown): void {
  const name = typeof err === "object" && err !== null ? String((err as { name?: unknown }).name ?? "") : "";
  if (name === "AbortError") return;
  lastFault = { message: String((err as { message?: unknown } | null)?.message ?? err ?? "").slice(0, 200), at: performance.now() };
}
/** 取走最近一次取数失败的原因文字（取过就清）；没有、或已经过期返回 null。 */
export function takeFetchFault(): string | null {
  const f = lastFault;
  lastFault = null;
  return f && performance.now() - f.at < FAULT_TTL_MS ? f.message : null;
}

/** 缺页区间 [pack 路径, 偏移, 长度]（wasm take_faults_json / prefetch_channel_blocks_json 的元素）。 */
export type Fault = [string, number, number];

/** 单文件 .xvp 的中央目录条目（偏移 / 长度是文件内的绝对值） */
export interface BundleEntry {
  name: string;
  offset: number;
  len: number;
  /** Shared by all entries, also structured-cloned with the worker's bundle table. */
  resource?: BundleResource;
}

export interface BundleResource {
  version: ByteVersion;
  whole?: Uint8Array;
}

export async function readBundleEntry(url: string, entry: BundleEntry, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted();
  if (!entry.len) return new Uint8Array();
  const { offset, len, resource } = entry;
  const end = offset + len;
  if (resource?.whole) return resource.whole.slice(offset, end);
  const init = { headers: { Range: `bytes=${offset}-${end - 1}` }, version:resource?.version, signal };
  const cached = await cachedBytes(url, init);
  signal?.throwIfAborted();
  const resp = cached ?? await xFetch(url, init);
  if (!resp.ok) throw httpError(resp.status, url);
  const body = new Uint8Array(await resp.arrayBuffer());
  if (resp.status === 206) return body;
  if (body.length < end) throw new Error("Bundle entry exceeds file size");
  if (resource) resource.whole = body;
  return body.slice(offset, end);
}

let enabled = false;

// vite HMR 会把模块按 ?t= 分叉成多实例——开关放 window 一份保证全图一致（与 xFetch 的 resolver 同法）
try {
  Object.defineProperty(window, "__xvSparseEnabled", { get: () => enabled, set: (v: boolean) => { enabled = v; }, configurable: true });
} catch {
  /* 非 DOM 环境 */
}
/** 声明过的全部稀疏 pack（E6 时间轴画缓冲覆盖用；跨包不重复） */
const sparsePaths: string[] = [];
/** E2 Range 加载器（按包 + 地址一个；合并与取消都在它那里） */
let loader: RangeLoader | null = null;
let loaderBase = "";
let loaderPkg: XvpPackage | null = null;
/** 视频轨的 pack（GOP 级装载的）。其余稀疏页都来自按块取回——诊断里两边分开记账 */
const videoPaths = new Set<string>();

/** 记下一个 pack 属于视频轨（诊断分账用）。 */
export function noteVideoPack(path: string): void {
  videoPaths.add(path);
}

/** 这个 pack 是否视频轨的（GOP 级装载）。 */
export function isVideoPack(path: string): boolean {
  return videoPaths.has(path);
}

/**
 * 门面对象（datasource.ts：原型链指向 wasm 包实例）上记着它包装的包实例。
 * 按包实例记的状态（声明不了 / 在途去重 / Range 加载器）都要认真正的包：
 * WeakMap 不沿原型链查，门面会被当成另一个包——各包的 pack 同名，寻址就落到了别的地址上。
 * 键用字符串：Symbol 的身份不跨模块实例（开发时 HMR 会把模块按 ?t= 分叉），查不着。
 */
const REAL_PKG = "__xvRealPkg";
export function markFacade(facade: object, pkg: XvpPackage): void {
  Object.defineProperty(facade, REAL_PKG, { value: pkg });
}
const baseOf = (pkg: XvpPackage): XvpPackage =>
  (pkg as unknown as Record<string, XvpPackage | undefined>)[REAL_PKG] ?? pkg;

type BundleTable = Map<string, BundleEntry & { url: string }>;
const packVersions = new WeakMap<XvpPackage, Map<string, ByteVersion>>();
function packVersion(pkg: XvpPackage, path: string): ByteVersion {
  let map = packVersions.get(baseOf(pkg));
  if (!map) packVersions.set(baseOf(pkg), map = new Map());
  let v = map.get(path);
  if (!v) map.set(path, v = {});
  return v;
}

/**
 * 单文件 .xvp 的条目表（条目名 → 在文件里的绝对区间；pack、索引、清单、sidecar 都在），
 * 挂在包实例上（不可枚举属性）。
 * 各包的 pack 同名（tracks/track-000-…），全局一份的话先开 A 再开 B 就串了；放在模块状态里的话，
 * 开发时 HMR 会把模块按 ?t= 分叉成多份，静态 import 与动态 import 拿到的表就不是同一张。
 */
const ENTRIES = "__xvBundleEntries";
const tableOf = (pkg: XvpPackage): BundleTable | undefined =>
  (baseOf(pkg) as unknown as Record<string, BundleTable | undefined>)[ENTRIES];

/** 打开过的单文件包（地址 → 包实例）：读 sidecar 时按地址找回它的条目表 */
const bundles = new Map<string, WeakRef<XvpPackage>>();

/** 登记单文件包的条目（打开 .xvp 时调用；主线程与 worker 各登记各自那份包实例）。 */
export function registerBundleEntries(pkg: XvpPackage, url: string, entries: BundleEntry[], primary = true): void {
  const table: BundleTable = new Map(entries.map((e) => [e.name, { ...e, url }]));
  Object.defineProperty(baseOf(pkg), ENTRIES, { value: table, configurable: true, writable: true });
  if (!primary) return; // Previews share the URL but must not replace the parent sidecar table.
  for (const [u, ref] of bundles) if (!ref.deref()) bundles.delete(u);
  bundles.set(url, new WeakRef(baseOf(pkg)));
}

/**
 * 读包里的 sidecar（annotations.json / layout.json / robot.urdf 这类随包文件）。
 * 目录包 = 包目录下的同名文件；单文件包 = bundle 里的同名条目（按条目区间读，走持久缓存）。
 * 没有返回 null。
 */
export async function readSidecar(pkgUrl: string, name: string): Promise<Uint8Array | null> {
  // A worker-decoded log has no sidecar directory. Converted MCAP windows do.
  if (pkgUrl === "mem:blank" || pkgUrl === "mem:live" || pkgUrl.startsWith("mem:local/protocol/") ||
    deviceToken(pkgUrl+"/index.bin")) return null;
  // 扩展数据源的地址带 <id>: 形式的 scheme（csv:…/ulog:…）：那不是包目录，别拿它拼随包文件去
  // fetch——未注册 scheme 的请求必败，CSP 下还会记一条 connect-src 违规。与 annotations 的
  // probeable 同一条规矩（随包布局、robot.urdf、annotations 三处共用这里）。
  if (/^[a-z][a-z0-9+.-]*:/i.test(pkgUrl) && !/^(https?|local|mem|blob):/i.test(pkgUrl)) return null;
  const pkg = bundles.get(pkgUrl)?.deref();
  const target = pkg ? tableOf(pkg)?.get(name) : undefined;
  if (!pkg || !target) {
    // 目录包：包目录下的同名文件（单文件包没带这个条目：就是没有）
    if (pkg) return null;
    try {
      const resp = await xFetch(packUrl(pkgUrl, name));
      return resp.ok ? new Uint8Array(await resp.arrayBuffer()) : null;
    } catch {
      return null;
    }
  }
  try {
    return await readBundleEntry(target.url, target);
  } catch {
    return null;
  }
}

function packUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, "")}/${path.replace(/^\//, "")}`;
}

/** 一个 pack 在哪个资源的哪一段：目录包是自己的文件；单文件包是 bundle 里的一个条目。 */
export function locatePack(pkg: XvpPackage, baseUrl: string, path: string): RangeTarget {
  const be = tableOf(pkg)?.get(path);
  return be ? { url: be.url, offset: be.offset, len: be.len, ...be.resource } :
    { url: packUrl(baseUrl, path), offset: 0, len: null, version: packVersion(pkg,path) };
}

/**
 * 整包读取一个 pack（稠密装载用）：目录包整个文件读；单文件包按条目区间读
 * （服务器不理 Range 而回了整个文件时，切出条目）。读不到返回 null，并记下原因（noteFetchFault）。
 */
export async function readPackBytes(pkg: XvpPackage, baseUrl: string, path: string, maxBytes?: number): Promise<Uint8Array | null> {
  const be = tableOf(pkg)?.get(path);
  if (!be) {
    const url = packUrl(baseUrl, path);
    const init = {version: packVersion(pkg,path), maxBytes};
    const resp = (await cachedBytes(url, init)) ?? (await xFetch(url, init));
    if (!resp.ok) noteFetchFault(httpError(resp.status, url));
    return resp.ok ? new Uint8Array(await resp.arrayBuffer()) : null;
  }
  try {
    return await readBundleEntry(be.url, be);
  } catch (error) {
    noteFetchFault(error);
    return null;
  }
}

/** HEAD 拿不到长度的 pack：按包实例记，不再重试（回退整包） */
let undeclarable = new WeakMap<XvpPackage, Set<string>>();
/** 声明在途（同一 pack 并发只发一次 HEAD） */
const declaring = new WeakMap<XvpPackage, Map<string, Promise<boolean>>>();
/** 整包装载在途 */
const wholeLoading = new WeakMap<XvpPackage, Map<string, Promise<number>>>();

// Secondary recordings have independent request queues, cancellation groups
// and package-relative addressing. Weak keys release loaders with the package.
const secondary = new WeakMap<XvpPackage, RangeLoader>();
export function isolateRanges(pkg: XvpPackage, baseUrl: string) {
  const real=baseOf(pkg);
  const ranges=new RangeLoader(baseUrl,path=>locatePack(real,baseUrl,path));
  secondary.set(real,ranges);
  return ()=>ranges.cancelAll();
}
function loaderFor(pkg: XvpPackage, baseUrl: string): RangeLoader {
  // 合并窗 / 取消组 / 无 Range 记忆都只对一个包成立：换包（baseUrl 或包实例变了）就换加载器——
  // 它的寻址回调记着包实例（单文件包的条目表按包实例查）。曾是一个全局单例——第二个包的请求全打到第一个包的地址上。
  // 门面对象每通知一次重查就换一个，按真正的包实例比，不然每次重查都会重建加载器、取消在途的请求
  const real = baseOf(pkg);
  const independent=secondary.get(real);
  if(independent)return independent;
  if (!loader || loaderBase !== baseUrl || loaderPkg !== real) {
    loader?.cancelAll();
    loaderBase = baseUrl;
    loaderPkg = real;
    loader = new RangeLoader(baseUrl, (path) => locatePack(real, baseUrl, path));
  }
  return loader;
}

/**
 * 按块取数要不要开：默认开，?sparse=0 关闭（整包装载，对照 / 排查用）。
 * 只在主线程上调（决定权在打开包的地方：本地目录等源即使开着也不用，见 App 的 sparseFor）。
 */
export function sparseWanted(): boolean {
  return new URLSearchParams(location.search).get("sparse") !== "0";
}

export function enableSparse(): void {
  enabled = true;
}

/** 关掉按块取数（打开了不该按块取的包：本地目录 / 桌面 / 内存源），并把上一个包的取数状态清掉。 */
export function disableSparse(): void {
  enabled = false;
  resetSparseState();
}

export function isSparseEnabled(): boolean {
  return enabled;
}

/** 已声明 / 已知无 Range 的记忆、在途的区间请求都清掉（换包 / 关掉按块取数时用） */
export function resetSparseState(): void {
  sparsePaths.length = 0;
  videoPaths.clear();
  loader?.cancelAll();
  loader = null;
  loaderBase = "";
  loaderPkg = null;
  undeclarable = new WeakMap();
}

/** 稀疏 pack 清单（E6：时间轴画每条轨的缓冲覆盖）。 */
export function sparsePathsList(): string[] {
  return [...sparsePaths];
}

/**
 * 一条视频轨的已缓冲时间段（绝对 ns；缓冲前沿条的数据源）。
 * 在 wasm 里按 GOP 一次算完。曾经在这里对每一帧各查一次 GOP——一小时的录制每轨两万多帧，
 * 每秒刷新一次就把 worker 占满，视频帧请求永远排不上队。
 */
export function coveredSpansForTrack(pkg: XvpPackage, trackId: number): { startNs: number; endNs: number }[] {
  if (typeof pkg.covered_spans_json !== "function") return [];
  return (JSON.parse(pkg.covered_spans_json(trackId)) as [number, number][]).map(([startNs, endNs]) => ({ startNs, endNs }));
}

/** 稀疏页预算：默认值与设备分档（navigator.deviceMemory 只有 Chromium 有，取不到用默认）。 */
export const SPARSE_BUDGET_DEFAULT = 256 * 1024 * 1024;
const MIB = 1024 * 1024;
export function sparseBudgetBytes(): number {
  const override = Number(new URLSearchParams(location.search).get("videoBudgetMB"));
  if (Number.isFinite(override) && override > 0) return override * MIB;
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
  if (mem !== undefined && mem <= 2) return 64 * MIB;
  if (mem !== undefined && mem <= 4) return 128 * MIB;
  return SPARSE_BUDGET_DEFAULT;
}

/** 把 pack 声明为稀疏（长度已知）。长度为 0 或声明失败按「声明不了」记下，返回 false。 */
function declare(pkg: XvpPackage, path: string, total: number): boolean {
  if (total > 0) {
    try {
      // A keyframe on a short video track rarely needs a full 256 KiB.
      // Longer unique tracks retain large sequential reads.
      const fine = isVideoPack(path) && (total <= 8*MIB || videoPools.get(pkg)?.has(path));
      pkg.declare_pack(path, total, fine ? 65536 : pageFor(total));
      if (!sparsePaths.includes(path)) sparsePaths.push(path);
      return true;
    } catch {
      /* 长度对不上索引：按声明不了处理 */
    }
  }
  let set = undeclarable.get(pkg);
  if (!set) undeclarable.set(pkg, (set = new Set()));
  set.add(path);
  return false;
}

/**
 * 确保一个 pack 已声明为稀疏（HEAD 拿总长；已在途的 HEAD 共享）。返回它现在是否可用（稠密或已声明）。
 * 单文件包的条目长度在中央目录里，不必问服务器。
 * HEAD 拿不到长度（服务器不答 HEAD / 文件不在）按包实例记住，之后直接返回 false，由调用方回退整包。
 */
export async function ensureDeclared(pkg: XvpPackage, baseUrl: string, path: string): Promise<boolean> {
  pkg = baseOf(pkg);
  if (pkg.has_pack(path)) return true;
  if (undeclarable.get(pkg)?.has(path)) return false;
  const entry = tableOf(pkg)?.get(path);
  if (entry) return declare(pkg, path, entry.len);
  // 整包已经在缓存里（做过的离线整包 / 从前稠密模式存下的）：长度不用问服务器，页直接从整包里切
  const url = packUrl(baseUrl, path);
  const cachedLen = await cachedLength(url);
  if (cachedLen !== null) return declare(pkg, path, cachedLen);
  let m = declaring.get(pkg);
  if (!m) declaring.set(pkg, (m = new Map()));
  let pr = m.get(path);
  if (!pr) {
    pr = (async () => {
      let total = 0;
      try {
        const head = (await cachedBytes(`${url}#head`, { method: "HEAD" })) ?? (await xFetch(url, { method: "HEAD" }));
        total = head.ok ? (head.length ?? 0) : 0;
        if (total > 0) {
          const v = packVersion(pkg,path);
          v.total = total;
          if (head.validator) v.validator = head.validator;
        }
      } catch {
        total = 0;
      }
      return declare(pkg, path, total);
    })().finally(() => m.delete(path));
    m.set(path, pr);
  }
  return pr;
}

/** 整包装载一个 pack（声明不了时的回退；在途共享）。返回装入的字节数，失败为 0。 */
function loadWholePack(pkg: XvpPackage, baseUrl: string, path: string): Promise<number> {
  pkg = baseOf(pkg);
  let m = wholeLoading.get(pkg);
  if (!m) wholeLoading.set(pkg, (m = new Map()));
  let pr = m.get(path);
  if (!pr) {
    pr = (async () => {
      try {
        const bytes = (await readPackBytes(pkg, baseUrl, path, FALLBACK_LIMIT)) ?? new Uint8Array(0);
        if (bytes.byteLength === 0) return 0;
        pkg.add_pack(path, bytes);
        return bytes.byteLength;
      } catch (error) {
        noteFetchFault(error);
        return 0;
      }
    })().finally(() => m.delete(path));
    m.set(path, pr);
  }
  return pr;
}

/**
 * 拉一个字节区间（经 RangeLoader：同 tag 相邻请求合并，可取消）。
 * tag 是请求的身份：播放头每次取页一个调用号（#p序号），预取是 #f，按块取回用 pack 路径——
 * RangeLoader 的合并按 tag 算，让路时的取消也按它认。
 * 返回 null 表示被取消或读失败（读失败的原因记进 noteFetchFault，帧取不到时交回给面板）；
 * 服务器不支持 Range 时返回整包（调用方按稠密装载）。
 */
async function fetchRange(loader: RangeLoader, tag: string, path: string, from: number, to: number): Promise<Uint8Array | null> {
  try {
    return await loader.request(tag, path, from, to);
  } catch (e) {
    noteFetchFault(e);
    return null;
  }
}

/** 播放头取页的调用号：每次 ensureGopForFrame / ensureFrameBytes 一个，让路时认得出「哪些是旧目标的请求」 */
let playheadSeq = 0;
/** 预取请求的标记：`#f` + 所取跨度在这个 pack 里的起点。起点不同就不合并——预取按 GOP 分开请求，
 *  播放头要的页如果正在预取的路上，最多等一个 GOP；并成一大发的话要等整发传完（N4 实测 16× 时空档 1.4 秒） */
const PREFETCH_TAG = "#f";
const isPrefetch = (tag: string) => /#f\d*$/.test(tag);
const prefetchTagOf = (path: string, offset: number) => `${path}${PREFETCH_TAG}${offset}`;

/**
 * N4：预取窗口的输入。窗口按媒体时间算：4 秒 × 倍速，夹在 4–20 秒；再加字节上限（总量按视频轨数均分）。
 * 被让路取消过的 pack 2 秒内只预取 1 个 GOP（见 prefetchGops）。
 */
const PREFETCH_BYTES_TOTAL = 16 * 1024 * 1024;
let prefetchSpeed = 1;
let prefetchByteCap = PREFETCH_BYTES_TOTAL / 4;
export function setPrefetchSpeed(speed: number): void {
  prefetchSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;
}
export function setPrefetchBudget(videoTracks: number): void {
  prefetchByteCap = Math.max(PAGE, PREFETCH_BYTES_TOTAL / Math.max(1, videoTracks));
}
/**
 * 预取被播放头让路取消过（说明它在跟播放头抢带宽）的 pack → 那之后 2 秒内只预取 1 个 GOP。
 * 链路恢复后 2 秒内窗口自动追平。
 */
const THROTTLE_MS = 2000;
const throttleUntil = new Map<string, number>();

/** N5：高倍速只出关键帧——预取也只预取关键帧所在的页（由 setKeyframesOnly 切换，见 videoMode） */
let keyframesOnly = false;
export function setKeyframesOnly(on: boolean): void {
  keyframesOnly = on;
}
export function isKeyframesOnly(): boolean {
  return keyframesOnly;
}

const overlaps = (a: { from: number; to: number }, b: { from: number; to: number }) => a.from <= b.to && b.from <= a.to;

/** 页号（升序去重）→ 连续段：页号连续的合一次请求。 */
function runsOf(pages: number[]): { from: number; to: number }[] {
  const runs: { from: number; to: number }[] = [];
  let start = pages[0];
  let prev = pages[0];
  for (const p of pages.slice(1)) {
    if (p === prev + 1) {
      prev = p;
      continue;
    }
    runs.push({ from: start, to: prev });
    start = p;
    prev = p;
  }
  runs.push({ from: start, to: prev });
  return runs;
}

/**
 * 取回一段连续页并写进稀疏 pack。返回写入的字节数（0 = 被取消 / 读失败，页仍缺失，之后会再要）。
 * 回的比要的多 = 服务器不支持 Range、给了整个 pack：按稠密装载（wasm 把稀疏 pack 转稠密）。
 * 要多少给多少时装成页（哪怕这一段正好是整个 pack）：页受预算约束、可以被回收，稠密包不会。
 */
async function loadRun(pkg: XvpPackage, loader: RangeLoader, tag: string, path: string, run: { from: number; to: number }): Promise<number> {
  const {totalLen:total,pageSize}=sparseInfo(pkg,path);
  // 请求区间按 pack 的实际长度截断（末尾的页可以短）。目录包到文件尾自然截断；单文件包里条目
  // 后面紧跟下一个条目，不截断的话服务器会把下一条目的字节当成 pack 的最后一页给回来
  if(!pageSize)return 0;
  const from = run.from * pageSize;
  const to = Math.min((run.to + 1) * pageSize, total) - 1;
  const want = to - from + 1;
  const pool = isVideoPack(path) && videoPools.get(pkg);
  const bytes = pool && pageSize === 65536 && pool.has(path)
    ? await loader.readShared({tag,path,from,to}, active =>
        pool.read(path, from, to, (lo,hi) => active() ? fetchRange(loader,tag,path,lo,hi) : Promise.resolve(null)))
    : await fetchRange(loader,tag,path,from,to);
  if (!bytes || bytes.length === 0) return 0;
  if (bytes.length > want) {
    // 必须正好是整个 pack：开发服对不存在的路径回 200 的 SPA 页面，不能当 pack 装进去
    if (bytes.length !== total) return 0;
    pkg.add_pack(path, bytes);
    return bytes.byteLength;
  }
  if (bytes.length !== want) return 0; // 答非所问（短了）：曾把半 KB 的 HTML 当成页数据装进 pack
  return pkg.add_pack_pages(path, run.from, bytes);
}

/**
 * 按块懒加载的取回：把一组缺页区间需要的页取回来。
 * 未声明的 pack 先声明（HEAD 拿不到长度就整包装载）；同一 pack 的缺页合并算一次，连续页合一次请求；
 * 与视频共用 RangeLoader（合并窗、取消、无 Range 回退）。返回新装入的字节数——0 表示没有进展。
 */
export async function ensureRanges(pkg: XvpPackage, baseUrl: string, faults: Fault[]): Promise<number> {
  if (faults.length === 0) return 0;
  const byPath = new Map<string, Fault[]>();
  for (const f of faults) byPath.set(f[0], [...(byPath.get(f[0]) ?? []), f]);
  let loaded = 0;
  await Promise.all(
    [...byPath].map(async ([path, list]) => {
      if (!(await ensureDeclared(pkg, baseUrl, path))) {
        loaded += await loadWholePack(pkg, baseUrl, path);
        return;
      }
      const pages = new Set<number>();
      for (const [, offset, len] of list) {
        for (const p of JSON.parse(pkg.missing_pages(path, offset, len)) as number[]) pages.add(p);
      }
      if (pages.size === 0) return;
      const ld = loaderFor(pkg, baseUrl);
      await Promise.all(runsOf([...pages].sort((a, b) => a - b)).map(async (run) => { loaded += await loadRun(pkg, ld, path, path, run); }));
    }),
  );
  return loaded;
}

/**
 * 确保某一帧所属 GOP 的字节区间已装载（视频解码前调用）。prefetch=true 表示这是预取而非播放头。
 *
 * 播放头要页的时候让路（N2）：同一个 pack 上与这次要的页不相干的请求——旧目标的、预取的——取消，
 * 省下管道先保播放头（预取之后按需再发）。连点时间轴时旧目标不再排在前面，落点只等它自己那一段；
 * 预取在途时 seek，目标请求立刻发出。
 * 要的页如果正在路上（在途的那一组与它重叠），等它传完再核对缺页，不重复要。
 */
export async function ensureGopForFrame(pkg: XvpPackage, baseUrl: string, frameIndex: number, prefetch = false, prefix?: Span): Promise<void> {
  if (!enabled) return;
  pkg = baseOf(pkg);
  // 先登记播放头再取页：seek 到新位置时旧窗口立即失效，新位置附近（当前 GOP + 预取 + 回看）受保护
  if (!prefetch) pkg.note_playhead(frameIndex);
  const loc = prefix ?? JSON.parse(pkg.gop_range_for_frame(frameIndex)) as Span;
  await ensureSpan(pkg, baseUrl, loc, prefetch);
}

type Span = { path: string; offset: number; length: number };

/** Opportunistic read, subject to the same page rounding and per-track
 * cap as forward prefetch. A normal playhead request takes priority. */
export async function warmGop(pkg: XvpPackage, baseUrl: string, frame: number, prefix?: Span) {
  if (!enabled || keyframesOnly) return;
  const loc = prefix ?? JSON.parse(pkg.gop_range_for_frame(frame)) as Span;
  if (!loc.path || !loc.length) return;
  const page = sparseInfo(pkg, loc.path).pageSize || PAGE;
  if (Math.ceil((loc.length + loc.offset % page) / page) * page > prefetchByteCap) return;
  await ensureGopForFrame(pkg, baseUrl, frame, true, loc);
}

/**
 * N5：只保证一帧自己的字节所在的页已装载，不等整个 GOP——高倍速只出关键帧、暂停态 seek 先出关键帧。
 * 让路规则与 ensureGopForFrame 相同（同一个 pack 上与这一帧不相干的请求取消）。
 */
export async function ensureFrameBytes(pkg: XvpPackage, baseUrl: string, frameIndex: number, prefetch = false): Promise<void> {
  if (!enabled) return;
  pkg = baseOf(pkg);
  if (!prefetch) pkg.note_playhead(frameIndex);
  const loc = JSON.parse(pkg.frame_range_for_frame(frameIndex)) as Span;
  await ensureSpan(pkg, baseUrl, loc, prefetch);
}

async function ensureSpan(pkg: XvpPackage, baseUrl: string, loc: Span, prefetch: boolean): Promise<void> {
  if (!loc.path || loc.length <= 0) return;
  noteVideoPack(loc.path);
  if (!(await ensureDeclared(pkg, baseUrl, loc.path))) {
    // HEAD 拿不到长度：这台服务器上没法按页取，整包装载
    await loadWholePack(pkg, baseUrl, loc.path);
    return;
  }
  const ld = loaderFor(pkg, baseUrl);
  if (prefetch) {
    const missing = JSON.parse(pkg.missing_pages(loc.path, loc.offset, loc.length)) as number[];
    if (missing.length === 0) return;
    await Promise.all(runsOf(missing).map((run) => loadRun(pkg, ld, prefetchTagOf(loc.path, loc.offset), loc.path, run)));
    return;
  }
  const tag = `${loc.path}#p${++playheadSeq}`;
  for (;;) {
    const missing = JSON.parse(pkg.missing_pages(loc.path, loc.offset, loc.length)) as number[];
    if (missing.length === 0) return;
    const {totalLen:total,pageSize}=sparseInfo(pkg,loc.path);
    const last = missing.length - 1;
    const need = { from: missing[0]! * pageSize, to: Math.min((missing[last]! + 1) * pageSize, total) - 1 };
    let hitPrefetch = false;
    ld.cancelWhere((g) => {
      const kill = g.path === loc.path && g.tag !== tag && !overlaps(g, need);
      if (kill && isPrefetch(g.tag)) hitPrefetch = true;
      return kill;
    });
    if (hitPrefetch) throttleUntil.set(loc.path, performance.now() + THROTTLE_MS);
    const busy = ld.inflight(loc.path);
    if (busy && overlaps(busy, need)) {
      await ld.waitIdle(loc.path);
      continue;
    }
    await Promise.all(runsOf(missing).map((run) => loadRun(pkg, ld, tag, loc.path, run)));
    return;
  }
}

/** 取消某个 pack 上全部未完成的区间请求（没发出的、暂缓的、在途的都算）。 */
export function cancelPackFetches(path: string): void {
  loader?.cancelWhere((g) => g.path === path);
}

/**
 * E3 / N4：同轨预取——从当前帧开始沿播放方向取后面几个 GOP 的页。
 * - 窗口按媒体时间：`clamp(4 s × 倍速, 4 s, 20 s)`，再加字节上限（16 MB 按视频轨均分）；只出关键帧时
 *   窗口里的字节数按关键帧自己算；
 * - 预取被播放头让路取消过（N2）的 pack，2 秒内只预取 1 个 GOP：说明预取在跟播放头抢带宽，先保播放头。
 *   计划里写的是「实测吞吐低于码率 × 倍速 × 1.2 时收缩」，实测有害（4 路 @ 6 Mbps 带宽不够时播放头
 *   10 秒只走 7.4 秒，不收缩 9.1 秒）：按吞吐分不清「窗口已装满、链路闲着」和「带宽不够」，收缩只会
 *   让缓冲放空；
 * - 同一个 GOP 里每 500ms 核对一次：被让路取消的预取要能补上，链路恢复后 2 秒内追平；
 * - 不阻塞调用方（fire-and-forget）；已装载的 GOP 是空操作。
 * perTrack 状态由调用方保存。
 */
export function prefetchGops(
  pkg: XvpPackage,
  baseUrl: string,
  frameIndex: number,
  trackFirst: number,
  trackLast: number,
  direction: 1 | -1,
  state: { lastGopStart: number; lastAt?: number },
): void {
  if (!enabled) return;
  const gopOf = (f: number) => pkg.gop_first_frame(Math.max(trackFirst, Math.min(trackLast, f)));
  const gopStart = gopOf(frameIndex);
  const now = performance.now();
  if (state.lastGopStart === gopStart && now - (state.lastAt ?? 0) < 500) return; // 刚核对过，无事可做
  state.lastGopStart = gopStart;
  state.lastAt = now;

  const windowNs = Math.min(20, Math.max(4, 4 * prefetchSpeed)) * 1e9;
  const ensure = keyframesOnly ? ensureFrameBytes : ensureGopForFrame;
  const originPts = pkg.frame_pts(gopStart);
  const starts: number[] = [];
  let bytes = 0;
  let lastG = gopStart;
  let probe = frameIndex;
  // 沿方向逐帧探测 GOP 边界，收集窗口内的 GOP 起点
  for (;;) {
    probe += direction;
    if (probe < trackFirst || probe > trackLast) break;
    const g = gopOf(probe);
    if (g === lastG) continue;
    lastG = g;
    // 这个 GOP 要取的字节：按页算（关键帧跨页时两页都要）
    const loc = JSON.parse(keyframesOnly ? pkg.frame_range_for_frame(g) : pkg.gop_range_for_frame(g)) as Span;
    const pts = pkg.frame_pts(g);
    if (Math.abs(pts - originPts) > windowNs) break;
    const page=sparseInfo(pkg,loc.path).pageSize||PAGE;
    const pages = Math.ceil((loc.length + (loc.offset % page)) / page) * page;
    if (bytes + pages > prefetchByteCap) break;
    starts.push(g);
    bytes += pages;
  }
  // 刚被让路取消过：只看 1 个 GOP，先保播放头
  const pack = (JSON.parse(pkg.gop_range_for_frame(gopStart)) as Span).path;
  if (starts.length > 1 && (throttleUntil.get(pack) ?? 0) > now) starts.splice(1);
  for (const g of starts) {
    void ensure(pkg, baseUrl, g, true).catch(() => {});
  }
}

/** A bound readout must not retain the counters of a previous recording. */
export function rangeStats(pkg?: XvpPackage): RangeStats | null {
  if (pkg) {
    const real=baseOf(pkg);
    const independent=secondary.get(real);
    if(independent)return independent.getStats();
    if(real!==loaderPkg)return null;
  }
  return loader?.getStats() ?? null;
}
