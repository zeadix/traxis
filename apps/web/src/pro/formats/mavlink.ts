import { Records, deg, reject, text, wrap, type Fields } from "./records.ts";

// MAVLink common.xml. ID -> wire name, CRC extra, v1 size, v2 size.
// https://mavlink.io/en/guide/serialization.html
const defs: Record<number, [string, number, number, number]> = {
  0: ["HEARTBEAT", 50, 9, 9], 1: ["SYS_STATUS", 124, 31, 43],
  24: ["GPS_RAW_INT", 24, 30, 52], 30: ["ATTITUDE", 39, 28, 28],
  31: ["ATTITUDE_QUATERNION", 246, 32, 48], 32: ["LOCAL_POSITION_NED", 185, 28, 28],
  33: ["GLOBAL_POSITION_INT", 104, 28, 28], 36: ["SERVO_OUTPUT_RAW", 222, 21, 37],
  42: ["MISSION_CURRENT", 28, 2, 18], 65: ["RC_CHANNELS", 118, 42, 42],
  74: ["VFR_HUD", 20, 20, 20], 147: ["BATTERY_STATUS", 154, 36, 54],
  231: ["WIND_COV", 105, 40, 40], 242: ["HOME_POSITION", 104, 52, 60],
  245: ["EXTENDED_SYS_STATE", 130, 2, 2], 253: ["STATUSTEXT", 83, 51, 54],
  285: ["GIMBAL_DEVICE_ATTITUDE_STATUS", 137, 40, 49],
};

function checksum(frame: Uint8Array, extra: number) {
  let crc = 0xffff;
  for (let i = 0; i <= frame.length; i++) {
    let t = (i === frame.length ? extra : frame[i]) ^ (crc & 0xff);
    t ^= (t << 4) & 0xff;
    crc = (crc >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4);
  }
  return crc;
}

export function attitude(q: number[]) {
  const norm = Math.hypot(...q);
  if (!Number.isFinite(norm) || Math.abs(norm - 1) > .02) return {};
  const [w, x, y, z] = q.map(n => n / norm);
  return {
    roll_deg: deg * Math.atan2(2*(w*x + y*z), 1 - 2*(x*x + y*y)),
    pitch_deg: deg * Math.asin(Math.max(-1, Math.min(1, 2*(w*y - z*x)))),
    heading_deg: wrap(deg * Math.atan2(2*(w*z + x*y), 1 - 2*(y*y + z*z))),
  };
}

