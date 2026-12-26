/**
 * 播放头（playhead）高频时间源。
 *
 * 背景：播放时按 rAF 以 60fps 推进时间。若每帧都 setState，整棵面板树
 * 会被重渲染 60 次/秒——数据侧（视频/图像/场景）本来只有 ~10fps，纯属空转，
 * 还会触发 React 的"嵌套被动更新"告警。
 *
 * 因此拆成两条路：
 * - 平滑显示（时间轴游标、时间标签）：直接读本 store，canvas/文本直绘，
 *   不经过 React 渲染。
 * - 数据订阅（各面板的 timeNs）：App 按数据帧率（~10fps）提交 React state。
 */

type Listener = (t: number) => void;

const listeners = new Set<Listener>();
let current = 0;
let generation = 0;
export interface LoopWindow {
  startNs: number;
  endNs: number;
  wrapped: boolean;
}
let loop: LoopWindow | undefined;
/** Only the playback clock can declare a natural wrap. Never infer it from a backward seek. */
export function playheadLoop() { return loop; }
export function seekGeneration() { return generation; }

/** 写入当前播放头（ns）。播放循环每帧调用，seek/暂停时也会写。 */
export function setPlayheadValue(t: number, seek = false, window?: LoopWindow): void {
  loop = seek ? undefined : window;
  // Forward seeks can be only one frame apart. Never infer them from a gap threshold.
  if (seek || t < current) generation++;
  current = t;
  for (const fn of listeners) fn(t);
}

export function getPlayheadValue(): number {
  return current;
}

/** 订阅播放头变化（高频，回调里请只做直绘，不要 setState）。 */
export function subscribePlayhead(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
