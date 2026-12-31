import type { Signals } from "../types";

export type XY = [number, number];
export type XYZ = [number, number, number];
export const rad = Math.PI / 180;
export const wrap = (degrees: number) => ((degrees % 360) + 360) % 360;
export const delta = (degrees: number) => wrap(degrees + 180) - 180;
export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
export const valid = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
export const num = (n: unknown) => valid(n) ? n : undefined;
export const object = (v: unknown): Signals => v && typeof v === "object" && !Array.isArray(v) ? v as Signals : {};
export const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
export const speedAngle = (east: number, north: number) => Math.hypot(east, north) > 1e-6
  ? wrap(Math.atan2(east, north) / rad) : undefined;
export function fix(source: Signals): XY | undefined {
  const { lat, lon } = source;
  if (valid(lat) && Math.abs(lat) <= 90 && valid(lon) && Math.abs(lon) <= 180) return [lon, lat];
}

/** A missing waypoint breaks a segment. Never interpret a local MAVROS x/y or
 * a non-navigation command as a geodetic destination. Keep original indices. */
export function mission(data: Signals) {
  const origin = fix(object(data.home));
  const points = list(data.waypoints).slice(0,500).map(item=>{
    const row = object(item);
    if (row.valid === false) return;
    if (row.x_lat != null || row.y_long != null) {
      if (row.command !== 16 || !valid(row.frame) || ![0,3,5,6,10,11].includes(row.frame)) return;
      return fix({lat:row.x_lat,lon:row.y_long});
    }
    return fix(row);
  });
  return {origin,points};
}

// Local east/north tangent approximation. Reject positions unsuitable for local analysis.
export function offset(from?: XY, to?: XY): XY | undefined {
  if (!from || !to || Math.abs(from[1]) > 89) return;
  const north = (to[1] - from[1]) * 111195;
  const east = delta(to[0] - from[0]) * 111195 * Math.cos((to[1] + from[1]) * 0.5 * rad);
  if (Math.hypot(east, north) <= 50000) return [east, north];
}

// Input quaternions rotate body to world. Return FRD roll/pitch, true heading from north.
export function attitude(q: unknown, frame: "NED" | "ENU"): Signals {
  const o = object(q);
  const parts = frame === "NED" ? list(q) : [o.w, o.x, o.y, o.z];
  if (parts.length !== 4 || !parts.every(valid)) return {};
  const norm = Math.hypot(...parts);
  if (Math.abs(norm - 1) > .02 || !valid(norm)) return {};
  const [w, x, y, z] = parts.map(v => v / norm);
  const sinPitch = clamp(2 * (w * y - z * x), -1, 1);
  const pitch_deg = Math.asin(sinPitch) / rad * (frame === "NED" ? 1 : -1);
  if (Math.abs(sinPitch) > 1 - 1e-9) return {pitch_deg};
  const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)) / rad;
  return {
    roll_deg: Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)) / rad,
    pitch_deg, heading_deg: wrap(frame === "NED" ? yaw : 90 - yaw),
  };
}

function speed(east: unknown, north: unknown, up: unknown): Signals {
  return {
    ...(valid(east) && valid(north) && { groundspeed_mps: Math.hypot(east, north), cog_deg: speedAngle(east, north) }),
    climb_mps: num(up),
  };
}

