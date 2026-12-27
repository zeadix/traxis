/**
 * XVP 包加载器：URL -> manifest + index.bin -> XvpPackage（内存字节注入）。
 *
 * 打开语义：两次小请求完成全部元数据加载，
 * pack 按需加载（video GOP 预取在播放器组件中驱动）。
 */
import { xFetch } from "./xfetch";
import { cachedBytes } from "./cacheLayer";
import { httpError } from "./netError";
import { TAIL_LIMIT } from "./rangeResponse";
import { readBundleEntry, type BundleResource, ensureDeclared, ensureRanges, readPackBytes, registerBundleEntries, type BundleEntry, type Fault } from "./sparsePack";

export type { BundleEntry } from "./sparsePack";
import type { XvModule, XvpPackage } from "./wasm";

export interface PackageInfo {
  url: string;
  trackCount: number;
  channelCount: number;
  messageCount: number;
  startNs: number;
  endNs: number;
  videoPages?: unknown;
  videoTracks: { id: number; frames: number; bitrate: number }[];
}

export interface LoadedPackage {
  pkg: XvpPackage;
  info: PackageInfo;
  packPaths: string[];
  /** Opening already read the index. Transfer it to the frame worker once. */
  indexBytes?: Uint8Array;
  /** Only single-file packages have an entry table. */
  bundleEntries?: BundleEntry[];
  /** Set when a network response to a suffix request already tested Range. */
  rangeSupported?: boolean;
}

async function fetchBytes(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const init = {signal};
  const cached = await cachedBytes(url, init);
  signal?.throwIfAborted();
  const resp = cached ?? await xFetch(url, init);
  if (!resp.ok) {
    // `HTTP <状态码>：<url>`：netError.ts 按这个写法给出原因与建议
    throw httpError(resp.status, url);
  }
  return new Uint8Array(await resp.arrayBuffer());
}

// Preview paths are fixed relative to the directory or the bundle root.
// Never follow a URL supplied by an untrusted recording.
export const cameraPreviews = new WeakMap<XvpPackage, () => Promise<LoadedPackage>>();
type PackageFactory = new (indexBytes: Uint8Array) => XvpPackage;

/** Read both mandatory files while the shared WASM module initializes.
 * On failure discard the sibling request without cancelling the module or
 * aborting the caller's controller (the caller still needs the error). */
export async function openXvpDirPackage(
  baseUrl: string,
  factory: PackageFactory | Promise<PackageFactory>,
  signal?: AbortSignal,
): Promise<LoadedPackage> {
  const reads = new AbortController();
  const cancel = () => reads.abort(signal?.reason);
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, {once:true});
  const [pkgFactory, manifestBytes, indexBytes] = await Promise.all([
    factory,
    fetchBytes(`${baseUrl}/manifest.json`, reads.signal),
    fetchBytes(`${baseUrl}/index.bin`, reads.signal),
  ]).catch(error => {
    reads.abort();
    throw error;
  }).finally(() => signal?.removeEventListener("abort", cancel));
  // A local resolver or CacheStorage may complete after cancellation.
  signal?.throwIfAborted();
  const pkg = new pkgFactory(indexBytes);
  if (typeof (pkg as unknown as { load_manifest?: (b: Uint8Array) => void }).load_manifest === "function") {
    (pkg as unknown as { load_manifest: (b: Uint8Array) => void }).load_manifest(manifestBytes);
  }
  const loaded = { ...buildLoadedPackage(pkg, baseUrl), indexBytes };
  registerPreview(loaded, manifestBytes, pkgFactory);
  return loaded;
}

/** Use exactly one resource for a bundle, even if a manifest advertises
 * arbitrary alternative URLs. The worker receives only the child table. */
