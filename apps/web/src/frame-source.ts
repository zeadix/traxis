import { parseS3Url } from "./objectStore/sigv4";
/**
 * 帧数据源抽象：Web（wasm 包）与桌面（Tauri invoke）双实现。
 * VideoPanel 只面向此接口，双端复用同一解码/渲染逻辑。
 */
import { t } from "./i18n";
import { compiledReader, type XvpPackage } from "./wasm";
import type { PackageInfo } from "./loader";
import { registerVideoPool, ensureFrameBytes, ensureGopForFrame, isSparseEnabled, prefetchGops, readBundleEntry, setKeyframesOnly, setPrefetchSpeed, sparseBudgetBytes, SPARSE_BUDGET_DEFAULT, type BundleEntry } from "./sparsePack";
import { cachedBytes, onStoredRange, recordCachedRange } from "./cacheLayer";
import { xFetch } from "./xfetch";
import { isDesktop } from "./tauri-bridge";
import { playbackGate } from "./playbackGate";

export interface VideoFramePacket {
  /** Single-use transferable bytes. Never set on cached or coalesced reads. */
  exclusive?: true;
  bytes: Uint8Array;
  isKey: boolean;
  pts: number;
}

export type ResidentKey = VideoFramePacket & { deltas?: VideoFramePacket[] };

export interface FrameSource {
  video_frame(trackId: number, frameIndex: number): Promise<Uint8Array>;
  video_extradata(trackId: number): Promise<Uint8Array>;
  frame_is_keyframe(trackId: number, frameIndex: number): Promise<boolean>;
  frame_pts(trackId: number, frameIndex: number): Promise<number>;
  gop_first_frame(trackId: number, frameIndex: number): Promise<number>;
  /** Up to 16 packets from one GOP. On resume, the worker can return one
   * usable delta immediately or extend within already requested pages. */
  video_frame_batch?(trackId: number, frameIndex: number, count: number, through?: number, startupThrough?: number): Promise<VideoFramePacket[]>;
  residentKey?(trackId: number, frameIndex: number, withDeltas?: boolean): Promise<ResidentKey | undefined>;
  /** Fill one original GOP or a bounded prefix without displacing active playback or cloning its packets. */
  warmVideo?(frameIndex: number, through?: number): Promise<void>;
  video_frame_packet?(trackId: number, frameIndex: number): Promise<VideoFramePacket>;
  /**
   * N5：只取这一帧自己的字节所在的页（不等整个 GOP）——高倍速只出关键帧、暂停态 seek 先出关键帧。
   * worker 与主线程帧源提供；没有这个方法的环境（如旧产物）面板走整 GOP
   */
  keyframe_packet?(trackId: number, frameIndex: number): Promise<VideoFramePacket>;
  /** N5：高倍速只取关键帧（预取也只预取关键帧） */
  setKeyframesOnly?(on: boolean): void;
  /** N4：预取窗口按倍速算（4 秒 × 倍速，夹在 4–20 秒） */
  setSpeed?(speed: number): void;
  /** D2 worker 实现提供：E6 缓冲前沿（worker 侧视频包的已装载时间段） */
  coveredSpans?(trackId: number): Promise<{ startNs: number; endNs: number }[]>;
  /** D2 worker 实现提供：诊断/E2E 的 worker 侧查询（missing_pages / gop_range_for_frame / pack_stats） */
  workerRpc?(op: string, payload?: unknown): Promise<unknown>;
  /** D2 增量 2：主线程 pack 字节转交 worker（仅 WorkerFrameSource 实现） */
  syncPack?(path: string, bytes: Uint8Array): Promise<void>;
  /** 释放底层资源（worker 终止）；主线程实现为空操作 */
  dispose?(): void;
}

/** Web：wasm 包（同步 API 包装为 Promise）。 */
export class WasmFrameSource implements FrameSource {
  constructor(private pkg: XvpPackage, private baseUrl = "") {
    // 主线程帧源：滑动窗口预算在本实例上生效（worker 帧源由 init 消息传入）
    if (isSparseEnabled() && typeof pkg.set_sparse_budget === "function") pkg.set_sparse_budget(sparseBudgetBytes());
  }


  /** E3 预取状态（每轨一个：上次预取到的 GOP 起点，判断方向反转与去重） */
  private prefetchState = new Map<number, { lastGopStart: number }>();

