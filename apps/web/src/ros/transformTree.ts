import {t} from "../i18n.ts";

export function transformSnapshot(merged:Map<string,Edge>, now:number, fixed_frame:string) {
  const warnings: string[] = [];
  if (merged.size === 0) {
    return JSON.stringify({ fixed: fixed_frame, warnings: [t("live.tfNone")], frames: {} });
  }
  // fixed_frame 缺省 = 自动找根（parent 不在变换表里的那一帧）
  let fixed = fixed_frame;
  if (!fixed) {
    const parents = new Set([...merged.values()].map((x) => x.parent));
    for (const parent of parents)
      if (!merged.has(parent)) {
        fixed = parent;
        break;
      }
  }
  const frames: Record<string, { parent: string; ageNs: number; mat4: number[] }> = Object.create(null);
  const parents = new Set([...merged.values()].map((x) => x.parent));
  if (fixed !== "" && !merged.has(fixed) && !parents.has(fixed)) {
    // fixed 既不是树里的子帧也不是根：给空 frames + 警告（面板会显示）
    warnings.push(t("live.tfFixedMissing", { fixed }));
    return JSON.stringify({ fixed, warnings, frames: {} });
  }
  const graph = new Map<string, { to: string; matrix: number[]; age: number }[]>();
  const add = (from: string, to: string, matrix: number[], age: number) => {
    if (!graph.has(from)) graph.set(from, []);
    graph.get(from)!.push({ to, matrix, age });
  };
  for (const { child, parent, q, t, stamp } of merged.values()) {
    const r = quatToMat(q);
    const inverse = r.map((_, i) => r[(i % 3) * 3 + Math.floor(i / 3)]);
    const offset = t.map((_, i) => -t.reduce((sum, v, k) => sum + inverse[k * 3 + i] * v, 0));
    add(parent, child, pose(r, t), now - stamp);
    add(child, parent, pose(inverse, offset), now - stamp);
  }
  const queue = [fixed];
  frames[fixed] = { parent: "", ageNs: 0, mat4: pose([1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0]) };
  for (const name of queue) {
    for (const { to, matrix, age } of graph.get(name) ?? []) {
      if (frames[to]) continue;
      const a = frames[name].mat4;
      const mat4 = matrix.map((_, i) => {
        const row = i % 4,
          col = i - row;
        return (
          a[row] * matrix[col] +
          a[row + 4] * matrix[col + 1] +
          a[row + 8] * matrix[col + 2] +
          a[row + 12] * matrix[col + 3]
        );
      });
      frames[to] = { parent: name, ageNs: Math.max(frames[name].ageNs, age), mat4 };
      queue.push(to);
    }
  }
  for (const [child, edge] of merged)
    if (!frames[child]) warnings.push(t("live.tfOrphan", { child, parent: edge.parent }));
  return JSON.stringify({ fixed, warnings, frames });
}

/** 四元数 (x, y, z, w) → 列主序 3x3 旋转矩阵 */
function quatToMat(q: [number, number, number, number]): number[] {
  const [x, y, z, w] = q;
  const n = Math.hypot(x, y, z, w) || 1;
  const [nx, ny, nz, nw] = [x / n, y / n, z / n, w / n];
  return [
    1 - 2 * (ny * ny + nz * nz),
    2 * (nx * ny + nw * nz),
    2 * (nx * nz - nw * ny),
    2 * (nx * ny - nw * nz),
    1 - 2 * (nx * nx + nz * nz),
    2 * (ny * nz + nw * nx),
    2 * (nx * nz + nw * ny),
    2 * (ny * nz - nw * nx),
    1 - 2 * (nx * nx + ny * ny),
  ];
}

export type Edge = {
  parent: string;
  child: string;
  stamp: number;
  t: [number, number, number];
  q: [number, number, number, number];
};
type Stamp = { sec: number; nsec?: number; nanosec?: number };
type Vector = { x: number; y: number; z: number };
type Transform = {
  child_frame_id: string;
  parent_frame_id?: string;
  frame_id?: string;
  header?: { frame_id: string; stamp?: Stamp };
  timestamp?: Stamp;
  transform?: Transform;
  translation?: Vector;
  rotation?: Vector & { w: number };
};
export function transformsOf(value: unknown, source: number, strict = false): Edge[] {
  const msg = value as { transforms?: Transform[] };
  const list = Array.isArray(msg?.transforms) ? msg.transforms : [value as Transform];
  const result: Edge[] = [];
  for (const tr of list) {
    const child = tr?.child_frame_id;
    const parent = tr?.header?.frame_id ?? tr?.parent_frame_id ?? tr?.frame_id;
    if (typeof child !== "string" || typeof parent !== "string" || !child || !parent || child === parent) continue;
    const time = tr.header?.stamp ?? tr.timestamp;
    const stamp = time ? time.sec * 1e9 + (time.nanosec ?? time.nsec ?? 0) : source;
    const { translation: v, rotation: r } = tr.transform ?? tr;
    if (strict && (!v || !r || ![v.x,v.y,v.z,r.x,r.y,r.z,r.w].every(Number.isFinite) ||
        !Math.hypot(r.x,r.y,r.z,r.w))) continue;
    const edge: Edge = {
      child,
      parent,
      stamp,
      t: [v?.x ?? 0, v?.y ?? 0, v?.z ?? 0],
      q: [r?.x ?? 0, r?.y ?? 0, r?.z ?? 0, r?.w ?? 1],
    };
    if ([stamp, ...edge.t, ...edge.q].every(Number.isFinite)) result.push(edge);
  }
  return result;
}
function pose(r: number[], t: number[]) {
  return [...r.slice(0, 3), 0, ...r.slice(3, 6), 0, ...r.slice(6), 0, ...t, 1];
}
