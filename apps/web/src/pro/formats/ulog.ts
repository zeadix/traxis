import { Records, deg, reject, text, wrap, type Fields } from "./records.ts";
import { attitude } from "./mavlink.ts";

// PX4 ULog definitions are part of the recording. Resolve nested fields on
// subscription, as formats may reference types defined later in the stream.
type Reader = (view: DataView, offset: number) => unknown;
interface Layout { bytes: number; required: number; read: Reader }
const integer = (x: bigint) => Number.isSafeInteger(Number(x)) ? Number(x) : x.toString();
const scalar = new Map<string, [number, Reader]>([
  ["uint8_t", [1,(v,i)=>v.getUint8(i)]], ["int8_t", [1,(v,i)=>v.getInt8(i)]],
  ["bool", [1,(v,i)=>!!v.getUint8(i)]], ["char", [1,(v,i)=>String.fromCharCode(v.getUint8(i))]],
  ["uint16_t", [2,(v,i)=>v.getUint16(i,true)]], ["int16_t", [2,(v,i)=>v.getInt16(i,true)]],
  ["uint32_t", [4,(v,i)=>v.getUint32(i,true)]], ["int32_t", [4,(v,i)=>v.getInt32(i,true)]],
  ["uint64_t", [8,(v,i)=>integer(v.getBigUint64(i,true))]], ["int64_t", [8,(v,i)=>integer(v.getBigInt64(i,true))]],
  ["float", [4,(v,i)=>v.getFloat32(i,true)]], ["double", [8,(v,i)=>v.getFloat64(i,true)]],
]);

function layoutOf(name: string, definitions: Map<string,string>, cache: Map<string,Layout>, depth = 0): Layout {
  const cached = cache.get(name);
  if (cached) return cached;
  const primitive = scalar.get(name);
  if (primitive) return {bytes:primitive[0], required:primitive[0], read:primitive[1]};
  const definition = definitions.get(name);
  if (depth > 8 || !definition) reject();
  const members: {field:string; read:Reader}[] = [];
  let bytes = 0, required = 0;
  for (const field of definition.split(";")) {
    if (!field.trim()) continue;
    const parts = /^(\w+)(?:\[(\d+)\])?\s+(\w+)$/.exec(field.trim());
    if (!parts || members.length > 1024) reject();
    const [, kind, length, key] = parts;
    const count = Number(length ?? 1);
    if (count < 1 || count > 8192 || key.length>128 || members.some(m=>m.field===key)) reject();
    const nested = layoutOf(kind, definitions, cache, depth+1);
    const offset = bytes;
    bytes += nested.bytes * count;
    if (bytes > 65535) reject();
    if (key.startsWith("_padding")) continue;
    required = bytes;
    const read: Reader = (v,i) => {
      if (!length) return nested.read(v,i+offset);
      if (kind === "char") return text.decode(new Uint8Array(v.buffer,v.byteOffset+i+offset,count)).split("\0")[0];
      return Array.from({length:count}, (_,n)=>nested.read(v,i+offset+n*nested.bytes));
    };
    members.push({field:key, read});
  }
  if (!bytes) reject();
  const result: Layout = { bytes, required, read(v,i) {
    const value: Fields = Object.create(null);
    for (const member of members) value[member.field] = member.read(v,i);
    return value;
  }};
  cache.set(name,result);
  return result;
}