function topicValues(topic: string, s: Signals): Signals {
  const name = topic.toLowerCase().replace(/_v\d+$/, "");
  if (name.endsWith("/fmu/out/vehicle_attitude")) return attitude(s.q, "NED");
  if (name.endsWith("/fmu/out/vehicle_local_position")) {
    return {
      ...speed(s.v_xy_valid ? s.vy : undefined, s.v_xy_valid ? s.vx : undefined,
        s.v_z_valid && valid(s.vz) ? -s.vz : undefined),
      agl_m: s.dist_bottom_valid ? s.dist_bottom : undefined,
    };
  }
  if (name.endsWith("/fmu/out/vehicle_global_position")) return {
    ...(s.lat_lon_valid !== false && {lat: num(s.lat), lon: num(s.lon)}),
    altitude_m: s.alt_valid !== false ? num(s.alt) : undefined,
    altitude_ref: s.alt_valid !== false && valid(s.alt) ? "msl" : undefined,
  };
  if (name.endsWith("/fmu/out/airspeed_validated")) return {airspeed_mps: num(s.true_airspeed_m_s)};
  if (name.endsWith("/fmu/out/vehicle_land_detected")) return {landed: s.landed};
  if (name.endsWith("/fmu/out/vehicle_status")) return {
    mode: s.nav_state, requested_mode: s.nav_state_user_intention,
    armed: s.arming_state === 2 ? true : s.arming_state === 1 ? false : undefined, failsafe: s.failsafe,
  };
  if (name.endsWith("/fmu/out/vehicle_gnss") || name.endsWith("/fmu/out/vehicle_gps_position")) {
    return {sats: num(s.satellites_used), fix_type: num(s.fix_type)};
  }
  if (name.endsWith("/fmu/out/home_position") && s.valid_hpos) return {
    home: {lat: s.lat, lon: s.lon, ...(s.valid_alt===true && valid(s.alt) && {altitude_m:s.alt, altitude_ref:"msl"})},
  };
  if (name.endsWith("/fmu/out/input_rc") && !s.rc_lost && !s.rc_failsafe) {
    return {rc_raw: list(s.values).slice(0, num(s.channel_count))};
  }
  if (name.endsWith("/fmu/out/wind") && valid(s.windspeed_east) && valid(s.windspeed_north)) {
    return {wind_mps: Math.hypot(s.windspeed_east, s.windspeed_north),
      wind_from_deg: speedAngle(-s.windspeed_east, -s.windspeed_north)};
  }
  if (name.endsWith("/ap/geopose/filtered")) {
    const pose = object(s.pose);
    const {latitude, longitude} = object(pose.position);
    return {lat: num(latitude), lon: num(longitude), ...attitude(pose.orientation, "ENU")};
  }
  if (name.endsWith("/ap/pose/filtered") || name.endsWith("/mavros/local_position/pose")) {
    return attitude(object(s.pose).orientation, "ENU");
  }
  if (name.endsWith("/ap/twist/filtered") || name.endsWith("/mavros/local_position/velocity_local")) {
    const {x,y,z} = object(object(s.twist).linear);
    return speed(x,y,z);
  }
  if (name.endsWith("/ap/airspeed")) {
    const {x,y,z} = object(s.vector);
    return valid(x) && valid(y) && valid(z) ? {airspeed_mps: Math.hypot(x,y,z)} : {};
  }
  if (name.endsWith("/mavros/global_position/global") || name.endsWith("/ap/navsat/navsat0")) {
    const status = num(object(s.status).status);
    return status != null && status < 0 ? {} : {lat: num(s.latitude), lon: num(s.longitude)};
  }
  if (name.endsWith("/mavros/imu/data") && list(s.orientation_covariance)[0] !== -1) {
    return attitude(s.orientation, "ENU");
  }
  if (name.endsWith("/mavros/global_position/rel_alt")) return { relative_alt_m: num(s.data) };
  if (name.endsWith("/mavros/state")) return {mode: s.mode, armed: s.armed};
  if (name.endsWith("/mavros/rc/in")) return {rc_raw: s.channels};
  if (name.endsWith("/mavros/home_position/home")) {
    const geo = object(s.geo);
    return {home:{lat:geo.latitude,lon:geo.longitude}};
  }
  if (name.endsWith("/mavlink/home_position")) return {home:s.home??{lat:s.home_lat,lon:s.home_lon}};
  if (name.endsWith("/mavlink/extended_sys_state")) {
    return {landed:s.landed_state===1?true:s.landed_state===2?false:undefined};
  }
  if (name.endsWith("/mavros/vfr_hud")) return {
    airspeed_mps: num(s.airspeed), groundspeed_mps: num(s.groundspeed), altitude_m: num(s.altitude),
    climb_mps: num(s.climb),
  };
  return {};
}