function registerPreview(
  loaded: LoadedPackage,
  manifestBytes: Uint8Array,
  pkgFactory: new (indexBytes: Uint8Array) => XvpPackage,
  tail?: Uint8Array,
) {
  let tag;
  try {
    const meta = JSON.parse(new TextDecoder().decode(manifestBytes));
    if (meta?.videoPages) loaded.info.videoPages = meta.videoPages;
    tag = meta?.cameraPreview;
  } catch { return; }
  if (typeof tag?.id !== "string" || !/^[a-f0-9]{32}$/.test(tag.id)) return;
  const id = tag.id;
  const {pkg, bundleEntries, info} = loaded;
  cameraPreviews.set(pkg, async () => {
    const entries = bundleEntries?.filter(e => e.name.startsWith("preview/"))
      .map(e => ({...e, name: e.name.slice("preview/".length)}));
    const url = entries ? info.url : info.url + "/preview";
    const read = (name: string) => {
      if (!entries) return fetchBytes(url + "/" + name);
      const entry = entries.find(e => e.name === name);
      if (!entry) throw new Error("Missing embedded preview entry");
      return readMetadata(url, entry, tail);
    };
    const manifest = await read("manifest.json");
    const meta = JSON.parse(new TextDecoder().decode(manifest));
    if (meta.previewOf?.id !== id) throw new Error("Preview identity mismatch");
    const index = await read("index.bin");
    const other = new pkgFactory(index);
    other.load_manifest?.(manifest);
    const preview = buildLoadedPackage(other, url);
    if (meta.videoPages) preview.info.videoPages = meta.videoPages;
    if (preview.info.startNs !== info.startNs || preview.info.endNs !== info.endNs ||
        preview.info.videoTracks.length !== info.videoTracks.length ||
        info.videoTracks.some(({id, frames}) => {
          const first = pkg.frame_first(id);
          const last = first + frames - 1;
          return !frames || other.frame_first(id) !== first || other.frame_count(id) !== frames ||
            other.frame_pts(first) !== pkg.frame_pts(first) || other.frame_pts(last) !== pkg.frame_pts(last);
        })) throw new Error("Preview timeline mismatch");
    if (entries) {
      const names = new Set(entries.map(entry => entry.name));
      if (preview.packPaths.some(path => !names.has(path))) throw new Error("Incomplete embedded camera tracks");
      registerBundleEntries(other, url, entries, false);
    }
    return {...preview, indexBytes:index, bundleEntries:entries};
  });
}

// The ZIP directory probe often includes the final manifest in full.
// Only reuse complete, validated intervals from this specific open. Never
// transfer the shared tail to the worker or retain a multi-MiB directory.
async function readMetadata(url: string, entry: BundleEntry, tail?: Uint8Array, signal?: AbortSignal) {
  const total = entry.resource?.version.total;
  if (tail && total !== undefined) {
    const start = entry.offset - (total - tail.length);
    if (start >= 0 && start + entry.len <= tail.length) return tail.slice(start, start + entry.len);
  }
  return readBundleEntry(url, entry, signal);
}

/**
 * E5：打开单文件 .xvp bundle（ZIP/store）。索引与 manifest 经条目区间读取，pack 按需。
 * 目录包也可能叫 .xvp——先探测 EOCD 签名（PK\x05\x06），不是 bundle 时返回 null 由调用方回退目录加载。
 */
