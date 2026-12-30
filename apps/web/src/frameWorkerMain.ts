import { openS3Session } from "./objectStore/sigv4";
import { installObjectStoreResolver } from "./objectStore/resolve";
/**
 * D2 增量 1：视频帧解码 Worker。
 *
 * Worker 持有独立的 wasm 包实例，负责视频轨的取数（video_frame / extradata / 帧表查询）；
 * 主线程面板查询（raw/plot/log/image 等结构量）不变。取数走 sparsePack（稀疏 GOP 拉取）
 * 与 cacheLayer（持久缓存，Cache API 按 origin 与主线程共享——同一 GOP 主线程缓存命中则零网络）。
 *
 * 稀疏模式：ensureGopForFrame 按需装载 GOP 页；稠密模式：整包装载（与旧行为等价，
 * 只是从主线程搬到了 worker）。视频 pack 由 worker 独占装载（主线程 lazy-packs 排除
 * video 轨），保证「无重复请求」不变量。
 *
 * 普通消息（Plot 的曲线查询）：稀疏模式下同样按块取——worker 里的 wasm 读到没装载的块就登记
 * 缺页，这里取回后重跑（见 numericSeries）；稠密模式仍由主线程整包转交（prep_series / sync_pack）。
 */
import { loadXvModule, type XvpPackage } from "./wasm";
import { VideoPagePool } from "./videoPagePool";
import { rangeStats, registerVideoPool, enableSparse, ensureFrameBytes, ensureGopForFrame, warmGop, ensureRanges, isKeyframesOnly, isSparseEnabled, isVideoPack, noteVideoPack, prefetchGops, coveredSpansForTrack, readPackBytes, registerBundleEntries, setKeyframesOnly, setPrefetchBudget, setPrefetchSpeed, SPARSE_BUDGET_DEFAULT, takeFetchFault, type BundleEntry, type Fault } from "./sparsePack";
import { errorText } from "./netError";
import { SeriesMemo } from "./seriesMemo";
import { gpsPage, type GpsRequest } from "./map/gpsDecode";
import { residentKey, startupCount, videoSpan } from "./videoSpan";
import { setRangeProgressHook } from "./rangeLoader";
import { onStoredRange, recordCachedRange } from "./cacheLayer";

onStoredRange((url, key) => {
  (self as unknown as Worker).postMessage({ cachedRange: { url, key } });
});

let pkg: XvpPackage | null = null;
let baseUrl = "";
// 取数进度转报主线程的播放头闸门（闸门在主线程：播放循环在那边）。节流到 200ms 一条，
// 别每读到一块数据就发一条消息
let lastProgressAt = 0;
setRangeProgressHook(() => {
  const now = performance.now();
  if (now - lastProgressAt < 200) return;
  lastProgressAt = now;
  (self as unknown as Worker).postMessage({ progress: true });
});
/** E3 预取状态（每轨一份：上次预取到的 GOP 起点） */
const prefetchState = new Map<number, { lastGopStart: number }>();
const latestVideoRead = new Map<number, number>();

function post(id: number, payload: Record<string, unknown>, transfer?: Transferable[]): void {
  (self as unknown as Worker).postMessage({ id, ...payload }, transfer ?? []);
}

// pack 去重（E1b）：worker 内在途去重表——同一 pack 并发缺页只发一次请求。
// 跨线程的 needPack/supplyPack 往返实测会互相卡死（主线程 supplyPack 高并发
// 装载 4 轨 pack 时，resync 的后续 rpc 全部停摆），故 worker 自取。
// 数据轨（非视频）的重复下载由 PlotPanel 走主线程 ensurePack 消除，两条路不重叠。
const packInflight = new Map<string, Promise<void>>();

// 曲线查询（numeric_series）：缺页时取回再重跑——wasm 记着断点，从停下的块继续；每轮必须有新页
// 装入，否则停（读失败 / 文件不在），把底层错误原样交回。同一查询在途共享、算完的按查询键记忆。
const seriesMemo = new SeriesMemo();
async function numericSeries(channelId: number, t0: number, t1: number, path: string, filter: string, maxBlocks: number): Promise<string> {
  const key = JSON.stringify([channelId, t0, t1, path, filter, maxBlocks]);
  return seriesMemo.run(key, async () => {
    for (;;) {
      try {
        return pkg!.numeric_series(channelId, t0, t1, path, filter, maxBlocks);
      } catch (err) {
        const faults = (typeof pkg!.take_faults_json === "function" ? JSON.parse(pkg!.take_faults_json()) : []) as Fault[];
        if (faults.length === 0 || (await ensureRanges(pkg!, baseUrl, faults)) === 0) throw err;
      }
    }
  });
}

