/**
 * N5：视频面板的取帧模式。
 *
 * 倍速高于 KEYFRAME_ONLY_SPEED 时不逐帧取，只取关键帧：帧号吸附到 GOP 首帧，只取这一帧自己的字节
 * 所在的页，不等整个 GOP。16× 时逐帧要每秒 100 帧 × 4 路，解码和带宽都跟不上；只出关键帧是
 * 每秒 8 帧 × 4 路。播放头照常按墙钟走（时间轴不漂移），面板上标「仅关键帧」。
 *
 * App 按播放状态与倍速切换；面板、帧 worker 的预取都只跟这个模块打交道。
 */
export const KEYFRAME_ONLY_SPEED = 4;

let keyframesOnly = false;
const listeners = new Set<(on: boolean) => void>();

export function isKeyframesOnly(): boolean {
  return keyframesOnly;
}

export function setKeyframesOnly(on: boolean): void {
  if (on === keyframesOnly) return;
  keyframesOnly = on;
  for (const fn of listeners) fn(on);
}

export function subscribeKeyframesOnly(fn: (on: boolean) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
