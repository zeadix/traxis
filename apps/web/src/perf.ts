/**
 * 轻量性能诊断：长帧（>120ms）时自动把「最近 2 秒内的热点」打印到控制台。
 *
 * 目的：立体/视频解码等路径在不同机器上差异很大，与其猜，不如让现场直接把
 * 慢在哪一段报出来。开销可忽略（只在热点路径记录起止时间，环形缓冲）。
 *
 * 输出示例：
 *   [traxis] 长帧 342ms · 热点: 视频解码 298ms×4, 3D 场景重建 22ms×2
 */

interface Sample {
  name: string;
  ms: number;
  at: number;
}

const ring: Sample[] = [];
const RING_MAX = 400;
let installed = false;
let lastFrameAt = 0;
/** 长帧阈值（ms） */
const LONG_FRAME_MS = 120;

function push(name: string, ms: number): void {
  ring.push({ name, ms, at: performance.now() });
  if (ring.length > RING_MAX) ring.shift();
}

// The browser replay probe opts in before the app loads. Normal sessions keep
// no frame history and do not allocate a timer or PerformanceEntry per call.
export const replayTiming = (globalThis as {
  __xvReplayTiming?: (stage: string, elapsedMs: number) => void;
}).__xvReplayTiming;

/** 记录一次同步操作的耗时。 */
export function prof<T>(name: string, fn: () => T): T {
  if (!installed && !replayTiming) return fn();
  const t0 = performance.now();
  try {
    return fn();
  } finally {
    const ms = performance.now() - t0;
    replayTiming?.(name, ms);
    if (installed && ms >= 4) push(name, ms);
  }
}

/** 记录一次异步操作的耗时。 */
export async function profAsync<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (!installed) return fn();
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    const ms = performance.now() - t0;
    if (ms >= 4) push(name, ms);
  }
}

/** 最近热点样本（诊断用）。 */
export function profRing(): Sample[] {
  return ring;
}

/** 安装长帧监测（App 启动时调用一次；?perf=1 或本地调试时启用）。 */
export function installPerfWatch(enable: boolean): void {
  if (installed || !enable || typeof window === "undefined") return;
  installed = true;
  lastFrameAt = performance.now();

  const tick = (now: number) => {
    const gap = now - lastFrameAt;
    lastFrameAt = now;
    if (gap >= LONG_FRAME_MS) {
      // 汇总最近 2 秒内的热点
      const since = now - 2000;
      const agg = new Map<string, { ms: number; n: number }>();
      for (const s of ring) {
        if (s.at < since) continue;
        const a = agg.get(s.name) ?? { ms: 0, n: 0 };
        a.ms += s.ms;
        a.n += 1;
        agg.set(s.name, a);
      }
      const top = [...agg.entries()]
        .sort((a, b) => b[1].ms - a[1].ms)
        .slice(0, 4)
        .map(([name, a]) => `${name} ${Math.round(a.ms)}ms×${a.n}`);
      console.warn(`[traxis] 长帧 ${Math.round(gap)}ms · 热点: ${top.length ? top.join(", ") : "未归因（可能是视频解码/GC/GPU 提交）"}`);
      ring.length = 0;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
