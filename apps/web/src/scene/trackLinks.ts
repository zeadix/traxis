import type { ObjectRef } from "./parse";
import type { GpsPoint } from "../map/gps";

export interface TargetBinding {
  topic: string;
  array: string;
  id: string;
  matchId: string;
}
export interface GeoBinding extends TargetBinding {
  lat: string;
  lon: string;
}
export interface SignalBinding extends TargetBinding {
  value: string;
}
export interface TargetCurve {
  path: string;
  topic: string;
  data: { times:number[]; values:(number|null)[]; count:number; min:number; max:number; mean:number };
}
export interface TargetTrack {
  object: ObjectRef;
  source: object;
  route: GpsPoint[];
  gapNs: number;
  curve?: TargetCurve;
  incomplete: boolean;
  ambiguous: number;
  startNs: number;
  endNs: number;
}

export function sameTarget(a?: ObjectRef | null, b?: ObjectRef | null) {
  return !!a && !!b && a.id === b.id && a.channel === b.channel;
}

export function valueAtPath(value: unknown, path: string): unknown {
  if (!path) return value;
  for (const member of path.split(".")) {
    if (!member || !value || typeof value !== "object" || !Object.hasOwn(value, member)) return;
    value = (value as Record<string,unknown>)[member];
  }
  return value;
}

export function findTarget(value: unknown, binding: TargetBinding, id: string) {
  const rows = binding.array ? valueAtPath(value, binding.array) : Array.isArray(value) ? value : [value];
  if (!Array.isArray(rows) || rows.length > 5000) return { ambiguous:false, invalid:true };
  let match: unknown;
  for (const row of rows) {
    const key = valueAtPath(row, binding.id);
    if ((typeof key === "string" || (typeof key === "number" && Number.isSafeInteger(key))) && String(key) === id) {
      if (match !== undefined) return { ambiguous:true, invalid:false };
      match = row;
    }
  }
  return {value:match, ambiguous:false, invalid:false};
}

export function targetNumber(value: unknown, path: string) {
  const n = valueAtPath(value,path);
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

export function targetCurve(topic:string, path:string, times:number[], values:(number|null)[]):TargetCurve|undefined {
  let min=Infinity,max=-Infinity,sum=0,count=0;
  for (const n of values) {
    if (n === null) continue;
    min=Math.min(min,n);max=Math.max(max,n);sum+=n;count++;
  }
  if (count) return {topic,path,data:{times,values,min,max,count,mean:sum/count}};
}

export const targetKey=(object:ObjectRef)=>object.channel+":"+object.id;
