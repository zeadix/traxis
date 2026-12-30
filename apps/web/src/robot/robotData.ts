/** Data from ROS decoders and plain JSON stays unknown until each field is checked.
 * Never substitute zero coordinates, unit quaternions or unobserved joint states. */
export type Row = Record<string, unknown>;
export type Vec = [number, number, number];
export type Quat = [number, number, number, number];
export type Point = [number, number];
export type Sample<T> = {ns: number; value: T};
export const radToDeg = 180 / Math.PI;
export const valid = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
export const num = (x: unknown) => valid(x) ? x : undefined;
export const str = (x: unknown) => typeof x === "string" ? x.trim() : "";
export const obj = (x: unknown): Row => x && typeof x === "object" && !Array.isArray(x) ? x as Row : {};
export const list = (x: unknown): unknown[] => Array.isArray(x) ? x : [];
export const frame = (x: Row) => str(obj(x.header).frame_id) || str(x.frame_id);
export const display = (x: unknown, digits=3) => valid(x) ? x.toFixed(digits) : "—";

export function vec(x: unknown): Vec | undefined {
  const p = obj(x);
  const [a,b,c] = Array.isArray(x) ? x : [p.x, p.y, p.z];
  return valid(a) && valid(b) && valid(c) ? [a,b,c] : undefined;
}
export function quaternion(x: unknown): Quat | undefined {
  const v = vec(x);
  const w = num(Array.isArray(x) ? x[3] : obj(x).w);
  if (!v || w === undefined) return;
  const d = Math.hypot(...v, w);
  if (d > 0 && valid(d)) return [v[0]/d, v[1]/d, v[2]/d, w/d];
}
/** Row-major FK rotation matrix, stable even for a half turn. */
export function rotationQuat(m: ArrayLike<number>): Quat | undefined {
  const [a,b,c,d,e,f,g,h,i] = Array.from(m);
  const trace = a+e+i;
  if (trace > 0) return quaternion([h-f, c-g, d-b, 1+trace]);
  if (a > e && a > i) return quaternion([1+a-e-i, b+d, c+g, h-f]);
  if (e > i) return quaternion([b+d, 1+e-a-i, f+h, c-g]);
  return quaternion([c+g, f+h, 1+i-a-e, d-b]);
}
export function rpy(q?: Quat): Vec | undefined {
  if (!q) return;
  const [x,y,z,w] = q;
  return [
    Math.atan2(2*(w*x+y*z), 1-2*(x*x+y*y)),
    Math.asin(Math.max(-1,Math.min(1,2*(w*y-z*x)))),
    Math.atan2(2*(w*z+x*y), 1-2*(y*y+z*z)),
  ];
}
export type Pose = { frame: string; p?: Vec; q?: Quat };
export function pose(x: Row): Pose {
  const p = obj(obj(x.pose).pose ?? x.pose ?? x.transform ?? x);
  return {frame: frame(x), p:vec(p.position ?? p.translation), q:quaternion(p.orientation ?? p.rotation)};
}
export function sameFrame(a: string, b: string) {
  return !!a && a === b;
}
export function distance(a: Pose, b: Pose) {
  if (!a.p || !b.p || !sameFrame(a.frame,b.frame)) return;
  return Math.hypot(a.p[0]-b.p[0],a.p[1]-b.p[1],a.p[2]-b.p[2]);
}

/** q and -q describe the same orientation. Return the shorter angular distance. */
export function angleError(a:Pose,b:Pose) {
  if (!a.q || !b.q || !sameFrame(a.frame,b.frame)) return;
  const other=b.q;
  const dot=a.q.reduce((sum,x,i)=>sum+x*other[i],0);
  return 2*Math.acos(Math.min(1, Math.abs(dot)))*radToDeg;
}

export type Metric = "position" | "velocity" | "effort";
export type Joint = { name: string } & Partial<Record<Metric, number>>;
export type JointSpec = { type: string; limit?: { lower?:number; upper?:number; velocity?:number; effort?:number } };
export function jointValues(x: Row): Map<string,Joint> {
  const result = new Map<string,Joint>();
  const names = list(x.name ?? x.joint_names);
  const actual = obj(x.actual ?? x.desired ?? x);
  const pos = list(actual.position ?? actual.positions);
  const vel = list(actual.velocity ?? actual.velocities);
  const effort = list(actual.effort);
  const seen = new Set<string>();
  for (let i=0; i<names.length; i++) {
    const name = str(names[i]);
    if (!name) continue;
    // Duplicate names are ambiguous; do not associate either value with the link.
    if (seen.has(name)) { result.delete(name); continue; }
    seen.add(name);
    result.set(name, {name, position:num(pos[i]), velocity:num(vel[i]), effort:num(effort[i])});
  }
  return result;
}
export function violations(j: Joint, limit: JointSpec["limit"]): Metric[] {
  if (!limit) return [];
  const flags: Metric[] = [];
  if (valid(j.position) && ((valid(limit.upper) && j.position>limit.upper) ||
      (valid(limit.lower) && j.position<limit.lower))) flags.push("position");
  for (const key of ["velocity","effort"] as const) {
    const v = j[key], max = limit[key];
    if (valid(v) && valid(max) && Math.abs(v)>max) flags.push(key);
  }
  return flags;
}
export function jointSide(name: string) {
  return /(^|[\/_-])(left|l)([\/_-]|$)/i.test(name) ? "left" :
    /(^|[\/_-])(right|r)([\/_-]|$)/i.test(name) ? "right" : "other";
}
/** Difference uses the most recent preceding command. Never extrapolate across a gap. */
export const commandAgeNs = 100_000_000;
export function atOrBefore<T>(items: Sample<T>[], ns: number, age = commandAgeNs): T | undefined {
  let lo=0, hi=items.length;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if (items[mid].ns <= ns) lo=mid+1;
    else hi=mid;
  }
  const hit=items[lo-1];
  if (hit && ns-hit.ns<=age) return hit.value;
}
export function previousNs(ns:number) {
  // JS receives f64 timestamps from the data source. At epoch-scale times subtracting
  // one can give the same number, so step back one representable timestamp.
  if (Number.isSafeInteger(ns)) return ns - 1;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0,ns);
  view.setBigUint64(0,view.getBigUint64(0)-1n);
  return view.getFloat64(0);
}