  async video_frame(trackId: number, frameIndex: number): Promise<Uint8Array> {
    if (isSparseEnabled()) {
      await ensureGopForFrame(this.pkg, this.baseUrl, frameIndex);
      // E3 预取：同轨向前看 2 个 GOP（不阻塞解码）；方向由帧号变化推断
      const first = this.pkg.frame_first(trackId);
      const last = first + this.pkg.frame_count(trackId) - 1;
      const state = this.prefetchState.get(trackId) ?? { lastGopStart: 0 };
      const direction: 1 | -1 = state.lastGopStart === 0 || frameIndex >= state.lastGopStart ? 1 : -1;
      prefetchGops(this.pkg, this.baseUrl, frameIndex, first, last, direction, state);
      this.prefetchState.set(trackId, state);
    }
    return this.pkg.video_frame(trackId, frameIndex);
  }
  async keyframe_packet(trackId: number, frameIndex: number): Promise<VideoFramePacket> {
    if (isSparseEnabled()) await ensureFrameBytes(this.pkg, this.baseUrl, frameIndex);
    else if (typeof this.pkg.video_frame_alone !== "function") return this.video_frame_packet(trackId, frameIndex);
    const bytes = this.pkg.video_frame_alone(frameIndex);
    return { bytes, isKey: this.pkg.frame_is_keyframe(frameIndex), pts: this.pkg.frame_pts(frameIndex) };
  }
  setKeyframesOnly(on: boolean): void {
    setKeyframesOnly(on);
  }
  setSpeed(speed: number): void {
    setPrefetchSpeed(speed);
  }
  async video_extradata(trackId: number): Promise<Uint8Array> {
    return this.pkg.video_extradata(trackId);
  }
  async frame_is_keyframe(_trackId: number, frameIndex: number): Promise<boolean> {
    // 下标口径：全包统一帧表（frame_first(trackId) + 每轨下标 == 全包下标），
    // 调用方传入的已是全包下标（seek_video 与播放推进都按全包帧号走）
    return this.pkg.frame_is_keyframe(frameIndex);
  }
  async frame_pts(_trackId: number, frameIndex: number): Promise<number> {
    return this.pkg.frame_pts(frameIndex);
  }
  async gop_first_frame(_trackId: number, frameIndex: number): Promise<number> {
    return this.pkg.gop_first_frame(frameIndex);
  }
  async video_frame_packet(trackId: number, frameIndex: number): Promise<VideoFramePacket> {
    const bytes = await this.video_frame(trackId, frameIndex);
    return {
      bytes,
      isKey: this.pkg.frame_is_keyframe(frameIndex),
      pts: this.pkg.frame_pts(frameIndex),
    };
  }
}

/**
 * D2：Worker 版帧数据源——wasm 与视频 pack 都在 worker 里，主线程只收结果。
 * 视频 pack 由 worker 独占装载（主线程 lazy-packs 排除 video 轨 → 无重复请求）。
 */
/** worker 初始化的上限（含脚本与 wasm 装载） */
const INIT_TIMEOUT_MS = 15_000;