// Signal K vessel paths use metres, seconds and radians. Accept one vessel at a time.
function signalK(source: Signals): Signals {
  const get = (key: string) => {
    const node = source[key] ?? key.split(".").reduce<unknown>((v, k) => object(v)[k], source);
    return object(node).value ?? node;
  };
  const degrees = (key: string) => {
    const value = get(key);
    return valid(value) ? value / rad : undefined;
  };
  const position = object(get("navigation.position"));
  const depth = num(get("environment.depth.belowTransducer"));
  return {
    lat: position.latitude, lon: position.longitude, heading_deg: degrees("navigation.headingTrue"),
    magnetic_heading_deg: degrees("navigation.headingMagnetic"), cog_deg: degrees("navigation.courseOverGroundTrue"),
    turn_dps: degrees("navigation.rateOfTurn"), groundspeed_mps: get("navigation.speedOverGround"),
    stw_mps: get("navigation.speedThroughWater"), rudder_deg: degrees("steering.rudderAngle"),
    target_rudder_deg: degrees("steering.rudderAngleTarget"), wind_from_deg: degrees("environment.wind.directionTrue"),
    wind_mps: get("environment.wind.speedTrue"), apparent_wind_deg: degrees("environment.wind.angleApparent"),
    apparent_wind_mps: get("environment.wind.speedApparent"),
    ...(valid(depth) && {depth_m: depth, depth_ref: "transducer"}),
  };
}

const normalized = new WeakMap<Signals, Signals>();
/** Only explicit mappings or unambiguous namespaced protocols provide engineering units. */
export function normalize(data: Signals): Signals {
  const cached = normalized.get(data);
  if (cached) return cached;
  const source = data;
  const candidates: Signals = {};
  const conflicts = new Set(list(data.$conflicts));
  const topics = Object.entries(object(data.$topics));
  const mapped = new Set(list(data.$mapped));
  // PX4 uses the same raw field names for the return location and the aircraft.
  // Resolve their meaning before allowing the merged lat/lon into any instrument.
  const home = /\/fmu\/out\/home_position(?:_v\d+)?$/i;
  const aircraft = /\/fmu\/out\/vehicle_global_position(?:_v\d+)?$/i;
  if (topics.some(([topic])=>home.test(topic)||aircraft.test(topic))) {
    const fixes = topics.filter(([topic,row])=>!home.test(topic) && (aircraft.test(topic) ||
      Object.hasOwn(object(row),"lat") || Object.hasOwn(object(row),"lon")));
    const chosen = fixes.length===1 ? fixes[0] : fixes.find(([topic])=>topic===data.$primary);
    const position = chosen && (!aircraft.test(chosen[0]) || object(chosen[1]).lat_lon_valid !== false)
      ? fix(object(chosen[1])) : undefined;
    data = {...data};
    for (const [i,key] of ["lon","lat"].entries()) if (!mapped.has(key)) {
      if (position) data[key] = position[i];
      else delete data[key];
      if (fixes.length) conflicts.add(key);
      else conflicts.delete(key);
    }
  }
  const add = (values: Signals) => {
    for (const [key, value] of Object.entries(values)) {
      if (value == null || mapped.has(key) || Object.hasOwn(data, key) || conflicts.has(key)) continue;
      // A second source for the same quantity needs manual disambiguation.
      if (!Object.hasOwn(candidates, key)) candidates[key] = value;
      else if (candidates[key] !== value) candidates[key] = undefined;
    }
  };
  for (const [topic, payload] of topics) {
    const src = object(payload);
    // A remapped PX4 topic keeps its declared message type. Other sensor
    // arrays named "q" or "values" have no implied frame or calibration.
    const schema=topic===data.$primary ? data.$primarySchema : undefined;
    if (typeof schema==="string" && /^px4_msgs\/(?:msg\/)?VehicleAttitude$/.test(schema)) add(attitude(src.q,"NED"));
    else if (typeof schema==="string" && /^px4_msgs\/(?:msg\/)?InputRc$/.test(schema)) add(topicValues("/fmu/out/input_rc",src));
    else add(topicValues(topic, src));
    if (/signal_?k/i.test(topic)) {
      add(signalK(src));
      for (const update of list(src.updates)) {
        for (const row of list(object(update).values)) {
          const {path, value} = object(row);
          if (typeof path === "string") add(signalK({[path]:value}));
        }
      }
    }
  }
  if (data.navigation || data.steering || data.environment) add(signalK(data));
  const result = Object.keys(candidates).length ? {...data, ...candidates} : data;
  normalized.set(source, result);
  return result;
}