const maybe = (v:number, bad:number, scale=1) => v === bad ? undefined : v * scale;
function payload(id: number, v: DataView): Fields {
  const one = (i:number) => v.getUint8(i);
  const u16 = (i:number) => v.getUint16(i, true);
  const i16 = (i:number) => v.getInt16(i, true);
  const u32 = (i:number) => v.getUint32(i, true);
  const i32 = (i:number) => v.getInt32(i, true);
  const f = (i:number) => v.getFloat32(i, true);
  const q = () => [f(4), f(8), f(12), f(16)];
  const timed = { time_boot_ms: v.byteLength >= 4 ? u32(0) : undefined };
  switch (id) {
    case 0: return {type:one(4), autopilot:one(5), base_mode:one(6), mode:u32(0), armed:!!(one(6)&128), system_status:one(7)};
    case 1: return {voltage_v:maybe(u16(14),65535,.001), current_a:maybe(i16(16),-1,.01), battery_pct:maybe(v.getInt8(30),-1), load_pct:u16(12)/10};
    case 24: {
      const position = one(28) >= 2 ? {lat:i32(8)/1e7, lon:i32(12)/1e7, altitude_m:i32(16)/1000} : {};
      return {time_usec:v.getBigUint64(0,true).toString(), ...position, fix_type:one(28), sats:maybe(one(29),255),
        groundspeed_mps:maybe(u16(24),65535,.01), cog_deg:maybe(u16(26),65535,.01)};
    }
    case 30: return {...timed, roll_deg:deg*f(4), pitch_deg:deg*f(8), heading_deg:wrap(deg*f(12)),
      rollspeed:f(16), pitchspeed:f(20), yawspeed:f(24)};
    case 31: return {...timed, q:q(), ...attitude(q())};
    case 32: return {...timed, x:f(4), y:f(8), z:f(12), vx:f(16), vy:f(20), vz:f(24),
      frame:"NED", groundspeed_mps:Math.hypot(f(16),f(20)), climb_mps:-f(24)};
    case 33: return {...timed, lat:i32(4)/1e7, lon:i32(8)/1e7, altitude_m:i32(12)/1000,
      relative_alt_m:i32(16)/1000, groundspeed_mps:Math.hypot(i16(20),i16(22))/100,
      climb_mps:-i16(24)/100, heading_deg:maybe(u16(26),65535,.01)};
    case 36: return {port:one(20), servo_raw:Array.from({length:8},(_,i)=>u16(4+i*2))};
    case 42: return {mission_seq:u16(0)};
    case 65: return {...timed, rc_raw:Array.from({length:Math.min(one(40),18)},(_,i)=>maybe(u16(4+i*2),65535)), rssi:maybe(one(41),255)};
    case 74: return {airspeed_mps:f(0), groundspeed_mps:f(4), altitude_m:f(8), climb_mps:f(12), heading_deg:i16(16), throttle_pct:u16(18)};
    case 147: return {battery_id:one(32), battery_pct:maybe(v.getInt8(35),-1), current_a:maybe(i16(30),-1,.01),
      temperature_c:maybe(i16(8),32767,.01), voltages_v:Array.from({length:10},(_,i)=>maybe(u16(10+i*2),65535,.001))};
    case 231: return {wind_north:f(8), wind_east:f(12), wind_mps:Math.hypot(f(8),f(12)),
      wind_from_deg:f(8)||f(12) ? wrap(180 + deg*Math.atan2(f(12),f(8))) : undefined};
    case 242: return {home:{lat:i32(0)/1e7,lon:i32(4)/1e7,altitude_m:i32(8)/1e3}};
    case 245: return {vtol_state:one(0), landed_state:one(1), landed:one(1)===1?true:one(1)===2?false:undefined};
    case 253: return {severity:one(0), text:text.decode(new Uint8Array(v.buffer,1,50)).split("\0")[0]};
    case 285: {
      const gimbal = attitude(q());
      return {...timed, gimbal_pitch_deg:gimbal.pitch_deg, gimbal_roll_deg:gimbal.roll_deg,
        gimbal_yaw_deg:gimbal.heading_deg, gimbal_flags:u16(36)};
    }
    default: return {};
  }
}

export function mavlink(data: Uint8Array, tlog: boolean, records: Records) {
  const input = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < data.length;) {
    const start = i + (tlog ? 8 : 0);
    const v2 = data[start] === 0xfd;
    const head = v2 ? 10 : 6;
    const length = data[start+1];
    const flags = v2 ? data[start+2] : 0;
    const end = start + head + length;
    const next = end + 2 + (flags & 1 ? 13 : 0);
    if ((!v2 && data[start] !== 0xfe) || !length || next > data.length || flags & ~1) {
      records.report.skipped++;
      i++;
      continue;
    }
    const id = v2 ? data[start+7] + 256*input.getUint16(start+8,true) : data[start+5];
    const spec = defs[id];
    if (!spec) {records.report.unsupported++; i = next; continue;}
    const [name, extra, legacy, max] = spec;
    if (length > max || (!v2 && length !== legacy) ||
        input.getUint16(end,true) !== checksum(data.subarray(start+1,end), extra)) {
      records.report.skipped++;
      i++;
      continue;
    }
    const system = data[start + (v2 ? 5 : 3)], component = data[start + (v2 ? 6 : 4)];
    // V2 omits trailing zero bytes. Restore them only after validating the wire CRC.
    const restored = new Uint8Array(max);
    restored.set(data.subarray(start+head,end));
    const decoded = payload(id,new DataView(restored.buffer));
    const ns = tlog ? input.getBigUint64(i,false)*1000n
      : typeof decoded.time_boot_ms === "number" ? BigInt(decoded.time_boot_ms)*1_000_000n : undefined;
    const root = "/sys_" + system + (component === 1 ? "" : "_component_" + component);
    const suffix = id === 147 ? "_" + decoded.battery_id : id === 36 ? "_" + decoded.port : "";
    records.add(root+"/mavlink/"+name+suffix, "mavlink."+name, ns, tlog ? "unix" : "boot", {
      ...decoded, system, component, msg_id:id, signature:flags & 1 ? "unverified" : undefined,
      payload_hex:Array.from(data.subarray(start+head,end), n=>n.toString(16).padStart(2,"0")).join(""),
    });
    i = next;
  }
  if (records.report.skipped > 0 && !records.report.clock && !records.report.unclocked) reject("invalid");
}