function loadPackHere(path: string): Promise<void> {
  if (pkg!.has_pack(path)) return Promise.resolve();
  let pr = packInflight.get(path);
  if (!pr) {
    pr = (async () => {
      // 目录包整个文件读；单文件包按条目区间读
      const bytes = await readPackBytes(pkg!, baseUrl, path);
      if (!bytes) throw new Error(`pack 读取失败：${path}`);
      pkg!.add_pack(path, bytes);
    })().finally(() => {
      packInflight.delete(path);
    });
    packInflight.set(path, pr);
  }
  return pr;
}

self.onmessage = async (e: MessageEvent) => {
  const { id, op } = e.data as { id: number; op: string };
  try {
    switch (op) {
      case "cached_range":
        recordCachedRange(e.data.url, e.data.key);
        return;
      case "init": {
        const mod = await loadXvModule(e.data.compiled);
        pkg = new mod.XvpPackage(e.data.indexBytes as Uint8Array);
        baseUrl = e.data.baseUrl as string;
        if (e.data.s3) {
          openS3Session(baseUrl, e.data.s3);
          installObjectStoreResolver();
        }
        seriesMemo.clear();
        prefetchState.clear();
        latestVideoRead.clear();
        // 单文件包：条目表登记到 worker 里这份包实例上（取数按条目区间打）
        if (e.data.bundleEntries) registerBundleEntries(pkg, baseUrl, e.data.bundleEntries as BundleEntry[]);
        if (e.data.sparse) {
          enableSparse();
          registerVideoPool(pkg,VideoPagePool.create(e.data.videoPages), Number(e.data.sparseBudgetBytes) || SPARSE_BUDGET_DEFAULT);
          // 滑动窗口预算：主线程按 URL 覆盖 / 设备分档算好传进来
          pkg.set_sparse_budget(Number(e.data.sparseBudgetBytes) || SPARSE_BUDGET_DEFAULT);
          // N4：预取窗口的字节上限按视频轨数均分
          setPrefetchBudget(Number(e.data.videoTrackCount) || 4);
          // 普通消息按块取回（worker 里的曲线查询自己取页；视频 pack 的缺页登记了也无妨）
          if (typeof pkg.set_block_lazy === "function") pkg.set_block_lazy(true);
        }
        post(id, { ok: true });
        return;
      }
      case "warm_video":
        await warmGop(pkg!, baseUrl, e.data.frameIndex as number, !isSparseEnabled() || e.data.through == null ? undefined :
          videoSpan(pkg!, e.data.frameIndex).through(e.data.through));
        post(id, {ok:true});
        return;
      case "video_resident_key": {
        const packet = isSparseEnabled() && !isKeyframesOnly()
          ? residentKey(pkg!, e.data.trackId, e.data.frameIndex, e.data.withDeltas) : undefined;
        const transfer = packet ? [packet.bytes.buffer, ...(packet.deltas ?? []).map(p=>p.bytes.buffer)] : [];
        post(id, {ok:true, packet:packet && {...packet, exclusive:true}}, transfer);
        return;
      }
      case "video_frame":
      case "video_frame_batch":
      case "video_frame_packet":
      case "video_keyframe_packet": {
        const p = pkg!;
        latestVideoRead.set(e.data.trackId, id);
        const frameIndex = e.data.frameIndex as number; // 下标口径：全包统一帧表
        // N5：只取这一帧自己的页（高倍速只出关键帧；暂停态 seek 先出关键帧）。整包装载的模式下没有按页可取，照旧
        const alone = op === "video_keyframe_packet" && isSparseEnabled() && typeof p.video_frame_alone === "function";
        const span = !alone && isSparseEnabled() && typeof p.video_frame_alone === "function"
          ? videoSpan(p, frameIndex) : undefined;
        // Return a full batch as soon as its own pages are resident. A long
        // GOP on one high-bitrate camera must not block all other cameras.
        const batch = op === "video_frame_batch";
        const partial = batch && e.data.through == null
          ? span?.batch(e.data.count, p.frame_first(e.data.trackId) + p.frame_count(e.data.trackId)) : undefined;
        const startup = batch && span && e.data.startupThrough != null;
        const count = startup ? startupCount(p, span, frameIndex, e.data.count,
          p.frame_first(e.data.trackId) + p.frame_count(e.data.trackId), e.data.startupThrough,
          p.gop_first_frame(frameIndex) === frameIndex) : e.data.count;
        const prefix = batch && e.data.through != null
          ? span?.through(startup ? frameIndex + count - 1 : e.data.through) : partial;
        if (alone) {
          await ensureFrameBytes(p, baseUrl, frameIndex);
        } else if (isSparseEnabled()) {
          // 稀疏：先确保该帧所属 GOP 的页已装载（幂等，已装载时零网络）
          await ensureGopForFrame(p, baseUrl, frameIndex, false, prefix);
        } else {
          const loc = JSON.parse(p.gop_range_for_frame(frameIndex)) as { path: string };
          if (loc.path) noteVideoPack(loc.path);
          if (loc.path && !p.has_pack(loc.path)) {
            await loadPackHere(loc.path);
          }
        }
        const trackId = e.data.trackId as number;
        const read = (i: number) => {
          if (span) span.frame(i);
          return alone || span ? p.video_frame_alone(i) : p.video_frame(trackId, i);
        };
        let bytes: Uint8Array;
        try {
          bytes = read(frameIndex);
        } catch (err) {
          // 页没装进来：把取数那一步的真实原因交回给面板（HTTP 状态、断网），而不是 wasm 的「页未装载」
          const cause = takeFetchFault();
          throw cause ? new Error(cause) : err;
        }
        // E3 预取：同轨向前看 2 个 GOP（不阻塞本次取数；只出关键帧的模式下预取的也只是关键帧）。
        // 暂停态「先出关键帧」的那一次取数不预取：接下来马上要补全这个 GOP，预取会跟它抢带宽
        if (pkg === p && latestVideoRead.get(trackId) === id && (!prefix || partial) &&
            (op !== "video_keyframe_packet" || isKeyframesOnly())) {
          const first = p.frame_first(trackId);
          const last = first + p.frame_count(trackId) - 1;
          const state = prefetchState.get(trackId) ?? { lastGopStart: 0 };
          const direction: 1 | -1 = state.lastGopStart === 0 || frameIndex >= state.lastGopStart ? 1 : -1;
          const advance = () => {
            if (pkg === p && latestVideoRead.get(trackId) === id)
              prefetchGops(p, baseUrl, frameIndex, first, last, direction, state);
          };
          if (partial) void warmGop(p, baseUrl, frameIndex).then(advance).catch(() => {});
          else advance();
          prefetchState.set(trackId, state);
        }
        if (op === "video_frame_batch") {
          // One sparse lookup and transfer for a seek or wall playback. Bound the
          // extra copies and let the caller request another prefix if needed.
          const packets = [{ bytes, exclusive:true, isKey: p.frame_is_keyframe(frameIndex), pts: p.frame_pts(frameIndex) }];
          let total = bytes.length;
          const gop = p.gop_first_frame(frameIndex);
          const limit = Math.min(p.frame_first(trackId) + p.frame_count(trackId), frameIndex + Math.min(count, 16));
          for (let i = frameIndex + 1; i < limit && total < 2 * 1024 * 1024; i++) {
            if (p.gop_first_frame(i) !== gop) break;
            const data = read(i);
            total += data.length;
            packets.push({ bytes: data, exclusive:true, isKey: p.frame_is_keyframe(i), pts: p.frame_pts(i) });
          }
          post(id, { ok: true, packets }, packets.map(packet => packet.bytes.buffer));
          return;
        }
        if (op !== "video_frame") {
          post(
            id,
            {
              ok: true,
              bytes,
              isKey: p.frame_is_keyframe(frameIndex),
              pts: p.frame_pts(frameIndex),
            },
            [bytes.buffer],
          );
        } else {
          post(id, { ok: true, bytes }, [bytes.buffer]);
        }
        return;
      }
      case "set_speed":
        // N4：预取窗口按媒体时间算（4 秒 × 倍速，夹在 4–20 秒）
        setPrefetchSpeed(Number(e.data.speed) || 1);
        post(id, { ok: true });
        return;
      case "set_keyframes_only":
        // N5：高倍速只出关键帧（预取跟着只预取关键帧所在的页）
        setKeyframesOnly(Boolean(e.data.on));
        post(id, { ok: true });
        return;
      case "video_extradata": {
        const bytes = pkg!.video_extradata(e.data.trackId as number);
        post(id, { ok: true, bytes }, [bytes.buffer]);
        return;
      }
      case "frame_is_keyframe":
        post(id, { ok: true, value: pkg!.frame_is_keyframe(e.data.frameIndex as number) });
        return;
      case "frame_pts":
        post(id, { ok: true, value: pkg!.frame_pts(e.data.frameIndex as number) });
        return;
      case "gop_first_frame":
        post(id, { ok: true, value: pkg!.gop_first_frame(e.data.frameIndex as number) });
        return;
      case "covered_spans": {
        // E6：worker 侧视频包的已装载 GOP 时间段
        post(id, { ok: true, spans: coveredSpansForTrack(pkg!, e.data.trackId as number) });
        return;
      }
      case "range_stats":
        post(id, {ok:true,value:rangeStats()});
        return;
      case "pack_stats": {
        // E1 诊断：worker 视频包的常驻内存（稀疏/稠密同口径）
        const packPaths = JSON.parse(pkg!.pack_paths_json()) as string[];
        const packs = packPaths.map((p) => {
          const resident = pkg!.pack_resident_bytes(p);
          const info = JSON.parse(pkg!.sparse_pack_info(p)) as { totalLen: number };
          return { path: p, resident, sparse: info.totalLen > 0, total: info.totalLen || resident, video: isVideoPack(p) };
        });
        const sparsePacks = packs.filter((p) => p.sparse);
        const dense = packs.filter((p) => !p.sparse);
        const videoSparse = sparsePacks.filter((p) => p.video);
        const blockSparse = sparsePacks.filter((p) => !p.video);
        post(id, {
          ok: true,
          value: {
            packs,
            resident: sparsePacks.reduce((a, b) => a + b.resident, 0),
            total: sparsePacks.reduce((a, b) => a + b.total, 0),
            denseBytes: dense.reduce((a, b) => a + b.resident, 0),
            // 视频页 / 按块取回的页分账（量测用：按块取数后 resident 不再只含视频）
            videoResident: videoSparse.reduce((a, b) => a + b.resident, 0),
            videoTotal: videoSparse.reduce((a, b) => a + b.total, 0),
            videoDenseBytes: dense.filter((p) => p.video).reduce((a, b) => a + b.resident, 0),
            blockResident: blockSparse.reduce((a, b) => a + b.resident, 0),
            // 滑动窗口：预算与累计回收量
            budget: JSON.parse(pkg!.sparse_budget_stats() as string) as { used: number; budget: number; evictedBytes: number; evictedPages: number },
          },
        });
        return;
      }
      case "missing_pages":
        post(id, { ok: true, value: pkg!.missing_pages(e.data.path as string, e.data.offset as number, e.data.len as number) });
        return;
      case "gop_range_for_frame":
        post(id, { ok: true, value: pkg!.gop_range_for_frame(e.data.frameIndex as number) });
        return;
      // D2 增量 2：结构量查询进 worker——Plot 的 numeric_series 在 worker 侧执行
      case "prep_series":
        {
          const paths = JSON.parse(pkg!.pack_paths_for_channels!(Uint16Array.from([e.data.channelId as number]))) as string[];
          // 按块懒加载：不整包转交，缺的页由下面的 numeric_series 自己取
          const missing = pkg!.block_lazy ? [] : paths.filter((p) => !pkg!.has_pack(p));
          post(id, { ok: true, missing });
          return;
        }
      case "sync_pack":
        pkg!.add_pack(e.data.path as string, new Uint8Array(e.data.bytes as ArrayBuffer));
        post(id, { ok: true });
        return;
      case "gps_page": {
        // 原始消息与 base64 只留在读取线程。自定义 ROS 路径沿用曲线解码和缺页恢复。
        const value = await gpsPage(e.data.request as GpsRequest, async (method, [channel, lo, hi, path, arg]) => {
          if (method === "numeric_series") return numericSeries(channel, lo, hi, path, String(arg), 0);
          for (;;) {
            try {
              return pkg!.query_messages!(channel, lo, hi, path, Number(arg));
            } catch (err) {
              const faults = JSON.parse(pkg!.take_faults_json?.() ?? "[]") as Fault[];
              if (!faults.length || !(await ensureRanges(pkg!, baseUrl, faults))) throw err;
            }
          }
        });
        post(id, { ok: true, value });
        return;
      }
      case "numeric_series":
        {
          const json = await numericSeries(
            e.data.channelId as number,
            e.data.t0 as number,
            e.data.t1 as number,
            e.data.path as string,
            e.data.filter as string,
            Number(e.data.maxBlocks) || 0,
          );
          post(id, { ok: true, json });
          return;
        }
      default:
        post(id, { ok: false, error: `unknown op: ${op}` });
    }
  } catch (err) {
    // 交回 message（不是 String(err)）：主线程会再包一层 Error，叠上前缀就成「Error: Error: …」
    post(id, { ok: false, error: errorText(err).slice(0, 300) });
  }
};