export function targets(data: Signals, expiry: number) {
  const entries = new Map<string, Signals>();
  for (const item of list(data.targets)) {
    const row = object(item);
    if (typeof row.mmsi !== "string" && !valid(row.mmsi)) continue;
    const id = String(row.mmsi).padStart(9, "0");
    if (!/^\d{9}$/.test(id)||id==="000000000") continue;
    const previous = entries.get(id);
    if (!previous || (num(row.age_s) ?? Infinity) < (num(previous.age_s) ?? Infinity)) entries.set(id, row);
  }
  return Array.from(entries, ([id, row]) => {
    const stale = row.valid === false || !valid(row.age_s) || row.age_s < 0 || row.age_s > expiry;
    const rel = stale ? undefined : offset(fix(data), fix(row));
    return {id, row, stale, rel, range: rel && Math.hypot(...rel)};
  });
}

export function velocity(data: Signals): XY | undefined {
  const {cog_deg, groundspeed_mps} = data;
  if (valid(groundspeed_mps) && groundspeed_mps === 0) return [0,0];
  if (valid(cog_deg) && cog_deg >= 0 && cog_deg < 360 && valid(groundspeed_mps) && groundspeed_mps > 0) {
    return [groundspeed_mps * Math.sin(cog_deg * rad), groundspeed_mps * Math.cos(cog_deg * rad)];
  }
}

export function windTo(data:Signals):XY|undefined {
  const {wind_mps:speed,wind_from_deg:from}=data;
  if(valid(speed)&&speed>=0&&valid(from))return [-speed*Math.sin(from*rad),-speed*Math.cos(from*rad)];
}

export function cpa(own: Signals, target: Signals, relative?: XY) {
  const a = velocity(own), b = velocity(target);
  if (!relative || !a || !b) return;
  const vx = b[0] - a[0], vy = b[1] - a[1], vv = vx * vx + vy * vy;
  if (vv < 1e-6) return;
  const seconds = -(relative[0] * vx + relative[1] * vy) / vv;
  if (!(seconds >= -1e-5)) return;
  return { seconds: Math.max(0,seconds), metres: Math.hypot(relative[0] + vx * seconds, relative[1] + vy * seconds) };
}

export function binSpacing(data: Signals) {
  const {bin_m, sample_period_s, sound_speed_mps} = data;
  if (valid(bin_m) && bin_m > 0) return bin_m;
  if (valid(sample_period_s) && sample_period_s > 0 && valid(sound_speed_mps) && sound_speed_mps > 0) {
    const spacing = sample_period_s * sound_speed_mps / 2;
    if (valid(spacing) && spacing>0) return spacing;
  }
}

// Across-track sectors are explicitly measured from nadir, positive to starboard.
// A line of samples or a scalar depth does not supply angle bounds.
export function beamScan(data:Signals) {
  const spacing=binSpacing(data);
  const sectors=list(data.beams);
  if (!spacing||!sectors.length||sectors.length>512) return;
  const count=list(object(sectors[0]).echo).length;
  if(!count||count>8192||!valid(count*spacing)) return;
  const beams:{start:number;end:number;echo:unknown[]}[]=[];
  for(const sector of sectors) {
    const {start_deg:start,end_deg:end,echo}=object(sector);
    if(!valid(start)||!valid(end)||start>=end||start< -90||end>90||!Array.isArray(echo)||echo.length!==count)return;
    beams.push({start,end,echo:echo as unknown[]});
  }
  beams.sort((a,b)=>a.start-b.start);
  if(beams.some((b,i)=>i>0&&beams[i-1].end>b.start))return;
  return {spacing,count,beams};
}

