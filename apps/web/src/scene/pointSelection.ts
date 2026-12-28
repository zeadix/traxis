import {pointsBounds, type PointChunk} from "./pointcloud.ts";
import type { Mat4, SceneBuffers } from "./renderer";

// WebGPU expands one instance per point. For corners A,B,C,D in counterclockwise
// order, the strip B,C,A,D emits BCA and ACD, preserving the AC diagonal.
export const POINT_STRIP = [[1,-1], [1,1], [-1,-1], [-1,1]] as const;

/** 从 MVP 提取 6 个视锥平面（Gribb-Hartmann），法线朝内。 */
export function frustumPlanes(mvp: Mat4): Float32Array {
  const p = new Float32Array(24);
  const m = (r: number, c: number) => mvp[c * 4 + r];
  // 左/右/下/上/近/远
  const rows: [number, number, number][] = [
    [3, 0, 1],
    [3, 0, -1],
    [3, 1, 1],
    [3, 1, -1],
    [3, 2, 1],
    [3, 2, -1],
  ];
  for (let i = 0; i < 6; i++) {
    const [wr, rr, sign] = rows[i];
    for (let c = 0; c < 4; c++) p[i * 4 + c] = m(wr, c) + sign * m(rr, c);
  }
  return p;
}

/** AABB 与视锥相交（保守：任一平面外则剔除）。 */
export function aabbInFrustum(planes: Float32Array, min: [number, number, number], max: [number, number, number]): boolean {
  for (let i = 0; i < 6; i++) {
    const a = planes[i * 4];
    const b = planes[i * 4 + 1];
    const c = planes[i * 4 + 2];
    const d = planes[i * 4 + 3];
    // 取 AABB 上沿法线最远点（positive vertex）
    const px = a >= 0 ? max[0] : min[0];
    const py = b >= 0 ? max[1] : min[1];
    const pz = c >= 0 ? max[2] : min[2];
    if (a * px + b * py + c * pz + d < 0) return false;
  }
  return true;
}

/** 最近一次点云绘制统计（LOD 效果，供面板显示）。 */
export interface PointDrawStats {
  total: number;
  drawn: number;
  chunks: number;
  visibleChunks: number;
  /** Original vertex IDs for the last draw. Undefined means no decimation. */
  indices?: Uint32Array;
}

/** Compact before upload. Sample across visible points, never skip entire scan
 * strips based on the ordinal of an unrelated (possibly culled) chunk. */
interface Selection {
  stats: PointDrawStats;
  data: Float32Array;
  sizes?: Float32Array;
}

