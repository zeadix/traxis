import type { ChannelLike } from "../panels/registry";
import type { CoordSystem } from "./geo";

export const gpsWindowNs = 300_000_000_000;

export type GpsField = "lat" | "lon" | "alt" | "heading" | "speed" | "quality" | "accuracy";
export type GpsFields = Partial<Record<GpsField, string>>;
export interface GpsBinding {
  channel: number;
  fields?: GpsFields;
  crs?: CoordSystem;
}
export interface GpsPoint {
  /** Record time in ns, never the GPS header or the timestamp of the last seek. */
  t: number;
  /** Original decimal nanoseconds when the XVP message reader supplied them. */
  stampNs?: string;
  lat: number;
  lon: number;
  alt?: number;
  heading?: number;
  speed?: number;
  quality?: number;
  accuracy?: number;
  breakBefore?: boolean;
  invalidAfter?: number;
}
export interface GpsTrack {
  points: GpsPoint[];
  loading: boolean;
  error?: "fields" | "read" | "missing" | "invalid";
  invalid: number;
  invalidTimes: number[];
}

// A matching class name in an unrelated package is not evidence that it uses
// the same wire layout. Custom packages still use their own declared paths.
export const isNavSatFix = (c: ChannelLike) => /^\.?(?:sensor_msgs[/.](?:msg[/.])?)?NavSatFix$/i.test(c.schemaName ?? "");
export const isLocationFix = (c: ChannelLike) => /^\.?(?:foxglove(?:_msgs)?[/.](?:msg[/.])?)?LocationFix$/i.test(c.schemaName ?? "");
export const isProto = (c: ChannelLike) => /^proto(buf)?$/i.test(c.encoding);

const aliases: Record<GpsField, string[]> = {
  lat: ["latitude", "lat", "latdeg", "latitudedeg", "latitudedegrees"],
  lon: ["longitude", "lon", "lng", "long", "londeg", "lngdeg", "longitudedeg", "longitudedegrees"],
  alt: ["altitude", "alt", "altitudem", "height", "heightm"],
  heading: ["heading", "headingdeg", "headingrad", "bearing", "course", "courseoverground"],
  speed: ["speed", "speedmps", "groundspeed", "groundspeedmps", "speedms", "velocity"],
  quality: ["fixquality", "fixstatus", "fixtype", "quality", "status"],
  accuracy: ["horizontalaccuracy", "horizontalaccuracym", "hacc", "accuracy", "accuracym"],
};
const fieldNames = Object.keys(aliases) as GpsField[];
const norm = (s: string) => s.toLowerCase().replace(/[_ -]/g, "");

export function gpsPaths(ch: ChannelLike): string[] {
  const standard = isNavSatFix(ch) ? ["latitude", "longitude", "altitude", "status.status"] :
    isLocationFix(ch) ? ["latitude", "longitude", "altitude", "heading", "velocity.x", "velocity.y", "velocity.z"] : [];
  return [...new Set([...standard, ...(ch.paths ?? [])])];
}

/** Use both coordinates from one object, never pair origin.lat with target.lon. */
export function gpsFields(ch: ChannelLike): GpsFields {
  const paths = gpsPaths(ch);
  const groups = new Map<string, GpsFields>();
  for (const path of paths) {
    const split = path.lastIndexOf(".") + 1;
    const parent = path.slice(0, split);
    const leaf = norm(path.slice(split));
    const key = fieldNames.find(k => aliases[k].includes(leaf));
    if (!key) continue;
    const fields = groups.get(parent) ?? {};
    const old = fields[key];
    if (!old || aliases[key].indexOf(leaf) < aliases[key].indexOf(norm(old.slice(split)))) fields[key] = path;
    groups.set(parent, fields);
  }
  // Mission records can include a home or target position while the receiver
  // has no fix. Offer those paths for manual selection only.
  const pairs = [...groups].filter(([prefix, pair]) => pair.lat && pair.lon && !/(?:^|\.)(home|waypoints?|targets?)\./i.test(prefix));
  const root = groups.get("") ?? {};
  const selected = root.lat && root.lon ? root : pairs.length === 1 ? pairs[0][1] : undefined;
  if (!selected) return {};
  const fields = { ...root, ...selected };
  if (isNavSatFix(ch)) fields.quality = "status.status";
  return fields;
}

export function gpsHeadingUnit(ch: ChannelLike): "rad" | "deg" {
  return isLocationFix(ch) || /rad$/i.test(gpsFields(ch).heading ?? "") ? "rad" : "deg";
}

/** Weak name hints can be offered for manual mapping; they must never invent paths. */
export function gpsCandidates(channels: readonly ChannelLike[]): ChannelLike[] {
  return channels.map(c => {
    if (c.kind === "video" || c.kind === "image" || c.kind === "audio" || c.kind === "pointcloud")
      return { c, score: 0 };
    const standard = isNavSatFix(c) || isLocationFix(c);
    const pair = !!gpsFields(c).lat && !/\/(?:home_position|waypoints)\b/i.test(c.topic);
    const hint = /(?:^|[/_.-])(?:gps|gnss|rtk|navsat|fix|location|localization|geopoint)(?:$|[/_.-])/i.test(c.topic);
    return { c, score: standard ? 8 : (pair ? 4 : 0) + (hint ? 1 : 0) };
  }).filter(x => x.score).sort((a, b) => b.score - a.score).map(x => x.c);
}

/** Latest sample at or before the playhead. Does not snap forward over a gap. */
export function gpsIndex(points: readonly GpsPoint[], timeNs: number): number {
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (points[mid].t <= timeNs) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export function gpsAt(points: readonly GpsPoint[], timeNs: number): GpsPoint | undefined {
  return points[gpsIndex(points, timeNs)];
}

/** Apply gap markers without mutating samples shared by other panels or pages. */
export function gpsTrack(points: GpsPoint[], invalidTimes: number[], loading = false): GpsTrack {
  let j = 0, previous = -Infinity;
  const ordered = points.map((p, i) => {
    while (j < invalidTimes.length && invalidTimes[j] <= p.t) previous = invalidTimes[j++];
    const breakBefore = i > 0 && previous > points[i - 1].t;
    const invalidAfter = j < invalidTimes.length && invalidTimes[j] < (points[i + 1]?.t ?? Infinity) ? invalidTimes[j] : undefined;
    if (!!p.breakBefore === breakBefore && p.invalidAfter === invalidAfter) return p;
    return { ...p, breakBefore, invalidAfter };
  });
  return {
    points: ordered, invalidTimes, invalid: invalidTimes.length, loading,
    error: !loading && !points.length && invalidTimes.length ? "invalid" : undefined,
  };
}
