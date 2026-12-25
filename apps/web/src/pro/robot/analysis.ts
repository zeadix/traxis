import type { Point, Signals } from "../types.ts";
import { pose, rpy, vec, type Vec } from "../../robot/robotData.ts";
export { vec, type Vec };

export const obj = (v: unknown): Signals =>
  v != null && typeof v === "object" && !Array.isArray(v) ? v as Signals : {};
export const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
export const number = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : undefined;
export const flag = (v: unknown) => typeof v === "boolean" ? v : undefined;
export const text = (v: unknown) => typeof v === "string" && v.trim() ? v.trim() : undefined;

/** The biped stream gives world points in left, right order. Missing links stay absent. */
export function upperBody(data: Signals) {
  if (data.deviceType !== "biped") return;
  const head = vec(data.head);
  const arms = [0, 1].map(i => ({
    shoulder: vec(list(data.shoulders)[i]), elbow: vec(list(data.elbows)[i]), wrist: vec(list(data.wrists)[i]),
  }));
  const a = arms[0].shoulder, b = arms[1].shoulder;
  const chest: Vec | undefined = a && b && [(a[0]+b[0])/2, (a[1]+b[1])/2, (a[2]+b[2])/2];
  return {head, arms, chest};
}

export function rows(raw: unknown) {
  const rows = list(raw).map(obj);
  const ids = new Set<string>(), bad = new Set<string>();
  for (const row of rows) {
    const id = text(row.id);
    if (!id) continue;
    if (ids.has(id)) bad.add(id);
    ids.add(id);
  }
  return rows.flatMap(r => {
    const id = text(r.id);
    return id && !bad.has(id) ? [{ ...r, id } as Signals & {id: string}] : [];
  });
}

export function distance(a?: Vec, b?: Vec) {
  return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : undefined;
}

export function frame(data: Signals) {
  if (Array.isArray(data.foot_position_body) && !Array.isArray(data.feet)) return "body";
  const balance = Object.values(obj(data.$topics)).map(obj).filter(s =>
    data.left_foot!=null && s.left_foot===data.left_foot && s.right_foot===data.right_foot);
  return text(data.frame_id) ?? text(obj(balance.length===1?balance[0].header:data.header).frame_id);
}
export type Foot = {
  id: string;
  position?: Vec;
  target?: Vec;
  hip?: Vec;
  knee?: Vec;
  contact?: boolean;
  derived?: boolean;
  planned?: boolean;
  force?: number;
  raw?: number;
  rpm?: number;
  leg?: number;
  travel?: number;
  slip?: number;
  slipOnContact?: number;
  radius?: number;
};

// Signed rolling discrepancy, normalized by the larger speed. Do not derive
// slip at rest, off the surface, or from wheel speed used as its own reference.
export function slip(s: Signals, contact?: boolean): number | undefined {
  const radius = number(s.radiusM), sign = number(s.rollingSign);
  const rpm = number(s.rpm), v = number(s.referenceMps);
  if (!contact || !radius || radius < 0 || rpm == null || v == null || (sign !== 1 && sign !== -1)) return;
  const u = sign * Math.PI * rpm * radius / 30;
  const scale = Math.max(Math.abs(u), Math.abs(v));
  if (scale > .05 && Number.isFinite(scale)) return (u - v) / scale;
}

const parsed = new WeakMap<Signals, Foot[]>();
export function readFeet(data: Signals): Foot[] {
  const cached = parsed.get(data);
  if (cached) return cached;
  let feet: Foot[];
  if (Array.isArray(data.feet)) {
    feet = rows(data.feet).map(s => ({
      id: s.id, position: vec(s.position), target: vec(s.target), hip: vec(s.hip), knee: vec(s.knee),
      contact: flag(s.contact), planned: flag(s.planned), force: number(s.forceN),
      leg: number(s.legM), travel: number(s.travelM), rpm: number(s.rpm),
      radius: number(s.radiusM), slip: slip(s, flag(s.contact)),
      slipOnContact: flag(s.contact)==null ? slip(s,true) : undefined,
    }));
  } else if (["left", "right"].some(side => ["_foot", "_force", "_contact"].some(key => side + key in data))) {
    feet = ["left", "right"].map(side => ({
      id: side === "left" ? "L" : "R", position: vec(data[side + "_foot"]),
      contact: flag(data[side + "_contact"]), force: number(data[side + "_force"]),
    }));
  } else {
    // Unitree arrays have no universal leg ordering or force scale. Keep raw
    // indices and uncalibrated readings unless a mapping supplies SI fields.
    const forces = list(data.foot_force), xyz = list(data.foot_position_body);
    const calibrated = list(data.foot_force_N);
    const contacts = list(data.contacts), plan=list(data.planned_contacts);
    const identifiers = list(data.foot_ids).map(text);
    const count = Math.max(forces.length, Math.floor(xyz.length / 3), contacts.length, plan.length, calibrated.length);
    const ordered = identifiers.length===count && !identifiers.includes(undefined) && new Set(identifiers).size===count;
    feet = Array.from({length: count}, (_, i) => ({
      id: ordered ? identifiers[i]! : "F" + (i + 1),
      raw: calibrated.length===count ? undefined : number(forces[i]),
      force: calibrated.length===count ? number(calibrated[i]) : undefined,
      contact: contacts.length===count ? flag(contacts[i]) : undefined,
      planned: plan.length===count ? flag(plan[i]) : undefined,
      position: xyz.length===count*3 ? vec(xyz.slice(i * 3, i * 3 + 3)) : undefined,
    }));
  }
  parsed.set(data, feet);
  return feet;
}