export interface Grid {
  frame:string; width:number; height:number; resolution:number; origin:Vec; yaw:number; data:number[];
}
export function grid(x: Row): Grid | undefined {
  const info=obj(x.info);
  const {width,height,resolution}=info;
  const origin=pose(obj(info.origin));
  const angles=rpy(origin.q);
  if (!valid(width) || !valid(height) || !Number.isInteger(width) || !Number.isInteger(height) ||
    width<=0 || height<=0 || width>16384 || height>16384 || width*height>16_777_216 ||
    !valid(resolution) || resolution<=0 || !origin.p || !angles || !Array.isArray(x.data) ||
    x.data.length!==width*height || Math.abs(angles[0])>1e-5 || Math.abs(angles[1])>1e-5) return;
  return {frame:frame(x), width, height, resolution, origin:origin.p, yaw:angles[2], data:x.data};
}
export function pathPoints(raw: Row, reference:string): Point[] | undefined {
  if (!sameFrame(frame(raw), reference)) return;
  const out:Point[]=[];
  for (const item of list(raw.poses)) {
    const {p,frame:id}=pose(obj(item));
    if (!p || (id && !sameFrame(id,reference))) return;
    out.push([p[0],p[1]]);
  }
  return out;
}

// Bound the work per redraw and explicit export without dropping any vertices.
export const pathDeviationBudget = 1_000_000;
export function canMeasurePath(points: number, plan: readonly Point[] | undefined) {
  return points > 0 && !!plan && plan.length >= 2 && points * (plan.length - 1) <= pathDeviationBudget;
}

export function nearestPathPoint(point: Point, plan: readonly Point[]) {
  let distanceSquared = Infinity;
  let nearestX = 0;
  let nearestY = 0;
  for (let i = 1; i < plan.length; i++) {
    const [x, y] = plan[i - 1];
    const dx = plan[i][0] - x;
    const dy = plan[i][1] - y;
    const lengthSquared = dx * dx + dy * dy;
    const relativeX = point[0] - x;
    const relativeY = point[1] - y;
    const dot = relativeX * dx + relativeY * dy;
    const fraction = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, dot / lengthSquared));
    const errorX = relativeX - fraction * dx;
    const errorY = relativeY - fraction * dy;
    const candidate = errorX * errorX + errorY * errorY;
    if (candidate < distanceSquared) {
      distanceSquared = candidate;
      nearestX = x + fraction * dx;
      nearestY = y + fraction * dy;
    }
  }
  if (valid(distanceSquared)) return { point: [nearestX, nearestY] as Point, distance: Math.sqrt(distanceSquared) };
}

/** A track can cross a block boundary before the first sample of the queried
 * channel. In that case sec_lookup returns the block's first (future) stamp.
 * Find the previous block's last actual sample, or report a gap. Never read the
 * bytes at 'at' after a fallback: they belong to that future sample. */
export function sampleCursor(ds:{latest_log_time?(channel:number,time:number):number},
    id:number, at:number): {ns:number;cursor:number} | undefined {
  if (!valid(at) || at<0) return;
  const ns=ds.latest_log_time?.(id,at) ?? at;
  if (!valid(ns) || ns<0) return;
  if (ns<=at) return {ns,cursor:at};
  if (!ds.latest_log_time) return;
  let high=at;
  for (let step=4096;step<=2**31;step*=4) {
    const cursor=Math.max(0,at-step);
    const stamp=ds.latest_log_time(id,cursor);
    if (!valid(stamp) || stamp<0) return;
    if (stamp<=at) {
      let result={ns:stamp,cursor};
      // Find the last query still in the preceding block even at high rates.
      while (previousNs(high)>result.cursor) {
        const mid=Math.floor(result.cursor+(high-result.cursor)/2);
        if (mid<=result.cursor || mid>=high) break;
        const next=ds.latest_log_time(id,mid);
        if (!valid(next) || next<0) return;
        if (next<=at) result={ns:next,cursor:mid};
        else high=mid;
      }
      return result;
    }
    if (!cursor) return;
    high=cursor;
  }
}