export function createPointSelector() {
  // Streaming scans get one cheap coarse pass. Refine only when the same
  // immutable scan is drawn again (panning, orbiting or paused inspection).
  // Never reorder vertices: the picker, attribute lookup and sizes use raw IDs.
  let scan: WeakRef<Float32Array> | undefined;
  let detail = new Map<number, PointChunk[]>();
  function refine(data: Float32Array, chunk: PointChunk, planes: Float32Array) {
    if (chunk.count <= 2048) return [chunk];
    // Testing the negative vertex against each plane proves full inclusion.
    if (aabbInFrustum(planes, chunk.max, chunk.min)) return [chunk];
    let parts = detail.get(chunk.start);
    const end = chunk.start + chunk.count;
    if (!parts || parts.at(-1)!.start + parts.at(-1)!.count !== end) {
      parts = [];
      for (let start = chunk.start; start < end; start += 1024) {
        const count = Math.min(1024, end - start);
        parts.push({start, count, ...pointsBounds(data.subarray(start * 7, (start + count) * 7))});
      }
      detail.set(chunk.start, parts);
    }
    const kept = parts.filter(c => aabbInFrustum(planes, c.min, c.max));
    return kept.length === parts.length ? [chunk] : kept;
  }
  let scratch = new Float32Array(0);
  let sizeScratch = new Float32Array(0);
  let ids = new Uint32Array(0);
  // Only the most recent compacted packet can be reused: the next selection
  // writes into the same storage. Input arrays are immutable scene snapshots.
  // Keep the input weak so a small visible subset cannot retain a large scan.
  let prior: {
    source: WeakRef<Float32Array>;
    sizes?: WeakRef<Float32Array>;
    spans: number[];
    result: Selection;
  } | undefined;
  function clear() {
    scan = undefined;
    detail.clear();
    prior = undefined;
    ids = new Uint32Array(0);
    scratch = sizeScratch = new Float32Array(0);
  }
  function select(points: NonNullable<SceneBuffers["points"]>, mvp: Mat4): Selection {
    const {vertexCount: total, vertexData, chunks} = points;
    const planes = frustumPlanes(mvp);
    const coarse = chunks?.length
      ? chunks.filter(c => aabbInFrustum(planes, c.min, c.max))
      : [];
    const repeat = scan?.deref() === vertexData;
    if (!repeat) {
      detail.clear();
      scan = new WeakRef(vertexData);
    }
    const visible = !chunks?.length ? [{start:0, count:total}] : repeat && total >= 8192
      ? coarse.flatMap(c => refine(vertexData, c, planes)) : coarse;
    const count = visible.reduce((n,c) => n + c.count, 0);
    const drawn = Math.min(count, Math.max(0, Math.floor(points.budget ?? total)));
    const stats:PointDrawStats = {total, drawn, chunks: chunks?.length ?? 0, visibleChunks: chunks?.length ? coarse.length : 0};
    const sizes = points.sizes?.length === total ? points.sizes : undefined;
    if (drawn === total) return {stats, data: vertexData, sizes};
    // A new camera pose often leaves exactly the same chunks in view. Match
    // their ordered ranges, not just their number or aggregate point count.
    const old = prior?.result.stats;
    if (prior && old?.drawn === drawn && old.total === total && old.chunks === stats.chunks && old.visibleChunks === stats.visibleChunks &&
        prior.source.deref() === vertexData && !!prior.sizes === !!sizes && prior.sizes?.deref() === sizes &&
        prior.spans.length === 2 * visible.length && visible.every(({start,count},i) =>
          prior!.spans[2*i] === start && prior!.spans[2*i+1] === count)) {
      return prior.result;
    }
    prior = undefined;
    if(ids.length<drawn) ids=new Uint32Array(drawn);
    stats.indices=ids.subarray(0,drawn);
    if (scratch.length < drawn * 7) scratch = new Float32Array(drawn * 7);
    if (sizes && sizeScratch.length < drawn) sizeScratch = new Float32Array(drawn);
    let base = 0, out = 0;
    for (const chunk of visible) {
      if (drawn === count) {
        for(let i=0;i<chunk.count;i++) ids[base+i]=chunk.start+i;
        scratch.set(vertexData.subarray(chunk.start * 7, (chunk.start + chunk.count) * 7), base * 7);
        if (sizes) sizeScratch.set(sizes.subarray(chunk.start, chunk.start + chunk.count), base);
      } else {
        while (out < drawn) {
          const idx = Math.floor((out + 0.5) * count / drawn) - base;
          if (idx >= chunk.count) break;
          ids[out]=chunk.start+idx;
          const from = (chunk.start + idx) * 7;
          for (let k = 0; k < 7; k++) scratch[out * 7 + k] = vertexData[from + k];
          if (sizes) sizeScratch[out] = sizes[chunk.start + idx];
          out++;
        }
      }
      base += chunk.count;
    }
    const result = {stats, data: scratch.subarray(0, drawn * 7), sizes: sizes && sizeScratch.subarray(0, drawn)};
    const spans: number[] = [];
    for (const c of visible) spans.push(c.start, c.count);
    prior = {source: new WeakRef(vertexData), sizes: sizes && new WeakRef(sizes), spans, result};
    return result;
  }
  return Object.assign(select, {clear});
}