export function thresholdFoot(foot: Foot, settings: Signals, previous?: boolean): Foot {
  if (foot.contact != null || foot.force == null) return foot;
  const threshold = number(settings.contactThresholdN);
  if (threshold == null || threshold <= 0) return foot;
  const width = Math.max(0, number(settings.contactHysteresisN) ?? 0);
  const contact = foot.force >= threshold ? true : foot.force <= Math.max(0, threshold - width) ? false : previous;
  return { ...foot, contact, slip: contact ? foot.slipOnContact : undefined, derived: true };
}

export type Segment = { start: number; end: number; on: boolean };
export type Landing = {
  t: number; plan?: number; delay?: number; error?: number; position?: Vec; target?: Vec; frame?: string;
};
export type Phase = {
  id: string;
  actual: Segment[];
  plan: Segment[];
  landings: Landing[];
  duty?: number;
  latest?: Foot;
};
type Track = Phase & {
  time: number; total: number; stance: number; lastPlan?: number;
  pending?: Landing;
};
function interval(segments: Segment[], at: number, was: boolean | undefined, now: boolean | undefined) {
  if (was != null) segments[segments.length - 1].end = at;
  if (now != null && was !== now) segments.push({ start: at, end: at, on: now });
}
export const maxGap = .15;

// Contact edge times are measured at observed samples, not interpolated.
// A missing sample splits the interval and invalidates pending event pairs.
export function phases(history: Point[], settings: Signals): Phase[] {
  const states = new Map<string, Track>();
  let prevTime = -Infinity;
  for (const {t, data} of history) {
    if (!Number.isFinite(t) || t <= prevTime) continue;
    for (const raw of readFeet(data)) {
      let row = states.get(raw.id);
      if (!row) {
        row = { id: raw.id, actual: [], plan: [], landings: [], time: -Infinity, stance: 0, total: 0 };
        states.set(raw.id, row);
      }
      const dt = t - row.time;
      const prev = row.time === prevTime && dt <= maxGap ? row.latest : undefined;
      const cur = thresholdFoot(raw, settings, prev?.contact);
      if (!prev || cur.contact == null || cur.planned == null) {
        row.lastPlan = undefined;
        row.pending = undefined;
      }
      interval(row.actual, t, prev?.contact, cur.contact);
      interval(row.plan, t, prev?.planned, cur.planned);
      if (prev?.contact != null) {
        row.total += dt;
        if (prev.contact) row.stance += dt;
      }
      if (cur.planned && prev?.planned === false) row.lastPlan = t;
      if (cur.contact && prev?.contact === false) {
        const event: Landing = {
          t, position: cur.position, target: cur.target, frame: frame(data),
          error: frame(data) ? distance(cur.position, cur.target) : undefined,
        };
        row.landings.push(event);
        row.pending = cur.planned != null ? event : undefined;
      }
      if (!cur.contact) row.pending = undefined;
      if (!cur.planned) row.lastPlan = undefined;
      if (row.lastPlan != null && row.pending) {
        row.pending.plan = row.lastPlan;
        row.pending.delay = Math.round((row.pending.t - row.lastPlan) * 1000);
        row.pending = undefined;
        row.lastPlan = undefined;
      }
      row.latest = cur;
      row.time = t;
    }
    prevTime = t;
  }
  for (const row of states.values()) {
    row.duty = row.total ? row.stance / row.total : undefined;
    if (row.time !== prevTime) row.latest = undefined;
  }
  return Array.from(states.values());
}

