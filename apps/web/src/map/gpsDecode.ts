import { convertCoord, type CoordSystem } from "./geo.ts";
import { isLocationFix, isNavSatFix, isProto, type GpsFields, type GpsPoint } from "./gps.ts";
import type { ChannelLike } from "../panels/registry";

export interface GpsRequest {
  channel: ChannelLike;
  fields: GpsFields;
  crs: CoordSystem;
  first: number;
  last: number;
  limit: number;
}
export interface GpsPage {
  points: GpsPoint[];
  invalidTimes: number[];
  overflow?: boolean;
}
export type ReadWindow = (method: "query_messages" | "numeric_series", args: [number, number, number, string, string | number]) => Promise<string>;
export const blankPage = (): GpsPage => ({ points: [], invalidTimes: [] });

function numberAt(data: unknown, path?: string) {
  if (!path || !data || typeof data !== "object") return;
  let value: unknown = data;
  const fields = path.replace(/\[(\d+)\]/g, ".$1").split(".");
  for (const k of fields) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, k)) return;
    value = (value as Record<string, unknown>)[k];
  }
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

// Radius of the one-sigma horizontal major axis, in metres. Unknown or
// malformed covariance is not evidence of a zero-error GPS fix.
function accuracyOf(data: unknown) {
  const kind = numberAt(data, "position_covariance_type");
  if (kind == null || ![1, 2, 3].includes(kind)) return;
  const e = numberAt(data, "position_covariance.0"), n = numberAt(data, "position_covariance.4");
  const cross = kind === 2 ? 0 : numberAt(data, "position_covariance.1");
  if (e == null || n == null || cross == null || e < 0 || n < 0 || e * n < cross * cross) return;
  return Math.sqrt((e + n + Math.hypot(e - n, 2 * cross)) / 2);
}

function navSatFix(bytes: Uint8Array, ros1: boolean) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!ros1 && (bytes[0] !== 0 || (bytes[1] !== 1 && bytes[1] !== 0))) throw Error();
  const le = ros1 || bytes[1] === 1;
  // ROS1 seq+stamp or CDR encapsulation+stamp, followed by frame_id.
  let pos = 16 + view.getUint32(12, le);
  const status = view.getInt8(pos++);
  if (!ros1) pos += pos % 2;
  pos += 2; // service flags
  if (!ros1) pos = 4 + Math.ceil((pos - 4) / 8) * 8;
  function f64() {
    const v = view.getFloat64(pos, le);
    pos += 8;
    return v;
  }
  return {
    status: { status }, latitude: f64(), longitude: f64(), altitude: f64(),
    position_covariance: Array.from({ length: 9 }, f64),
    position_covariance_type: view.getUint8(pos),
  };
}

// Read only requested numeric field numbers. Unknown embedded messages are
// skipped, not interpreted as strings or traversed recursively.
function protoFields(bytes: Uint8Array, paths: string[], location: boolean): Record<string, unknown> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fields: Record<string, unknown> = {};
  const cov: number[] = [];
  let pos = 0;
  function varint() {
    let n = 0;
    for (let i = 0; i < 10 && pos < bytes.length; i++) {
      const b = bytes[pos++];
      n += (b & 127) * 2 ** (7 * i);
      if (!(b & 128)) return n;
    }
    throw Error();
  }
  while (pos < bytes.length) {
    const tag = varint();
    if (tag < 8 || tag > 0xffffffff) throw Error();
    const key = String(tag >>> 3);
    switch (tag & 7) {
      case 0: {
        const value = varint();
        if (Number.isSafeInteger(value)) fields[key] = value;
        break;
      }
      case 1: {
        const value = view.getFloat64(pos, true);
        if (location && key === "4") cov.push(value);
        else fields[key] = value;
        pos += 8;
        break;
      }
      case 5: fields[key] = view.getFloat32(pos, true); pos += 4; break;
      case 2: {
        const len = varint(), end = pos + len;
        if (end > bytes.length) throw Error();
        if (location && key === "4" && len === 72) {
          for (let i = pos; i < end; i += 8) cov.push(view.getFloat64(i, true));
        } else {
          const nested = paths.filter(p => p.startsWith(key + ".")).map(p => p.slice(key.length + 1));
          if (nested.length) fields[key] = protoFields(bytes.subarray(pos, end), nested, false);
        }
        pos = end;
        break;
      }
      default: throw Error();
    }
  }
  if (location) {
    fields.latitude = fields["1"];
    fields.longitude = fields["2"];
    fields.altitude = fields["3"];
    fields.heading = fields["10"];
    fields.position_covariance_type = fields["5"];
    if (cov.length === 9) fields.position_covariance = cov;
    const v = fields["11"] as Record<string, unknown> | undefined;
    if (v) fields.velocity = { x: v["1"], y: v["2"], z: v["3"] };
  }
  return fields;
}

const decoder = new TextDecoder();
export function decodeGpsMessage(bytes: Uint8Array, { channel, fields }: GpsRequest): unknown {
  if (isProto(channel)) {
    const paths = Object.values(fields).filter(p => p && p.length <= 128);
    if (isLocationFix(channel)) paths.push("11.1", "11.2", "11.3");
    return protoFields(bytes, paths, isLocationFix(channel));
  }
  if (isNavSatFix(channel) && /^(?:cdr|ros1)$/i.test(channel.encoding)) {
    return navSatFix(bytes, channel.encoding.toLowerCase() === "ros1");
  }
  return JSON.parse(decoder.decode(bytes));
}

