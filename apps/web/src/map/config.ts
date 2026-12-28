import type { ChannelLike, PanelInstance } from "../panels/registry";
import { gpsCandidates, gpsFields, gpsHeadingUnit, type GpsFields, type GpsPoint } from "./gps.ts";
import type { CoordSystem } from "./geo.ts";

export const fields = ["lat","lon","alt","heading","speed","quality","accuracy"] as const;
export const maxSources = 8;
export const coordSystems = {wgs84:"WGS 84", gcj02:"GCJ-02", bd09:"BD-09"};
export type MapSource = {
  topic?: string;
  channel?: number;
  fields?: GpsFields;
  crs?: CoordSystem;
  headingUnit?: "deg"|"rad";
  speedUnit?: "mps"|"kmh";
};
export function system(value:unknown): CoordSystem {
  return value === "gcj02" || value === "bd09" ? value : "wgs84";
}

function readSource(value:unknown):MapSource {
  if (!value || typeof value!=="object") return {};
  const s=value as MapSource;
  const paths: GpsFields={};
  for (const name of fields) {
    const field=s.fields?.[name];
    if (typeof field==="string") paths[name]=field;
  }
  return {
    channel:typeof s.channel==="number" ? s.channel : undefined,
    topic:typeof s.topic==="string" ? s.topic : undefined,
    fields:Object.keys(paths).length ? paths : undefined,
    crs:system(s.crs),
    headingUnit:s.headingUnit==="deg" || s.headingUnit==="rad" ? s.headingUnit : undefined,
    speedUnit:s.speedUnit==="kmh" ? "kmh" : "mps",
  };
}

export function mapSources(win:PanelInstance, channels:ChannelLike[]) {
  const s=win.settings;
  const extra=Array.isArray(s?.mapExtra) ? s.mapExtra.slice(0,maxSources-1).map(readSource) : [];
  const primary={...readSource(s?.mapPrimary),channel:win.bindId ?? undefined};
  const rows=[primary,...extra].map((source,i)=>{
    const {topic,channel}=source;
    // Saved layouts may be opened against a different recording. Never
    // substitute a different topic just because it reused the channel ID.
    let ch=channels.find(c=>c.id===channel && (!topic || topic===c.topic));
    if (!ch && topic) {
      const matches=channels.filter(c=>c.topic===topic);
      if (matches.length===1) ch=matches[0];
    }
    if (!i && !topic && channel===undefined && !s?.unbound) {
      ch=gpsCandidates(channels).find(c=>!!gpsFields(c).lat);
    }
    const headingUnit=source.headingUnit ?? (ch ? gpsHeadingUnit(ch) : "deg");
    const paths=source.fields && Object.fromEntries(Object.entries(source.fields).map(([k,v])=>[k,v.trim()]));
    return {source,ch,headingUnit,binding:{channel:ch?.id ?? -1,fields:paths,crs:source.crs}};
  });
  return rows;
}
export type MapRow=ReturnType<typeof mapSources>[number];

export function degrees(p:GpsPoint|undefined,row:MapRow) {
  if (p?.heading===undefined) return undefined;
  return ((p.heading*(row.headingUnit==="rad" ? 180/Math.PI : 1))%360+360)%360;
}
export function speedMps(p:GpsPoint|undefined,row:MapRow) {
  return p?.speed===undefined ? undefined : p.speed/(row.source.speedUnit==="kmh" ? 3.6 : 1);
}
export function stale(p:GpsPoint|undefined, ns:number, gap:number) {
  return !!p && (ns-p.t>gap || (p.invalidAfter!==undefined && p.invalidAfter<=ns));
}
export function distanceMeters(a:GpsPoint,b:GpsPoint) {
  const k=Math.PI/180;
  const h=Math.sin((a.lat-b.lat)*k/2)**2+Math.cos(a.lat*k)*Math.cos(b.lat*k)*Math.sin((a.lon-b.lon)*k/2)**2;
  return 12742017.6*Math.asin(Math.min(1,Math.sqrt(h)));
}
export function gapSeconds(value:unknown) {
  return typeof value==="number" && Number.isFinite(value) ? Math.min(600,Math.max(.1,value)) : 3;
}

// Distances are measured on the source WGS84 samples, never on map tiles.
// Repeated timestamps and missing fixes contribute no inferred travel.
export function trackHealth(points: readonly GpsPoint[], gap: number) {
  const breaks: number[] = [];
  let meters = 0, edges = 0, duplicates = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i];
    const dt = a.t === b.t && a.stampNs && b.stampNs
      ? Number(BigInt(b.stampNs) - BigInt(a.stampNs)) : b.t - a.t;
    if (dt === 0) duplicates++;
    if (b.breakBefore || dt > gap) breaks.push(b.t);
    else if (dt > 0) { meters += distanceMeters(a,b); edges++; }
  }
  return {meters: edges ? meters : undefined, duplicates, breaks};
}

export function nextBreak(times: readonly number[], head: number) {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (times[mid] <= head) lo = mid + 1;
    else hi = mid;
  }
  return times[lo] ?? times[0];
}