// A support outline is geometry only. Noncoplanar, collinear, unknown and
// airborne contacts must not acquire an invented quadrilateral.
export function supportHull(feet: Foot[]): Vec[] {
  const active = feet.filter(f => f.contact);
  if (!active.length || active.some(f => !f.position) || feet.some(f => f.contact == null)) return [];
  const sorted = active.map(f => f.position!).sort((a,b) => a[0]-b[0] || a[1]-b[1]);
  if (sorted.some(p => Math.abs(sorted[0][2] - p[2]) > .002)) return [];
  const points = sorted.filter((p,i) => i===0 || p[0]!==sorted[i-1][0] || p[1]!==sorted[i-1][1]);
  if (points.length < 3) return points;
  function boundary(v: Vec[]) {
    const out: Vec[] = [];
    for (const p of v) {
      while (out.length >= 2) {
        const a = out[out.length - 2], b = out[out.length - 1];
        if ((b[0]-a[0])*(p[1]-a[1]) - (b[1]-a[1])*(p[0]-a[0]) > 1e-10) break;
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  }
  return [...boundary(points), ...boundary(points.reverse())];
}

export function tactile(f: Signals) {
  const rows = number(f.rows), cols = number(f.cols), pitch = number(f.pitchM);
  const values = list(f.pressureKpa);
  if (!rows || !cols || !pitch || pitch < 0 || rows < 1 || cols < 1 ||
      !Number.isInteger(rows) || !Number.isInteger(cols) || rows * cols > 4096 ||
      values.length !== rows * cols || values.some(v => number(v) == null || Number(v) < 0)) return;
  return { values: values as number[], rows, cols, pitch };
}

export function gripOffset(history: Point[]) {
  let previous: {t: number; l: boolean; r: boolean} | undefined;
  let receiving: number | undefined;
  let offset: number | undefined;
  for (const {t, data} of history) {
    const [left,right]=readArms(data);
    const l = flag(left.grip);
    const r = flag(right.grip);
    if (l == null || r == null || !previous || t <= previous.t || t - previous.t > maxGap) {
      receiving = undefined;
      offset = undefined;
    } else {
      if (!previous.r && r) receiving = t;
      if (previous.l && !l && receiving != null) {
        offset = Math.round((t - receiving) * 1000);
        receiving = undefined;
      }
    }
    previous = l != null && r != null ? {t, l, r} : undefined;
  }
  return offset;
}

// Pair only measured tool frames. The caller has already isolated one device.
// /left/target_pose and /right/target_pose must not substitute for feedback.
const paired = new WeakMap<Signals, Signals[]>();
export function readArms(data: Signals): Signals[] {
  const seen=paired.get(data);
  if (seen) return seen;
  const pair=rows(data.arms);
  const poses=Object.entries(obj(data.$topics));
  const result=["left","right"].map((side,index)=>{
    const id=index===0?"L":"R";
    if (Array.isArray(data.arms)) return pair.find(a=>a.id===id)??{id};
    const candidates=poses.filter(([name])=>name.endsWith("/"+side+"/tool_pose"));
    const value=obj(data[side+"_tool_pose"] ?? (candidates.length===1?candidates[0][1]:undefined));
    const sample=pose(value);
    const rotation=rpy(sample.q);
    const topic=poses.find(([,v])=>v===value)?.[0];
    return {
      id, frame_id:sample.frame, position:sample.p, ns:topic?number(obj(data.$times)[topic]):undefined,
      yaw:rotation && Math.abs(Math.cos(rotation[1]))>1e-6 ? rotation[2] : undefined,
      grip:flag(data[side+"_grip"]),widthM:number(data[side+"_width_m"]),
    };
  });
  paired.set(data,result);
  return result;
}

export function posePairStatus([a,b]:Signals[]) {
  if (!a || !b || !text(a.frame_id) || !text(b.frame_id)) return "noFrame";
  if (a.frame_id!==b.frame_id) return "frameMismatch";
  const left=number(a.ns),right=number(b.ns);
  if ((left!=null || right!=null) && (left==null || right==null || Math.abs(left-right)>100_000_000)) return "outOfSync";
  return "";
}

type Site={p?:Vec; frame?:string; ns?:number};
type MobilePose={base:Site; tool:Site; mount:Site; target:Site; elbow:Site; width?:number; grip?:boolean; speed?:number};
const mobileCache=new WeakMap<Signals,MobilePose>();
export function mobilePose(data:Signals):MobilePose {
  const hit=mobileCache.get(data);
  if (hit) return hit;
  const raw=obj(data.mobile);
  const site=(key:string,field=key+"_pose"):Site=>{
    const explicit=data[field];
    const value=explicit??raw[key];
    const sample=pose(obj(value));
    const topic=explicit!=null?Object.entries(obj(data.$topics)).find(([,v])=>v===value)?.[0]:undefined;
    return {
      p:sample.p??vec(value),
      frame:text(sample.frame)??(explicit==null?text(raw[key+"_frame_id"])??text(raw.frame_id):undefined),
      ns:topic?number(obj(data.$times)[topic]):number(obj(value).ns),
    };
  };
  const result={base:site("base"),tool:site("tool"),mount:site("shoulder","mount_pose"),
    target:site("target"),elbow:site("elbow"),speed:number(data.base_speed_mps??raw.speedMps),
    width:number(data.width_m??raw.widthM),grip:flag(data.grip??raw.grip)};
  mobileCache.set(data,result);
  return result;
}

export function commonPose(a:Site,b:Site) {
  if (!a.frame || a.frame!==b.frame || !a.p || !b.p) return false;
  return a.ns==null && b.ns==null || a.ns!=null && b.ns!=null && Math.abs(a.ns-b.ns)<=100_000_000;
}