export function sticks(data: Signals, settings: Signals) {
  const norm = list(data.rc);
  const raw = list(data.rc_raw);
  const values = norm.length ? norm : raw;
  const {rcMin, rcMid, rcMax, rcDead = 0} = settings;
  const channels = String(settings.rcChannels ?? (norm.length ? "1,2,3,4" : "")).split(",").map(Number);
  const axes = [0,1,2,3].map(axis => {
    const key = channels[axis];
    if (!Number.isInteger(key) || key === 0) return;
    const value = values[Math.abs(key) - 1];
    if (!valid(value)) return;
    if (norm.length > 0) return Math.abs(value) <= 1 ? value * Math.sign(key) : undefined;
    if (!valid(rcMin) || !valid(rcMid) || !valid(rcMax) || !valid(rcDead) || rcDead < 0
      || rcMin + rcDead >= rcMid || rcMid + rcDead >= rcMax || value < rcMin || value > rcMax) return;
    const v = value - rcMid;
    return Math.sign(key * v) * Math.max(0, Math.abs(v) - rcDead) / ((v > 0 ? rcMax - rcMid : rcMid - rcMin) - rcDead);
  });
  return {axes, values, normalized: norm.length > 0};
}

// Intrinsic ZYX rotations in FRD/NED. All angles are degrees.
function rotate([x,y,z]: XYZ, roll:number, pitch:number, yaw:number): XYZ {
  const sr = Math.sin(rad*roll), cr = Math.cos(rad*roll),
    sp = Math.sin(rad*pitch), cp = Math.cos(rad*pitch), sy = Math.sin(rad*yaw), cy = Math.cos(rad*yaw);
  const r = cr*y-sr*z, s = sr*y+cr*z;
  const forward = cp*x + sp*s;
  return [forward*cy-r*sy,forward*sy+r*cy,cp*s-sp*x];
}

export function footprint(d: Signals) {
  const {heading_deg:yaw, roll_deg:roll, pitch_deg:pitch, gimbal_roll_deg:r, gimbal_pitch_deg:q, gimbal_yaw_deg:y} = d;
  const {fx,fy,cx,cy,width,height,mount,xyz_m} = object(d.camera);
  if (!valid(yaw)||!valid(roll)||!valid(pitch)||!valid(r)||!valid(q)||!valid(y)||
      !valid(fx)||!valid(fy)||!valid(cx)||!valid(cy)||!valid(width)||!valid(height)||Math.min(fx,fy,width,height)<=0||mount!=="body-frd"||
      !Array.isArray(xyz_m)||xyz_m.length!==3||!xyz_m.every(valid)) return;
  const origin = rotate([xyz_m[0],xyz_m[1],xyz_m[2]],roll,pitch,yaw);
  const axis = rotate(rotate([1,0,0],r,q,y),roll,pitch,yaw);
  const corners: XY[] = [[0,0],[width,0],[width,height],[0,height]];
  const rays = corners.map(([u,v]) => rotate(rotate([1,(u-cx)/fx,(v-cy)/fy],r,q,y),roll,pitch,yaw));
  const h = num(d.ground_plane_m);
  if (h == null) return {origin,axis,rays};
  if (h <= origin[2] || rays.some(v=>v[2]<=1e-5)) return {origin,axis,rays, open:true};
  const points = rays.map(([n,e,down]): XY=>[origin[1]+e*(h-origin[2])/down,origin[0]+n*(h-origin[2])/down]);
  return {origin,axis,rays,points};
}
