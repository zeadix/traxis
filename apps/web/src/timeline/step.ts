/**
 * 步进对齐到帧表（W6）：← / → 落在真实的帧时间戳上，而不是按「帧间隔的中位数」等步长走。
 * 帧间隔抖动大的录制里，等步长会在同一帧上停几次、或一次跨过两帧。
 * 纯函数，step.test.mts 在 node 里直接测。
 */

/** 帧时间戳（纳秒，升序；重复的时间戳当作同一帧） */
export type FrameTable = ArrayLike<number>;

/** 第一个大于 t 的帧下标；都比 t 小就返回表长 */
function upperIndex(frames: FrameTable, t: number): number {
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid] > t) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * 「正好落在帧上」的容差。时间戳是纪元纳秒（~1e18，超过 2^53），JS 数字在这个量级只能分辨 256 纳秒，
 * 减 1 纳秒等于没减——从某一帧往后退会原地不动。按表的时间量级取：至少 1 微秒，最多不到一帧间隔的千分之一。
 */
function onFrameTolerance(frames: FrameTable): number {
  const first = frames[0] ?? 0;
  const ulp = Number.isFinite(first) ? 2 ** (Math.floor(Math.log2(Math.abs(first) || 1)) - 52) : 1;
  return Math.max(ulp * 4, 1e3);
}

/**
 * 从 currentNs 沿 dir 数 count 帧，返回目标时刻（纳秒）。
 * 正好落在帧上 → 从相邻那一帧数起；落在两帧之间 → 先到该方向上的下一帧。
 * 已经是最前 / 最后一帧时夹在 startNs / endNs 上。表是空的返回 null（调用方按固定步长走）。
 */
export function stepFrames(frames: FrameTable | null | undefined, currentNs: number, dir: 1 | -1, count: number, startNs: number, endNs: number): number | null {
  if (!frames || frames.length === 0) return null;
  const n = Math.max(1, Math.floor(count));
  const eps = onFrameTolerance(frames);
  if (dir === 1) {
    const i = upperIndex(frames, currentNs + eps);
    if (i >= frames.length) return endNs;
    return frames[Math.min(i + n - 1, frames.length - 1)];
  }
  const i = upperIndex(frames, currentNs - eps) - 1; // 最后一个小于 current 的帧
  if (i < 0) return startNs;
  return frames[Math.max(i - (n - 1), 0)];
}

// A late display callback can cross a second exposure by a few milliseconds.
// Keep the first due sample for this refresh only. Return the exact remainder
// on the next advancing tick, never accumulate a slower playback rate.
export class ExposurePacer {
  private carryNs = 0;
  reset() { this.carryNs = 0; }

  advance(frames: FrameTable, from: number, to: number, boundary: number, alignedNs?: number, waitingForSibling = false) {
    if (this.carryNs) {
      const next = to + this.carryNs;
      this.reset();
      return next;
    }
    if (alignedNs === undefined || to >= boundary || (!waitingForSibling && to - from < 20e6)) return to;
    const i = upperIndex(frames, from);
    if (i === 0 || frames[i-1] !== alignedNs || i >= frames.length) return to;
    // The last one or two decoders can complete between display callbacks.
    // Keep the current exposure only when barely crossing the next sample.
    // Return the entire carry on the next tick even if still waiting.
    const span = frames[i] - alignedNs;
    if (waitingForSibling && span >= 30e6 && span <= 41e6 && to >= frames[i]) {
      const until = Math.max(from, frames[i] - onFrameTolerance(frames));
      if (to - until <= 12e6) {
        this.carryNs = to - until;
        return until;
      }
    }
    if (i+1 >= frames.length || to - from < 20e6) return to;
    const first = frames[i], second = frames[i+1];
    const period = second - first;
    if (period < 20e6 || period > 41e6 || to < second) return to;
    const limit = second - onFrameTolerance(frames);
    if (to - limit > 16e6) return to;
    this.carryNs = to - limit;
    return limit;
  }
}

// The last indexed PTS is the start of a picture, not its end. Only infer
// a display interval for a regular high-rate tail ending exactly at the
// recording boundary. The sensor clock remains clamped to actual samples.
export function finalExposureNs(frames: FrameTable | null, end: number) {
  if (!frames || frames.length < 5 || frames[frames.length-1] !== end) return 0;
  const first = frames.length - 5;
  const period = (end - frames[first]) / 4;
  if (period < 16e6 || period > 41e6) return 0;
  for (let i=first+1; i<frames.length; ++i) {
    if (Math.abs(frames[i]-frames[i-1]-period)>2000) return 0;
  }
  return period;
}
