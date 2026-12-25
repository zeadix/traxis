/**
 * XVP 包加载器：URL -> manifest -> index.bin -> XvpPackage（内存字节注入）。
 *
 * 打开语义：两次小请求完成全部元数据加载，
 * pack 按需加载（video GOP 预取在播放器组件中驱动）。
 */
import { xFetch } from "./xfetch";
import { cachedBytes } from "./cacheLayer";
import { httpError } from "./netError";
import { ensureDeclared, ensureRanges, readPackBytes, registerBundleEntries, type BundleEntry, type Fault } from "./sparsePack";

export type { BundleEntry } from "./sparsePack";
import type { XvpPackage } from "./wasm";

export interface PackageInfo {
  url: string;
  trackCount: number;
  channelCount: number;
  messageCount: number;
  startNs: number;
  endNs: number;
  videoTracks: { id: number; frames: number; bitrate: number }[];
}

export interface LoadedPackage {
  pkg: XvpPackage;
  info: PackageInfo;
  packPaths: string[];
  /** 单文件包才有：索引字节与条目表——帧 worker 初始化要用（它按目录包的规律取不到 index.bin） */
  indexBytes?: Uint8Array;
  bundleEntries?: BundleEntry[];
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const resp = (await cachedBytes(url)) ?? (await xFetch(url));
  if (!resp.ok) {
    // `HTTP <状态码>：<url>`：netError.ts 按这个写法给出原因与建议
    throw httpError(resp.status, url);
  }
  return new Uint8Array(await resp.arrayBuffer());
}

// Only directory packages may advertise a fixed, package-relative preview.
// Never follow a URL supplied by an untrusted recording.
export const cameraPreviews = new WeakMap<XvpPackage, () => Promise<LoadedPackage>>();
/** 打开远程目录包：`/path/to/pkg`（目录名，不带尾斜杠）。 */
export async function openXvpDirPackage(
  baseUrl: string,
  pkgFactory: new (indexBytes: Uint8Array) => XvpPackage,
): Promise<LoadedPackage> {
  // manifest 存在性检查 + 注入到 pkg（提供 schemaName 等扩展字段）。
  // 取不到时报出状态码与地址（404 = 这个路径下没有包目录），netError.ts 据此翻译
  const manifestBytes = await fetchBytes(`${baseUrl}/manifest.json`);
  const indexBytes = await fetchBytes(`${baseUrl}/index.bin`);
  const pkg = new pkgFactory(indexBytes);
  if (typeof (pkg as unknown as { load_manifest?: (b: Uint8Array) => void }).load_manifest === "function") {
    (pkg as unknown as { load_manifest: (b: Uint8Array) => void }).load_manifest(manifestBytes);
  }
  const loaded = buildLoadedPackage(pkg, baseUrl);
  let tag;
  try { tag = JSON.parse(new TextDecoder().decode(manifestBytes))?.cameraPreview; } catch { /* optional */ }
  if (typeof tag?.id === "string" && /^[a-f0-9]{32}$/.test(tag.id)) {
    const id = tag.id;
    cameraPreviews.set(pkg, async () => {
      const url = baseUrl + "/preview";
      const meta = JSON.parse(new TextDecoder().decode(await fetchBytes(url + "/manifest.json")));
      if (meta.previewOf?.id !== id) throw new Error("Preview identity mismatch");
      const index = await fetchBytes(url + "/index.bin");
      const other = new pkgFactory(index);
      const preview = buildLoadedPackage(other, url);
      if (preview.info.startNs !== loaded.info.startNs || preview.info.endNs !== loaded.info.endNs ||
          preview.info.videoTracks.length !== loaded.info.videoTracks.length ||
          loaded.info.videoTracks.some(({id, frames}) => {
            const first = pkg.frame_first(id);
            const last = first + frames - 1;
            return !frames || other.frame_first(id) !== first || other.frame_count(id) !== frames ||
              other.frame_pts(first) !== pkg.frame_pts(first) || other.frame_pts(last) !== pkg.frame_pts(last);
          })) throw new Error("Preview timeline mismatch");
      return { ...preview, indexBytes: index };
    });
  }
  return loaded;
}

/**
 * 单文件包：读出一个条目。给了 whole（尾部探测回了 200——服务器不支持 Range，手里已经是
 * 整个文件）就直接从里面切，不再发注定被无视的区间请求。
 */
async function readEntry(url: string, entry: BundleEntry, whole: Uint8Array | null): Promise<Uint8Array> {
  if (whole) return whole.slice(entry.offset, entry.offset + entry.len);
  const init = { headers: { Range: `bytes=${entry.offset}-${entry.offset + entry.len - 1}` } };
  const resp = (await cachedBytes(url, init)) ?? (await xFetch(url, init));
  if (!resp.ok) throw httpError(resp.status, `${url}#${entry.name}`);
  return new Uint8Array(await resp.arrayBuffer());
}

/**
 * E5：打开单文件 .xvp bundle（ZIP/store）。索引与 manifest 经条目区间读取，pack 按需。
 * 目录包也可能叫 .xvp——先探测 EOCD 签名（PK\x05\x06），不是 bundle 时返回 null 由调用方回退目录加载。
 */
export async function openXvpBundle(
  url: string,
  pkgFactory: new (indexBytes: Uint8Array) => XvpPackage,
  wasmBundleDir: (tailBytes: Uint8Array) => string,
): Promise<LoadedPackage | null> {
  // 尾部窗口从 64KiB 起，中央目录没完整落在窗口里就 ×4，最多 8MiB
  let windowSize = 64 * 1024;
  let entries: BundleEntry[] | null = null;
  /** 尾部探测回了 200（服务器不支持 Range）：手里已经是整个文件 */
  let whole: Uint8Array | null = null;
  for (let attempt = 0; attempt < 8 && entries === null; attempt++) {
    const resp = (await cachedBytes(url, { headers: { Range: `bytes=-${windowSize}` } })) ?? (await xFetch(url, { headers: { Range: `bytes=-${windowSize}` } }));
    if (!resp.ok) {
      // 首次探测就 404：URL 存在性存疑（目录包恰好叫 .xvp）→ 返回 null 让调用方回退目录加载
      if (attempt === 0 && resp.status === 404) return null;
      throw httpError(resp.status, url);
    }
    const body = new Uint8Array(await resp.arrayBuffer());
    if (resp.status === 200) whole = body;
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
      entries = JSON.parse(wasmBundleDir!(body)) as BundleEntry[];
    } catch (e) {
      // 中央目录没完整落在窗口里（pack 多的大包）：加大窗口再取。别的错误（文件损坏）原样抛出
      if (!/not in tail/.test(String(e))) throw e;
      windowSize *= 4;
    }
  }
  if (!entries || entries.length === 0) throw new Error(`bundle 中央目录解析失败：${url}（窗口 ${windowSize}）`);
  const indexEntry = entries.find((e) => e.name === "index.bin");
  if (!indexEntry) throw new Error("bundle 里没有 index.bin");
  const indexBytes = await readEntry(url, indexEntry, whole);
  const pkg = new pkgFactory(indexBytes);
  const manifestEntry = entries.find((e) => e.name === "manifest.json");
  if (manifestEntry) {
    (
      pkg as unknown as { load_manifest?: (b: Uint8Array) => void }
    ).load_manifest?.(await readEntry(url, manifestEntry, whole));
  }
  registerBundleEntries(pkg, url, entries);
  return { ...buildLoadedPackage(pkg, url), indexBytes, bundleEntries: entries };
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
