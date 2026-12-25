/**
 * 序列里的一个值（wasm 的 numeric_series 给的形状）。
 *
 * JSON 里没有 inf / nan 的写法：解码层把它们标成字符串（xv-rosmsg 的 float_value），数值序列再写成 null。
 * 所以 values 的元素是「数」或 null——null 是「这一点没有值」，画曲线要在这里断开，
 * 读数、仪表、状态这些只看有限的数。
 */
export type SeriesValue = number | null;

export function isPointValue(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

type Samples = { times: number[]; values: SeriesValue[] };
type Series = Samples & { count: number; min: number; max: number; mean: number };

/** Only active plot/state queries cross an automatic window boundary. Keep
 * sample arrays, never a reference to an older package or its reader. */
export class WindowSeries {
  private readonly prior?: Map<string, Series>;
  private readonly current = new Map<string, Series>();

  constructor(previous?: WindowSeries) {
    this.prior = previous?.current;
  }

  read(channel: number, path: string, filter: string, load: () => Samples): Series {
    const key = JSON.stringify([channel, path, filter]);
    const hit = this.current.get(key);
    if (hit) return hit;
    const before = this.prior?.get(key);
    const page = load();
    if (before && !page.times.length && before.times.length <= 32768) {
      if (this.current.size < 64) this.current.set(key, before);
      return before;
    }
    const times: number[] = [], values: SeriesValue[] = [];
    let min = Infinity, max = -Infinity, sum = 0, finite = 0;
    // Chunks can overlap in time. Merge actual samples in timestamp order,
    // retaining equal timestamps in file order. Never synthesize a reading.
    const n = before?.times.length ?? 0;
    let i = Math.max(0, n - Math.max(0, 32768 - page.times.length)), j = 0;
    while (i < n || j < page.times.length) {
      const old = before && i < n && (j === page.times.length || before.times[i] <= page.times[j]);
      const samples = old ? before : page;
      const index = old ? i++ : j++;
      const value = samples.values[index];
      times.push(samples.times[index]);
      values.push(value);
      if (isPointValue(value)) {
        min = Math.min(min, value);
        max = Math.max(max, value);
        sum += value;
        finite++;
      }
    }
    const result = { times, values, count: times.length, min: finite ? min : 0, max: finite ? max : 0, mean: finite ? sum / finite : 0 };
    if (this.current.size < 64) this.current.set(key, result);
    return result;
  }
}

/**
 * min/max 抽稀：每 bucket 保留极值点（视觉保真，点数 <= 2 * 宽度）。
 *
 * `width` 是画布的像素宽度。不是正的有限数（面板被挤得比内边距还窄、还没量出尺寸）就不分桶、原样返回——
 * 这种宽度算出来的 bucket 是 0、-0 或负数，`i += bucket` 不再前进，循环永远出不去。
 */
export function downsample(times: number[], values: SeriesValue[], width: number): { t: number[]; v: SeriesValue[] } {
  if (!Number.isFinite(width) || width < 1) return { t: times, v: values };
  if (times.length <= width * 2) return { t: times, v: values };
  const bucket = Math.max(1, Math.ceil(times.length / width));
  const t: number[] = [];
  const v: SeriesValue[] = [];
  for (let i = 0; i < times.length; i += bucket) {
    // 每桶留最高与最低两个点；null（inf / nan）不参与，整桶都没有值就什么都不留
    let lo = -1;
    let hi = -1;
    for (let j = i; j < Math.min(i + bucket, times.length); j++) {
      if (!isPointValue(values[j])) continue;
      if (lo < 0 || (values[j] as number) < (values[lo] as number)) lo = j;
      if (hi < 0 || (values[j] as number) > (values[hi] as number)) hi = j;
    }
    if (lo < 0) continue;
    // 桶里只有一个有限值时最低与最高是同一个点，只留一次
    const pair = lo === hi ? [lo] : [lo, hi].sort((a, b) => a - b);
    for (const k of pair) {
      t.push(times[k]);
      v.push(values[k]);
    }
  }
  return { t, v };
}

// Compare only matching sample times after alignment. Missing samples are not zeros.
export function alignedDifferences(a: { times: number[]; values: SeriesValue[] }, b: { times: number[]; values: SeriesValue[] }, threshold: number) {
  let first: number | undefined;
  let peak: { time: number; delta: number } | undefined;
  let count = 0;
  for (let i = 0, j = 0; i < a.times.length && j < b.times.length;) {
    const time = a.times[i];
    if (time < b.times[j]) { i++; continue; }
    if (time > b.times[j]) { j++; continue; }
    const x = a.values[i++], y = b.values[j++];
    if (!isPointValue(x) || !isPointValue(y)) continue;
    count++;
    const delta = Math.abs(x - y);
    if (delta > threshold) first ??= time;
    if (!peak || delta > peak.delta) peak = { time, delta };
  }
  return { count, first, peak };
}