function normalize(name:string, s:Fields):Fields {
  const valid = (key:string) => typeof s[key] === "number" && Number.isFinite(s[key]);
  switch (name) {
    case "vehicle_attitude":
      return Array.isArray(s.q) && s.q.length === 4 ? attitude(s.q) : {};
    case "vehicle_status":
      return {mode:s.nav_state, armed:s.arming_state===2 ? true : s.arming_state===1 ? false : undefined};
    case "vehicle_global_position":
      return {altitude_m:s.alt_valid === false ? undefined : s.alt,
        ...(s.lat_lon_valid === false ? {raw_lat:s.lat, raw_lon:s.lon, lat:undefined, lon:undefined} : {})};
    case "vehicle_local_position":
      return {
        groundspeed_mps:s.v_xy_valid && valid("vx") && valid("vy") ? Math.hypot(Number(s.vx),Number(s.vy)) : undefined,
        climb_mps:s.v_z_valid && valid("vz") ? -Number(s.vz) : undefined,
        heading_deg:valid("heading") && s.heading_good_for_control !== false ? wrap(deg*Number(s.heading)) : undefined,
        agl_m:s.dist_bottom_valid ? s.dist_bottom : undefined,
      };
    case "sensor_gps": case "vehicle_gps_position":
      return {sats:s.satellites_used};
    case "input_rc":
      return {rc_raw:Array.isArray(s.values) && !s.rc_lost && !s.rc_failsafe ? s.values.slice(0,Number(s.channel_count ?? s.values.length)) : undefined};
    case "airspeed_validated":
      return {airspeed_mps:s.true_airspeed_m_s};
    case "battery_status":
      return {battery_pct:valid("remaining") && Number(s.remaining)>=0 ? Number(s.remaining)*100 : undefined};
    default: return {};
  }
}

export function ulog(data: Uint8Array, records: Records) {
  if (data.length < 16 || ![85,76,111,103,1,18,53].every((b,i)=>data[i]===b)) reject();
  if (data[7] > 1) reject("unsupported");
  const definitions = new Map<string,string>();
  const cache = new Map<string,Layout>();
  const subscriptions = new Map<number,{name:string; topic:string; layout:Layout; last?:bigint}>();
  const input = new DataView(data.buffer,data.byteOffset,data.byteLength);
  for (let pos=16; pos<data.length;) {
    if (pos+3 > data.length) reject();
    const len = input.getUint16(pos,true), type = String.fromCharCode(data[pos+2]);
    pos += 3;
    if (pos + len > data.length) reject();
    const view = new DataView(input.buffer,input.byteOffset+pos,len);
    const end = pos+len, string = (skip=0) => text.decode(data.subarray(pos+skip,end)).replace(/\0+$/, "");
    switch (type) {
      case "B":
        // Appended sections require independent damage recovery. Reject this
        // flag rather than treating unrelated bytes as continuous samples.
        if (len < 40 || data.subarray(pos+8,pos+16).some(b=>b!==0)) reject("unsupported");
        break;
      case "F": {
        const descriptor = string(), colon = descriptor.indexOf(":");
        const name = descriptor.slice(0,colon);
        if (colon<=0 || !/^\w{1,128}$/.test(name) || definitions.size >= 4096 || definitions.has(name)) reject();
        definitions.set(name,descriptor.slice(colon+1));
        break;
      }
      case "A": {
        if (len < 4) reject();
        const id = view.getUint16(1,true), instance = view.getUint8(0), name=string(3);
        if (subscriptions.has(id)) reject();
        const topic="/px4/fmu/out/"+name+(instance ? "_"+instance : "");
        subscriptions.set(id,{name,topic,layout:layoutOf(name,definitions,cache)});
        break;
      }
      case "R":
        if (len!==2) reject();
        subscriptions.delete(view.getUint16(0,true));
        break;
      case "D": {
        if (len < 2) reject();
        const sub = subscriptions.get(view.getUint16(0,true));
        if (!sub || len-2 < sub.layout.required || len-2 > sub.layout.bytes) reject();
        const fields = sub.layout.read(view,2) as Fields;
        if (!/^\d+$/.test(String(fields.timestamp))) reject("time");
        const ns = BigInt(String(fields.timestamp))*1000n;
        if (sub.last !== undefined && ns < sub.last) reject("time");
        sub.last=ns;
        records.add(sub.topic,"ulog."+sub.name,ns,"boot",{...fields,...normalize(sub.name,fields)});
        break;
      }
      case "L": case "C": {
        const offset = type==="C" ? 3 : 1;
        if (len < offset+8) reject();
        records.add("/px4/log","ulog.Log",view.getBigUint64(offset,true)*1000n,"boot",
          {severity:view.getUint8(0),message:string(offset+8)});
        break;
      }
      case "I": case "M": case "P": case "Q": case "S": case "O": break;
      default: records.report.unsupported++;
    }
    pos=end;
  }
}