export class WorkerFrameSource implements FrameSource {
  private worker: Worker;
  private stopCacheHints: () => void;
  private closed?: Error;
  private videoTrackCount = 4;
  private videoPages?: unknown;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: unknown) => void }>();

  constructor(
    private baseUrl: string,
    info: PackageInfo,
    private sparse: boolean,
    /** 稀疏页预算（字节），随 init 传给 worker（worker 里读不到页面的查询串） */
    private budgetBytes: number = SPARSE_BUDGET_DEFAULT,
    /** 单文件包的条目表（worker 里那份包实例按它把 pack 路径换成条目区间） */
    private bundleEntries?: BundleEntry[],
  ) {
    // N4：预取窗口的字节上限按视频轨数均分，随 init 传给 worker
    this.videoTrackCount = info.videoTracks.length;
    if (sparse) this.videoPages = info.videoPages;
    this.worker = new Worker(new URL("./frameWorkerMain.ts", import.meta.url), { type: "module" });
    this.stopCacheHints = onStoredRange((url, key) => {
      if (url === baseUrl || url.startsWith(baseUrl + "/"))
        this.worker.postMessage({op:"cached_range", url, key});
    });
    this.worker.onmessage = (e: MessageEvent) => {
      const data = e.data as { id?: number; ok?: boolean; error?: string; progress?: boolean;
        cachedRange?: { url: string; key: string } };
      if (data.cachedRange) {
        recordCachedRange(data.cachedRange.url, data.cachedRange.key);
        return;
      }
      // 帧数据的进度（没有 id）：转给播放头闸门
      if (data.progress) {
        playbackGate.noteBytes();
        return;
      }
      const p = this.pending.get(data.id!);
      if (!p) return;
      this.pending.delete(data.id!);
      if (data.ok) p.resolve(e.data as Record<string, unknown>);
      else p.reject(new Error(data.error ?? t("worker.error")));
    };
    this.worker.onerror = (e) => this.shutdown(new Error(t("worker.crash", { message: e.message })));
    this.worker.onmessageerror = () => this.shutdown(new Error(t("worker.error")));
  }

  private shutdown(reason: Error): void {
    if (this.closed) return;
    this.closed = reason;
    this.stopCacheHints();
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.onmessageerror = null;
    this.worker.terminate();
    for (const request of this.pending.values()) request.reject(reason);
    this.pending.clear();
    this.packets.clear();
  }

  /**
   * 装载 wasm 并用索引初始化 worker 内的包实例。
   * 首次使用主线程转交的索引。再次创建帧源时，单文件包按原有条目、版本读取。
   */
  async ready(indexBytes?: Uint8Array): Promise<void> {
    if (this.closed) throw this.closed;
    let bytes = indexBytes;
    if (!bytes?.byteLength && this.bundleEntries) {
      const index = this.bundleEntries.find(e => e.name === "index.bin");
      if (!index) throw new Error("Missing bundle index.bin");
      bytes = await readBundleEntry(this.baseUrl, index);
    } else if (!bytes?.byteLength) {
      const indexResp =
        (await cachedBytes(`${this.baseUrl}/index.bin`)) ?? (await xFetch(`${this.baseUrl}/index.bin`));
      if (!indexResp.ok) throw new Error(t("worker.indexFailed", { status: indexResp.status }));
      bytes = new Uint8Array(await indexResp.arrayBuffer());
    }
    // 转交要求视图独占缓冲区（调用方给的可能是大缓冲区里的一段）
    const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
    // 超时同样算初始化失败：worker 脚本的加载被中止时既不触发 onerror 也没有回包，
    // 不设上限的话打开会一直停在「加载中」
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(t("worker.initTimeout"))), INIT_TIMEOUT_MS);
    });
    try {
      const init = { baseUrl: this.baseUrl, s3: parseS3Url(this.baseUrl), sparse: this.sparse,
        sparseBudgetBytes: this.budgetBytes, indexBytes: own, bundleEntries: this.bundleEntries,
        videoTrackCount: this.videoTrackCount, videoPages: this.videoPages };
      const compiled = compiledReader();
      const ready = this.rpc("init", {...init, compiled}, [own.buffer]).catch(error => {
        // Some webviews disallow cloning WebAssembly.Module. A failed
        // postMessage leaves ownership of the index with the sender.
        if (!compiled || error?.name !== "DataCloneError" || !own.byteLength) throw error;
        return this.rpc("init", init, [own.buffer]);
      });
      await Promise.race([ready, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private rpc(op: string, payload: Record<string, unknown> = {}, transfer: Transferable[] = []): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(this.closed);
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({ id, op, ...payload }, transfer);
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async video_frame(trackId: number, frameIndex: number): Promise<Uint8Array> {
    const r = await this.rpc("video_frame", { trackId, frameIndex });
    return r.bytes as Uint8Array;
  }
  async warmVideo(frameIndex: number, through?: number): Promise<void> {
    await this.rpc("warm_video", {frameIndex, through});
  }
  async video_frame_batch(trackId: number, frameIndex: number, count: number, through?: number, startupThrough?: number): Promise<VideoFramePacket[]> {
    const r = await this.rpc("video_frame_batch", { trackId, frameIndex, count, through, startupThrough });
    return r.packets as VideoFramePacket[];
  }
  async residentKey(trackId: number, frameIndex: number, withDeltas = false) {
    const r = await this.rpc("video_resident_key", {trackId, frameIndex, withDeltas});
    return r.packet as ResidentKey | undefined;
  }
  private packets = new Map<string, Promise<VideoFramePacket>>();
  video_frame_packet(trackId: number, frameIndex: number): Promise<VideoFramePacket> {
    if (this.closed) return Promise.reject(this.closed);
    const key = trackId + "/" + frameIndex;
    const cached = this.packets.get(key);
    if (cached) return cached;
    const request = this.rpc("video_frame_packet", { trackId, frameIndex }).then(r => ({
      bytes: r.bytes as Uint8Array,
      isKey: r.isKey as boolean,
      pts: r.pts as number,
    })).finally(() => this.packets.delete(key));
    this.packets.set(key, request);
    return request;
  }
  async keyframe_packet(trackId: number, frameIndex: number): Promise<VideoFramePacket> {
    const r = await this.rpc("video_keyframe_packet", { trackId, frameIndex });
    return { bytes: r.bytes as Uint8Array, isKey: r.isKey as boolean, pts: r.pts as number };
  }
  setKeyframesOnly(on: boolean): void {
    void this.rpc("set_keyframes_only", { on }).catch(() => {});
  }
  setSpeed(speed: number): void {
    void this.rpc("set_speed", { speed }).catch(() => {});
  }
  async video_extradata(trackId: number): Promise<Uint8Array> {
    const r = await this.rpc("video_extradata", { trackId });
    return r.bytes as Uint8Array;
  }
  async frame_is_keyframe(_trackId: number, frameIndex: number): Promise<boolean> {
    const r = await this.rpc("frame_is_keyframe", { frameIndex });
    return r.value as boolean;
  }
  async frame_pts(_trackId: number, frameIndex: number): Promise<number> {
    const r = await this.rpc("frame_pts", { frameIndex });
    return r.value as number;
  }
  async gop_first_frame(_trackId: number, frameIndex: number): Promise<number> {
    const r = await this.rpc("gop_first_frame", { frameIndex });
    return r.value as number;
  }
  async coveredSpans(trackId: number): Promise<{ startNs: number; endNs: number }[]> {
    const r = await this.rpc("covered_spans", { trackId });
    return r.spans as { startNs: number; endNs: number }[];
  }
  async workerRpc(op: string, payload?: unknown): Promise<unknown> {
    const r = await this.rpc(op, (payload as Record<string, unknown>) ?? {});
    return r.value !== undefined ? r.value : r;
  }
  /** D2 增量 2：把主线程装载的 pack 字节转交给 worker（transfer 零拷贝）。 */
  async syncPack(path: string, bytes: Uint8Array): Promise<void> {
    await this.rpc("sync_pack", { path, bytes }, [bytes.buffer]);
  }
  dispose(): void {
    this.shutdown(new DOMException("Frame source disposed", "AbortError"));
  }
}

/**
 * 帧数据源工厂：优先 worker（D2），`?worker=0` 或无视频轨或环境不支持时回退主线程。
 * worker 初始化失败（含 wasm 装载问题）同样回退——回放功能不因 worker 而不可用。
 */
export async function createFrameSource(
  pkg: XvpPackage,
  baseUrl: string,
  info: PackageInfo,
  /** 索引字节、单文件包条目表（见 WorkerFrameSource.ready） */
  bundle: { indexBytes?: Uint8Array; bundleEntries?: BundleEntry[] } | undefined,
  /** 这个包按不按块取数：由打开它的地方决定（远程包默认按块取，?sparse=0 关闭；本地源整包） */
  sparse: boolean,
): Promise<FrameSource> {
  // 稀疏页预算对主线程包同样生效：按块懒加载的普通消息轨的页在主线程（有 worker 时这里是它们唯一的一份）
  if (sparse && typeof pkg.set_sparse_budget === "function") pkg.set_sparse_budget(sparseBudgetBytes());
  // G1：桌面端强制主线程——Worker 里没有 window.__TAURI_INTERNALS__，invoke 不可用
  const q = new URLSearchParams(location.search);
  // The directory resolver owns FileSystemHandles on the main thread.
  const wantWorker = !bundle?.bundleEntries?.[0]?.resource?.whole && q.get("worker") !== "0" && !isDesktop() && !baseUrl.startsWith("local:") && info.videoTracks.length > 0 && typeof Worker !== "undefined";
  // The WASM package already owns the parsed index. Drop the extra bytes even
  // without a worker, and never leave a detached buffer on a reused package.
  const indexBytes = bundle?.indexBytes;
  if (bundle && indexBytes) delete bundle.indexBytes;
  if (wantWorker) {
    let src: WorkerFrameSource | null = null;
    try {
      src = new WorkerFrameSource(baseUrl, info, sparse, sparseBudgetBytes(), bundle?.bundleEntries);
      await src.ready(indexBytes);
      return src;
    } catch (e) {
      src?.dispose(); // 超时的那个可能还活着，别留一个占着内存的
      console.warn("[frame-worker] 回退主线程：", String(e).slice(0, 140));
    }
  }
  if (sparse && info.videoPages) {
    try {
      const { VideoPagePool } = await import("./videoPagePool");
      registerVideoPool(pkg,VideoPagePool.create(info.videoPages));
    } catch { /* An optional optimization cannot prevent ordinary playback. */ }
  }
  return new WasmFrameSource(pkg, baseUrl);
}