export async function openXvpBundle(
  url: string,
  module: XvModule | Promise<XvModule>,
  signal?: AbortSignal,
): Promise<LoadedPackage | null> {
  const reads = new AbortController();
  const cancel = () => reads.abort(signal?.reason);
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, {once:true});
  try {
    return await readBundle(url, module, reads.signal);
  } catch (error) {
    reads.abort();
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

async function readBundle(url: string, module: XvModule | Promise<XvModule>, signal: AbortSignal) {
  // 尾部窗口从 64KiB 起，中央目录没完整落在窗口里就 ×4，最多 8MiB
  let windowSize = 64 * 1024;
  let entries: BundleEntry[] | null = null;
  let tail: Uint8Array | undefined;
  let rangeSupported: boolean | undefined;
  /** 尾部探测回了 200（服务器不支持 Range）：手里已经是整个文件 */
  const resource: BundleResource = {version:{}};
  const probe = async (size: number) => {
    signal.throwIfAborted();
    const init = { headers: { Range: `bytes=-${size}` }, version: resource.version, signal };
    const cached = await cachedBytes(url, init);
    signal.throwIfAborted();
    const resp = cached ?? await xFetch(url, init);
    if (!resp.ok) {
      if (size === 64 * 1024 && resp.status === 404) return null;
      throw httpError(resp.status, url);
    }
    const body = new Uint8Array(await resp.arrayBuffer());
    signal.throwIfAborted();
    if (resp.networkBytes !== 0) rangeSupported = resp.status === 206;
    if (resp.status === 200) resource.whole = body;
    return body;
  };
  // Transfer the first suffix while the shared WASM module is loading. No
  // directory requests or second suffix before this response is validated.
  const [{ XvpPackage: pkgFactory, bundle_dir: wasmBundleDir }, initial] =
    await Promise.all([module, probe(windowSize)]);
  signal.throwIfAborted();
  for (let attempt = 0; entries === null; attempt++) {
    const body = attempt === 0 ? initial : await probe(windowSize);
    if (!body) return null;
    // EOCD 签名 PK\x05\x06 必须在尾部（注释通常为空；找不到就不是 bundle）
    const sig = [0x50, 0x4b, 0x05, 0x06];
    let hasEocd = false;
    scan: for (let i = body.length - 22; i >= Math.max(0, body.length - windowSize - 22); i--) {
      if (body[i] === sig[0] && body[i + 1] === sig[1] && body[i + 2] === sig[2] && body[i + 3] === sig[3]) {
        hasEocd = true;
        break scan;
      }
    }
    if (!hasEocd) return null;
    try {
      entries = JSON.parse(wasmBundleDir(body)) as BundleEntry[];
      if (!resource.whole && body.length <= 64 * 1024) tail = body;
    } catch (e) {
      // 中央目录没完整落在窗口里（pack 多的大包）：加大窗口再取。别的错误（文件损坏）原样抛出
      if (!/not in tail/.test(String(e))) throw e;
      if (resource.whole || windowSize >= TAIL_LIMIT || body.length === resource.version.total) throw e;
      windowSize = Math.min(TAIL_LIMIT, windowSize * 4);
    }
  }
  if (!entries || entries.length === 0) throw new Error(`bundle 中央目录解析失败：${url}（窗口 ${windowSize}）`);
  const names = new Set<string>();
  for (const entry of entries) {
    if (names.has(entry.name) || !Number.isSafeInteger(entry.offset) || entry.offset < 0 ||
        !Number.isSafeInteger(entry.len) || entry.len < 0 || entry.offset + entry.len > (resource.version.total ?? 0)) {
      throw new Error("Invalid bundle directory");
    }
    names.add(entry.name);
    entry.resource = resource;
  }
  const indexEntry = entries.find((e) => e.name === "index.bin");
  if (!indexEntry) throw new Error("bundle 里没有 index.bin");
  const manifestEntry = entries.find((e) => e.name === "manifest.json");
  const [indexBytes, manifest] = await Promise.all([
    readMetadata(url, indexEntry, tail, signal),
    manifestEntry && readMetadata(url, manifestEntry, tail, signal),
  ]);
  signal.throwIfAborted();
  const pkg = new pkgFactory(indexBytes);
  if (manifest) pkg.load_manifest?.(manifest);
  registerBundleEntries(pkg, url, entries);
  const loaded = { ...buildLoadedPackage(pkg, url), indexBytes, bundleEntries: entries, rangeSupported };
  if (manifest) registerPreview(loaded, manifest, pkgFactory, tail);
  return loaded;
}

/** 由包实例组装 LoadedPackage（远程与本地目录共用）。 */
export function buildLoadedPackage(pkg: XvpPackage, baseUrl: string): LoadedPackage {
  const packPaths = JSON.parse(pkg.pack_paths_json()) as string[];
  const tracks = JSON.parse(pkg.tracks_json()) as {
    id: number;
    kind: string;
    frames: number;
    bitrate: number;
  }[];
  return {
    pkg,
    info: {
      url: baseUrl,
      trackCount: pkg.track_count(),
      channelCount: pkg.channel_count(),
      messageCount: pkg.message_count(),
      startNs: pkg.start_time_ns(),
      endNs: pkg.end_time_ns(),
      videoTracks: tracks
        .filter((t) => t.frames > 0 && (t.kind === "video" || t.kind === "image"))
        .map((t) => ({ id: t.id, frames: t.frames, bitrate: t.bitrate })),
    },
    packPaths,
  };
}

/**
 * 在途请求表（按包实例隔离）：多个面板并发触发同一 pack 时只发一次请求。
 * 修复前：ensurePacksForChannels 逐个"检查 has_pack → fetch → add_pack"，
 * 工作区/3D/Plot 三处并发调用时 has_pack 都还是 false，同一文件被重复下载
 * （实测打开 304MB 包传输 587MB，单个 pack 被下 3 遍）。
 */
const inflight = new WeakMap<XvpPackage, Map<string, Promise<void>>>();

function loadPackOnce(pkg: XvpPackage, baseUrl: string, packPath: string): Promise<void> {
  if (pkg.has_pack(packPath)) return Promise.resolve();
  let m = inflight.get(pkg);
  if (!m) inflight.set(pkg, (m = new Map()));
  let pr = m.get(packPath);
  if (!pr) {
    // 目录包整个文件读；单文件包（E5）按条目区间读
    pr = readPackBytes(pkg, baseUrl, packPath)
      .then((bytes) => {
        if (!bytes) throw new Error(`pack 读取失败：${packPath}`);
        pkg.add_pack(packPath, bytes);
      })
      .finally(() => {
        m.delete(packPath);
      });
    m.set(packPath, pr);
  }
  return pr;
}

/** 按需加载一个 pack 文件（含进度回调）。 */
export async function ensurePack(
  loaded: LoadedPackage,
  baseUrl: string,
  packPath: string,
): Promise<void> {
  await loadPackOnce(loaded.pkg, baseUrl, packPath);
}

/**
 * 按需加载（C13）：只取给定通道所在轨道的 pack。返回新就位的 pack（调用方据此让面板重查）。
 *
 * 按块懒加载的包（见 wasm set_block_lazy）只声明 pack、不整包下载——数据由查询按块取回。
 * 给了时刻（opts.timeNs）就先把这些通道在该时刻所在的块备齐。
 */
export async function ensurePacksForChannels(
  pkg: import("./wasm").XvpPackage,
  baseUrl: string,
  channelIds: number[],
  opts: { timeNs?: number } = {},
): Promise<{ loadedPacks: string[]; missing: string[] }> {
  const loadedPacks: string[] = [];
  if (channelIds.length === 0 || !pkg.pack_paths_for_channels) return { loadedPacks, missing: [] };
  let paths: string[] = [];
  try {
    paths = JSON.parse(pkg.pack_paths_for_channels(Uint16Array.from(channelIds))) as string[];
  } catch {
    return { loadedPacks, missing: [] };
  }
  if (pkg.block_lazy === true) {
    const missing: string[] = [];
    await Promise.all(
      paths.map(async (p) => {
        if (pkg.has_pack(p)) return; // 已就位（稠密或已声明）不计入，免得白刷新一轮
        try {
          if (await ensureDeclared(pkg, baseUrl, p)) loadedPacks.push(p);
          else missing.push(p);
        } catch {
          missing.push(p);
        }
      }),
    );
    if (opts.timeNs !== undefined && typeof pkg.prefetch_channel_blocks_json === "function") {
      const faults = JSON.parse(pkg.prefetch_channel_blocks_json(Uint16Array.from(channelIds), opts.timeNs)) as Fault[];
      await ensureRanges(pkg, baseUrl, faults);
    }
    return { loadedPacks, missing };
  }
  const missing: string[] = [];
  for (const p of paths) {
    // 已就位的不计入 loadedPacks：调用方用它触发面板重取/重挂载，多报会白刷新一轮。
    // 并发各方（都在本轮下载开始前到达）照常计入，与修复前各自下载时的行为一致。
    if (pkg.has_pack(p)) continue;
    try {
      await loadPackOnce(pkg, baseUrl, p);
      loadedPacks.push(p);
    } catch {
      missing.push(p);
    }
  }
  return { loadedPacks, missing };
}
