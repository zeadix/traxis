/**
 * 时间轴的纯计算：可见范围（缩放、平移）、刻度档位与标签、循环区间。
 * 不碰界面，e2e 在页面里直接导入核对。
 *
 * 时间一律用纳秒（与包里的时间一致）。范围用 { a, b }，a < b，a 是较早的时刻。
 */

export interface TimeRange {
  a: number;
  b: number;
}

/** 可见范围最短 100ms：再短的话一个像素不到 100µs，没有意义。 */
export const MIN_VIEW_NS = 1e8;
/** 相邻两根带标签的主刻度至少隔这么多像素，标签才不会叠。 */
export const MIN_TICK_PX = 80;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** 把可见范围限制在整段之内：长度在 [最短, 整段]，位置不越界。 */
export function clampView(view: TimeRange, full: TimeRange): TimeRange {
  const total = full.b - full.a;
  const span = clamp(view.b - view.a, Math.min(MIN_VIEW_NS, total), total);
  const a = clamp(view.a, full.a, full.b - span);
  return { a, b: a + span };
}

/**
 * 缩放：保持 anchor 处的时刻在缩放前后对应同一个位置。
 * factor > 1 放大（看得更短的一段），< 1 缩小。
 */
export function zoomView(view: TimeRange, anchor: number, factor: number, full: TimeRange): TimeRange {
  const span = (view.b - view.a) / factor;
  const ratio = (anchor - view.a) / (view.b - view.a);
  return clampView({ a: anchor - span * ratio, b: anchor + span * (1 - ratio) }, full);
}

/** 平移：整段可见时平移没有效果（范围会被夹回去）。 */
export function panView(view: TimeRange, deltaNs: number, full: TimeRange): TimeRange {
  return clampView({ a: view.a + deltaNs, b: view.b + deltaNs }, full);
}

/** 触摸板/滚轮的一格折算成缩放倍数：向下滚（deltaY > 0）缩小。 */
export function wheelZoomFactor(deltaY: number): number {
  return Math.exp(-deltaY * 0.0025);
}

/** 时刻 → 画布横坐标（像素）。 */
export function xOfTime(t: number, view: TimeRange, widthPx: number): number {
  return ((t - view.a) / (view.b - view.a)) * widthPx;
}

/** 画布横坐标 → 时刻。 */
export function timeAtX(x: number, view: TimeRange, widthPx: number): number {
  return view.a + (x / widthPx) * (view.b - view.a);
}

/** 是否处于放大状态（可见范围比整段短 1ms 以上）。 */
export function isZoomed(view: TimeRange, full: TimeRange): boolean {
  return full.b - full.a - (view.b - view.a) > 1e6;
}

// ---- 刻度 ----

export interface TickStep {
  /** 主刻度间隔（纳秒） */
  ns: number;
  /** 两根主刻度之间画几根次刻度 */
  divisions: number;
}

const SEC = 1e9;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;

/** 1-2-5 档位，从 1ms 到 12 小时。次刻度把每档均分成看着规整的份数（1 → 5 份、2 → 4 份、3 → 3 份、5 → 5 份）。 */
export const TICK_STEPS: TickStep[] = [
  [1e6, 5], [2e6, 4], [5e6, 5],
  [1e7, 5], [2e7, 4], [5e7, 5],
  [1e8, 5], [2e8, 4], [5e8, 5],
  [SEC, 5], [2 * SEC, 4], [5 * SEC, 5],
  [10 * SEC, 5], [20 * SEC, 4], [30 * SEC, 3],
  [MIN, 5], [2 * MIN, 4], [5 * MIN, 5],
  [10 * MIN, 5], [20 * MIN, 4], [30 * MIN, 3],
  [HOUR, 5], [2 * HOUR, 4], [3 * HOUR, 3], [6 * HOUR, 3], [12 * HOUR, 3],
].map(([ns, divisions]) => ({ ns, divisions }));

/** 主刻度的档位：相邻两根在画布上至少隔 minPx 像素的最小档。 */
export function pickTickStep(view: TimeRange, widthPx: number, minPx = MIN_TICK_PX): TickStep {
  const span = view.b - view.a;
  for (const step of TICK_STEPS) {
    if ((step.ns / span) * widthPx >= minPx) return step;
  }
  return TICK_STEPS[TICK_STEPS.length - 1];
}

/** 落在 [view.a, view.b] 里的主刻度时刻（升序）。 */
export function majorTicks(view: TimeRange, stepNs: number, origin: number): number[] {
  const first = Math.ceil((view.a - origin) / stepNs) * stepNs + origin;
  const out: number[] = [];
  // 步数上限防呆：可见范围再短也有最短长度，再长也就是整段
  for (let t = first, i = 0; t <= view.b && i < 10000; t += stepNs, i++) out.push(t);
  return out;
}

/**
 * 刻度标签。文字按相对起始时刻的时间写：
 * 主刻度 ≥ 1 秒写成 m:ss（超过一小时写成 h:mm:ss）；不足 1 秒写成带小数的秒，小数位数跟档位走。
 */
export function formatTick(relNs: number, stepNs: number): string {
  const sec = relNs / 1e9;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (stepNs >= 1e9) {
    const total = Math.round(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }
  const decimals = stepNs >= 1e8 ? 1 : stepNs >= 1e7 ? 2 : 3;
  return `${sec.toFixed(decimals)}s`;
}

// ---- 循环区间 ----

/** 整理循环区间：两端都有；先点的一端不必是 A；长度不足 1ms 视为没有选中，返回 null。 */
export function normalizeRegion(p: TimeRange | null): TimeRange | null {
  if (!p) return null;
  const a = Math.min(p.a, p.b);
  const b = Math.max(p.a, p.b);
  return b - a < 1e6 ? null : { a, b };
}

/** 拖动区间的一端：另一端不动；拖过头时两端互换。 */
export function dragRegionEnd(region: TimeRange, end: "a" | "b", t: number): TimeRange {
  return normalizeRegion(end === "a" ? { a: t, b: region.b } : { a: region.a, b: t }) ?? { a: t, b: t };
}