export function readGpsPoint(request: GpsRequest, data: unknown, t: number, stampNs?: string): GpsPoint | undefined {
  const { fields, channel, crs } = request;
  const lat = numberAt(data, fields.lat), lon = numberAt(data, fields.lon);
  if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !Number.isFinite(t)) return;
  const status = isNavSatFix(channel) ? numberAt(data, "status.status") : undefined;
  if (status !== undefined && status < 0) return;
  const point: GpsPoint = { t, ...convertCoord({ lat, lon }, crs, "wgs84") };
  if (stampNs && /^[0-9]{1,20}$/.test(stampNs)) point.stampNs = stampNs;
  for (const field of ["alt", "speed", "heading", "quality", "accuracy"] as const) {
    const v = numberAt(data, fields[field]);
    if (v != null && (field !== "accuracy" || v >= 0)) point[field] = v;
  }
  if (isNavSatFix(channel) || isLocationFix(channel)) {
    if (fields.accuracy === undefined) {
      const accuracy = accuracyOf(data);
      if (accuracy != null) point.accuracy = accuracy;
    }
    if (isLocationFix(channel) && fields.speed === undefined) {
      const x = numberAt(data, "velocity.x"), y = numberAt(data, "velocity.y");
      if (x != null && y != null) point.speed = Math.hypot(x, y);
    }
  }
  return point;
}

function decodePage(req: GpsRequest, json: string): GpsPage {
  // The WASM envelope has integer ns. Preserve the decimal representation
  // before JSON.parse rounds Unix timestamps to binary64.
  const { messages } = JSON.parse(json.replace(/"t":([0-9]+)(?=,"size"|,"base64")/g, '"t":"$1"')) as
    { messages: { t: string | number; base64?: string; value?: unknown }[] };
  const page = blankPage();
  if (messages.length > req.limit) return { ...page, overflow: true };
  for (const m of messages) {
    const t = Number(m.t);
    try {
      const data = m.base64 == null ? m.value :
        decodeGpsMessage(Uint8Array.from(atob(m.base64), c => c.charCodeAt(0)), req);
      const p = readGpsPoint(req, data, t, typeof m.t === "string" ? m.t : undefined);
      if (p) { page.points.push(p); continue; }
    } catch { /* Drop only the invalid fix, never a subsequent valid fix. */ }
    page.invalidTimes.push(t);
  }
  return page;
}

// Custom ROS schemas are decoded by xv-rosmsg. Align numeric paths against
// record timestamps; missing values in one field must not shift the rest.
async function columns(req: GpsRequest, read: ReadWindow): Promise<GpsPage> {
  const query = async (path: string) => JSON.parse(await read("numeric_series", [req.channel.id, req.first, req.last, path, ""])) as
    { times: number[]; values: (number | null)[] };
  const { times } = await query("__size");
  const page = blankPage();
  if (times.length > req.limit) return { ...page, overflow: true };
  if (!times.length) return page;
  const values: Record<string, number>[] = Array.from({ length: times.length }, () => ({}));
  const fields: GpsFields = {};
  const nav = isNavSatFix(req.channel);
  for (const field of ["lat", "lon", "alt", "heading", "speed", "quality", "accuracy"] as const) {
    const path = req.fields[field];
    if (!path) continue;
    const sample = await query(path.replace(/\[(\d+)\]/g, ".$1"));
    fields[field] = field;
    // Numeric projections may omit a field entirely. A partial run at
    // duplicate log times has no row identity. Never combine coordinates
    // from different fixes or silently attach a status to the wrong fix.
    for (let i = 0, j = 0; i < times.length;) {
      const t = times[i];
      let end = i + 1;
      while (end < times.length && times[end] === t) end++;
      while (j < sample.times.length && sample.times[j] < t) j++;
      const first = j;
      while (j < sample.times.length && sample.times[j] === t) j++;
      if (j-first === end-i) {
        for (let k = i; k < end; k++) {
          const v = sample.values[first+k-i];
          if (v != null) values[k][field] = v;
        }
      }
      i = end;
    }
  }
  const flat = { ...req, fields };
  for (let i = 0; i < times.length; i++) {
    const p = nav && values[i].quality < 0 ? undefined : readGpsPoint(flat, values[i], times[i]);
    if (p) page.points.push(p);
    else page.invalidTimes.push(times[i]);
  }
  return page;
}

export async function gpsPage(req: GpsRequest, read: ReadWindow, mode: "columns" | "objects" | "auto" = "auto"): Promise<GpsPage> {
  if (mode === "columns" || (mode === "auto" && !isNavSatFix(req.channel) && !isProto(req.channel) && !/json/i.test(req.channel.encoding)))
    return columns(req, read);
  const json = await read("query_messages", [req.channel.id, req.first, req.last, "", req.limit + 1]);
  const page = decodePage(req, json);
  if (mode === "auto" && !page.overflow && !page.points.length && page.invalidTimes.length && isProto(req.channel) &&
    !isLocationFix(req.channel) && req.channel.paths?.includes(req.fields.lat!)) {
    const typed = await columns(req, read);
    if (typed.points.length) return typed;
  }
  return page;
}
