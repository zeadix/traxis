import { isPointValue, type SeriesValue } from "./seriesValues.ts";

type Samples = { times: number[]; values: SeriesValue[] };
type Envelope = { t: number[]; v: SeriesValue[] };
const LEAF = 32;

/** Immutable, time-sorted samples. The tree stores indices, never rounded times or resampled values.
 * Each node records min, max and the first gap. A query scans only unaligned leaf edges. */
export class SeriesEnvelope {
  private readonly samples: Samples;
  private readonly levels: Int32Array[] = [];
  private last?: { start: number; end: number; width: number; result: Envelope };

  constructor(samples: Samples) {
    if (samples.times.length !== samples.values.length) throw new RangeError("Series length mismatch");
    this.samples = samples;
    const n = samples.times.length;
    for (let span = LEAF; span <= n; span *= 2) {
      const level = new Int32Array(Math.floor(n / span) * 3);
      for (let offset = 0, i = 0; offset < level.length; offset += 3, i += span) {
        const [lo, hi, gap] = this.range(i, i + span);
        level[offset] = lo;
        level[offset + 1] = hi;
        level[offset + 2] = gap;
      }
      this.levels.push(level);
    }
  }

  get byteLength() {
    return this.levels.reduce((n, level) => n + level.byteLength, 0);
  }

  // Use the largest aligned node that fits in [i, end).
  private range(i: number, end: number): [number, number, number] {
    const { values } = this.samples;
    let lo = -1, hi = -1, gap = -1;
    while (i < end) {
      let a = i, b = i;
      if (i % LEAF === 0 && end - i >= LEAF && this.levels.length) {
        const block = i / LEAF;
        const alignment = block === 0 ? 31 : 31 - Math.clz32(block & -block);
        const k = Math.min(this.levels.length - 1, 31 - Math.clz32((end - i) / LEAF), alignment);
        const level = this.levels[k], j = (block >>> k) * 3;
        a = level[j];
        b = level[j + 1];
        if (gap < 0) gap = level[j + 2];
        i += LEAF * (1 << k);
        if (a < 0) continue;
      } else if (!isPointValue(values[i++])) {
        if (gap < 0) gap = a;
        continue;
      }
      if (lo < 0 || values[a]! < values[lo]!) lo = a;
      if (hi < 0 || values[b]! > values[hi]!) hi = b;
    }
    return [lo, hi, gap];
  }

  /** Inclusive viewport. Classify by relative time to avoid adding sub-ULP offsets to epoch ns. */
  read(start: number, end: number, pixels: number): Envelope {
    const width = Math.floor(pixels);
    if (!(end >= start) || !Number.isFinite(end - start) || !Number.isFinite(width) || width < 1) return { t: [], v: [] };
    const hit = this.last;
    if (hit && start === hit.start && end === hit.end && width === hit.width) return hit.result;
    const { times, values } = this.samples;
    const span = end - start;
    const bound = (left: number, right: number, offset: number, inclusive = false) => {
      while (left < right) {
        const m = (left + right) >>> 1;
        const delta = times[m] - start;
        if (delta < offset || (inclusive && delta === offset)) left = m + 1;
        else right = m;
      }
      return left;
    };
    let i = bound(0, times.length, 0);
    const stop = bound(i, times.length, span, true);
    let result: Envelope;
    if (stop - i <= 2 * width) {
      result = i === 0 && stop === times.length
        ? { t: times, v: values }
        : { t: times.slice(i, stop), v: values.slice(i, stop) };
    } else {
      const t: number[] = [], v: SeriesValue[] = [];
      while (i < stop) {
        const column = span ? Math.floor((times[i] - start) / span * width) : width - 1;
        const next = column >= width - 1 ? stop : bound(i + 1, stop, span * (column + 1) / width);
        const [lo, hi, gap] = this.range(i, next);
        // Include edges to keep flat runs, and actual missing values between retained extrema.
        let prev = -1;
        for (const p of [i, Math.min(lo, hi), Math.max(lo, hi), next - 1]) {
          if (p <= prev) continue;
          if (gap >= 0 && prev >= i && isPointValue(values[prev]) && isPointValue(values[p])) {
            const missing = this.range(prev + 1, p)[2];
            if (missing >= 0) { t.push(times[missing]); v.push(null); }
          }
          t.push(times[p]);
          v.push(values[p]);
          prev = p;
        }
        i = next;
      }
      result = { t, v };
    }
    this.last = { start, end, width, result };
    return result;
  }
}

// Several plots can refer to a single immutable page. The index dies with its source arrays.
const indexes = new WeakMap<Samples, SeriesEnvelope>();
export function plotEnvelope(data: Samples, start: number, end: number, width: number) {
  let index = indexes.get(data);
  if (!index) {
    index = new SeriesEnvelope(data);
    indexes.set(data, index);
  }
  return index.read(start, end, width);
}

// Only the last projection of a live envelope is useful. Moving the
// playhead or changing stroke styles does not change its geometry.
interface Projection {
  left:number; top:number; width:number; height:number;
  start:number; end:number; lo:number; hi:number;
}
const paths = new WeakMap<Envelope, Projection & {path:Path2D}>();
export function seriesPath(samples:Envelope, bounds:Projection) {
  const {left,top,width,height,start,end,lo,hi} = bounds;
  const hit = paths.get(samples);
  if (hit && hit.left===left && hit.top===top && hit.width===width && hit.height===height &&
      hit.start===start && hit.end===end && hit.lo===lo && hit.hi===hi) return hit.path;
  const path = new Path2D();
  const {t,v} = samples;
  const range = hi - lo || 1;
  let down = false;
  for (let i=0; i<t.length; i++) {
    const val = v[i];
    if (!isPointValue(val)) { down=false; continue; }
    const x = left + ((t[i]-start)/(end-start))*width;
    const y = top + height - ((val-lo)/range)*height;
    if (t.length===1) path.arc(x,y,2,0,2*Math.PI);
    if (down) path.lineTo(x,y);
    else path.moveTo(x,y);
    down = true;
  }
  paths.set(samples,{...bounds,path});
  return path;
}
