import type { Signals } from "../types";

const fix = ["lat", "lon", "heading_deg", "groundspeed_mps", "cog_deg"];
const attitude = ["roll_deg", "pitch_deg", "heading_deg"];
const altitude = ["altitude_m", "relative_alt_m", "agl_m"];
export const fields: Record<string, string[]> = {
  A1: [...attitude, ...altitude, "climb_mps", "airspeed_mps", "groundspeed_mps"],
  A2: [...fix, ...altitude, "target_alt_m", "waypoints", "home"],
  A3: ["mode", "requested_mode", "armed", "sats", "fix_type", "failsafe", "estimator", "landed"],
  A4: [...attitude, "gimbal_pitch_deg", "gimbal_roll_deg", "gimbal_yaw_deg", "camera", "ground_plane_m"],
  M1: [...fix, "magnetic_heading_deg", "stw_mps", "turn_dps"],
  M2: ["rudder_deg", "target_rudder_deg", "port_rpm", "starboard_rpm", "shaft_rpm", "thruster_rpm", "heading_deg", "target_heading_deg", "drive"],
  M3: [...fix, "targets"],
  M4: ["depth_m", "depth_ref", "depth_offset_m", "depth_valid"],
  M5: ["sonar", "beams", "bin_m", "sample_period_s", "sound_speed_mps"],
  C3: ["rc", "rc_raw", "mode", "roll_deg", "pitch_deg", "rudder_deg"],
  C4: ["wind_from_deg", "wind_mps", "apparent_wind_deg", "apparent_wind_mps", "relative_true_wind_deg", "heading_deg"],
};
export const moments: Record<string, number[]> = {
  "quad-flight": [3, 14, 24], "fixed-wing": [4, 14, 25],
  usv: [3, 13, 23], "harbor-ais": [5, 15, 25],
  "gust-flight": [7, 15, 23], shoal: [9, 15, 24],
};

// Everything below is synthetic. No renderer uses this generator for missing fields.
const rad = Math.PI / 180;
const bearing = (east: number, north: number) => (360 + Math.atan2(east, north) / rad) % 360;
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const origin = { lat: 35.2358, lon: -120.9037 };
const airHome = { ...origin, altitude_m: 18, altitude_ref: "msl" };
function gps(east: number, north: number, referenceNorth = 0) {
  const latitude=origin.lat + referenceNorth / 111195;
  return { lat: origin.lat + north / 111195, lon: origin.lon + east / (111195 * Math.cos(latitude * rad)) };
}

function surveyCamera() {
  return { fx: 885, fy: 885, cx: 640, cy: 360, width: 1280, height: 720, mount: "body-frd", xyz_m: [0.15, 0, 0.08] };
}

// A northbound survey with smooth lateral motion. Position, its derivatives,
// and all device readings depend on the requested time only, including scrubs.
function crossTrack(t: number, start: number, end: number, peak: number) {
  if (t <= start || t >= end) return { east: 0, ve: 0, ae: 0 };
  const k = Math.PI / (end - start);
  const x = k * (t - start);
  const s = Math.sin(x), c = Math.cos(x);
  return {
    east: peak * s ** 4,
    ve: 4 * peak * k * s ** 3 * c,
    ae: 4 * peak * k ** 2 * s ** 2 * (3 * c ** 2 - s ** 2),
  };
}

function gustFlight(t: number) {
  const { east, ve, ae } = crossTrack(t, 8, 22, 8);
  const vn = 3.5;
  const wind = 2 + 10 * smooth((t - 7) / 5) * (1 - smooth((t - 16) / 5));
  const relative = 30 - 0.2 * east;
  // Heading stays north. Resolve thrust against gravity and a linear drag
  // term for the air-relative velocity. A westerly gust pushes east.
  const up = 9.81 - 0.2 * ae;
  const forward = 0.16 * vn, right = ae + 0.16 * (ve - wind);
  const pitch = -Math.atan2(forward, up) / rad;
  const roll = Math.atan2(right, Math.hypot(forward, up)) / rad;
  const throttle = 0.48 * Math.sqrt(Math.hypot(forward, right, up) / 9.81);
  const assisted = (s: number) => s >= 11 && s < 21;
  const mode = (s: number) => assisted(s) ? "POSCTL" : "MISSION";
  const airspeed = Math.hypot(ve - wind, vn);
  return {
    deviceType: "quad-flight", ...gps(east, vn * t), cross_track_m: east, home: {...airHome},
    waypoints: Array.from({ length: 6 }, (_, i) => ({ ...gps(0, i * 6 * vn), relative_alt_m: 30 })),
    heading_deg: 0, cog_deg: bearing(ve, vn), groundspeed_mps: Math.hypot(ve, vn), airspeed_mps: airspeed,
    altitude_ref: airHome.altitude_ref, altitude_m: airHome.altitude_m + relative, target_alt_m: 48,
    relative_alt_m: relative, agl_m: relative, climb_mps: -0.2 * ve,
    roll_deg: roll, pitch_deg: pitch, gimbal_roll_deg: -roll, gimbal_pitch_deg: -67 - pitch,
    gimbal_yaw_deg: -Math.atan2(east, 12) / rad, ground_plane_m: relative, camera: surveyCamera(),
    wind_from_deg: 270, wind_mps: wind, apparent_wind_deg: Math.atan2(ve - wind, vn) / rad,
    apparent_wind_mps: airspeed, mode: mode(t), requested_mode: mode(t + 0.25),
    armed: true, landed: false, failsafe: false, fix_type: 3, sats: 19, estimator: "EKF",
    rc: [0, throttle * 2 - 1, assisted(t) ? roll / 35 : 0, assisted(t) ? pitch / 35 : 0, assisted(t) ? -1 : 1, 1],
    motors: Array.from({ length: 4 }, (_, i) => {
      // Front-left, front-right, rear-left, rear-right.
      const command = throttle + (i % 2 ? -roll : roll) / 180 + (i < 2 ? pitch : -pitch) / 160;
      return { id: "M" + (i + 1), rpm: Math.round(command * 11500), current: command * 11,
        command: command * 100, temp: 28 + t / 5 + 3 * command };
    }),
  };
}

function flight(t: number, fixed: boolean) {
  const phase = (at: number) => fixed ? at * 0.16 : Math.PI * 2 * smooth((at - 3) / 26);
  const path = (p: number) => gps((fixed ? 120 : 36) * (1 - Math.cos(p)), (fixed ? 120 : 44) * Math.sin(p));
  const angle = phase(t);
  const rate = (phase(t + 0.001) - phase(t - 0.001)) / 0.002;
  const east = rate * (fixed ? 120 : 36) * Math.sin(angle);
  const north = rate * (fixed ? 120 : 44) * Math.cos(angle);
  const alt = (s: number) => fixed
    ? 42 + 57 * smooth(s / 10) - 68 * smooth((s - 19) / 11)
    : 29 * smooth((s - 1) / 6) - 29 * smooth((s - 23) / 6);
  const height = (s: number) => alt(s - 0.3) * (1 + 0.014 * Math.sin(1.4 * s));
  const relative = height(t);
  // Quad home altitude is the centre of the parked airframe. The landing
  // pad is 10 cm lower, just below the camera's 8 cm downward mount.
  const clearance = relative + (fixed ? 0 : .1);
  const climb = (height(t + 0.001) - height(t - 0.001)) / 0.002;
  const gs = Math.hypot(east, north);
  const course = gs > 1e-5 ? bearing(east, north) : undefined;
  const roll = Math.atan(gs * rate / 9.81) / rad + (fixed ? 4 : gs / 1.7) * Math.sin(t);
  const pitch = fixed ? 3 + Math.atan2(climb, gs) / rad : -gs * 0.8 + climb * 0.22;
  const heading = ((course ?? 0) + Math.min(gs, 4) * Math.sin(t * 0.48) + 360) % 360;
  const armed = fixed || (t >= 0.8 && t < 29.7);
  const throttle = fixed ? 0.62 + 0.025 * climb : !armed ? 0 : 0.46 + 0.035 * climb;
  const mode = fixed ? (t < 9 ? "CLIMB" : t < 24 ? "LOITER" : "APPROACH")
    : t < 1 ? "STANDBY" : t < 6 ? "TAKEOFF" : t < 22 ? "MISSION" : t < 27 ? "RTL" : "LAND";
  return {
    ...path(angle), heading_deg: heading, cog_deg: course, roll_deg: roll, pitch_deg: pitch,
    groundspeed_mps: gs, ...(fixed && { airspeed_mps: 21 + 2 * Math.sin(t * 0.26) }),
    altitude_ref: airHome.altitude_ref, altitude_m: relative + airHome.altitude_m, relative_alt_m: relative,
    altitude_error_m:relative-alt(t),
    agl_m: clearance, target_alt_m: alt(t) + airHome.altitude_m, climb_mps: climb,
    waypoints: Array.from({ length: 6 }, (_, i) => {
      const at = 3 + i * 4.3;
      return { ...path(phase(at)), relative_alt_m: alt(at) };
    }), home: {...airHome},
    gimbal_pitch_deg: -53 + 12 * Math.cos(t * 0.29), gimbal_roll_deg: -roll, gimbal_yaw_deg: 34 * Math.sin(t / 4),
    camera: surveyCamera(),
    ground_plane_m: clearance,
    mode, armed, sats: 16 + Math.round(2 * Math.cos(0.24 * t)), fix_type: 3, estimator: "EKF", failsafe: false,
    landed: relative < 0.02, wind_from_deg: 320 + 12 * Math.sin(t), wind_mps: 3.8 + Math.cos(0.5 * t),
    rc: [Math.sin(0.47 * t) * 0.4, throttle * 2 - 1, roll / 38, pitch / 42, mode === "MISSION" ? 1 : -1, 1],
    motors: Array.from({ length: fixed ? 1 : 4 }, (_, i) => {
      const command = throttle + (fixed || !armed ? 0 : (i % 2 ? 1 : -1) * roll / 180 + (i < 2 ? 1 : -1) * pitch / 160);
      return { id: "M" + (i + 1), rpm: Math.round(command * 11500), current: command * 11,
        command: command * 100, temp: 28 + t / 5 + i * 0.7 };
    }),
  };
}

function sounding(t: number, depth: number, fan: boolean, echoDepth: number) {
  // Simulate a tilted bed, a moving echo and receiver noise. Each beam has
  // its own angular limits and range bins, independent of the scalar readout.
  const echo = (angle:number) => Array.from({ length: 96 }, (_, i) => {
    const range = i * 0.16;
    const path = depth/(Math.cos(angle*rad) - .13*Math.sin(angle*rad));
    const noise = (1 + Math.sin(i * 22.39 + 123 * t + Math.cos(t * 347 + i) + angle)) * 0.036;
    const echoes = 0.81 * Math.exp(-(((range - path) / 0.24) ** 2))
      + 0.54 * Math.exp(-(((range - echoDepth) / 0.18) ** 2) - ((t % 6 - 3 - angle*.037) ** 2) * 2)
      + 0.24 * Math.exp(-range / 0.48);
    return Math.round(Math.min(1, echoes + noise * (range > path ? 2.2 : 1)) * 1000) / 1000;
  });
  const sonar=echo(0);
  const beams=!fan?undefined:Array.from({length:9},(_,i)=>{
    const angle=(i-4)*10;
    return {start_deg:angle-5,end_deg:angle+5,echo:angle===0?sonar:echo(angle)};
  });
  return { depth_m: depth, depth_ref: "transducer", depth_valid: true, depth_offset_m: 0,
    transducer_depth_m: 0.09, sonar, beams, bin_m: 0.16 };
}

// The primitive of smoothstep gives a continuous position through both
// six-second ramps. The sounding is a function of distance along the transect.
function transect(t: number) {
  const ramp = (start: number) => {
    const u = Math.min(1, Math.max(0, (t - start) / 6));
    return { v: smooth(u), a: u * (1 - u), s: 6 * (u ** 3 - 0.5 * u ** 4) + Math.max(0, t - start - 6) };
  };
  const decel = ramp(7), accel = ramp(17);
  return {
    north: 4 * t - 2.8 * (decel.s - accel.s),
    vn: 4 - 2.8 * (decel.v - accel.v),
    an: -2.8 * (decel.a - accel.a),
  };
}

function shoal(t: number) {
  const { north, vn, an } = transect(t);
  const { east, ve, ae } = crossTrack(t, 6, 24, 2.4);
  const course = bearing(ve, vn);
  const speed = Math.hypot(ve, vn);
  const turn = (vn * ae - ve * an) / (speed ** 2 * rad);
  const depth = 1.8 + 7.2 * (1 - Math.exp(-(((north - transect(15).north) / 12) ** 2)));
  const rpm = (side: number) => Math.round(360 * speed + side * 9 * turn);
  return {
    deviceType: "usv", ...gps(east, north), cross_track_m: east, cog_deg: course, heading_deg: course,
    home: {...origin}, waypoints: [0, 18, 36, 54, 72, transect(30).north].map(n => gps(0, n)),
    wind_from_deg: 270, wind_mps: 3.4, apparent_wind_mps: Math.hypot(ve - 3.4, vn),
    apparent_wind_deg: (bearing(ve - 3.4, vn) - course + 540) % 360 - 180,
    magnetic_heading_deg: (course - 11 + 360) % 360, target_heading_deg: (course + 0.35 * turn + 360) % 360,
    turn_dps: turn, groundspeed_mps: speed, stw_mps: speed, mode: "SURVEY", drive: "differential",
    port_rpm: rpm(1), starboard_rpm: rpm(-1), rc: [turn / 20, vn / 2 - 1, 0, 0, 1, 1],
    motors: [1, -1].map(side => ({
      id: side === 1 ? "P" : "S", rpm: rpm(side), command: rpm(side) / 18,
      current: 18 * (rpm(side) / 1800) ** 2, temp: 28 + t / 6 - side,
    })),
    ...sounding(t, depth, true, Math.min(3, depth * 0.62) + 0.08 * Math.cos(2 * t)),
  };
}

function marine(t: number, harbor: boolean) {
  const turn = (s: number) => smooth((s - 10) / 12);
  const east = harbor ? 0 : 24 * turn(t);
  const north = 5 * t;
  const ve = harbor ? 0 : 24 * (turn(t + 0.001) - turn(t - 0.001)) / 0.002;
  const course = bearing(ve, 5);
  const heading = (course + 2 * Math.sin(t * 0.6) + 360) % 360;
  const lateralAccel = harbor || t <= 10 || t >= 22 ? 0 : 1 - (t - 10) / 6;
  const yawRate = (5*lateralAccel)/(25 + ve*ve)/rad;
  const rudder = 13 * Math.sin(t * 0.55);
  const rpm = (side: number) => Math.round(1620 + 180 * Math.sin(t / 2) + side * yawRate * 49);
  const wind = 6.4 + 1.9 * Math.sin(t * 0.46), from = 62 + 18 * Math.cos(t * 0.36);
  const appE = wind * Math.sin(from*rad) + ve, appN = wind * Math.cos(from*rad) + 5;
  const depth = 10 + 1.5 * Math.cos(t * 0.53) - 3 * Math.exp(-(((t - 15) / 2) ** 2));
  // At t=15, position [20,-8] m is perpendicular to relative velocity [-2,-5] m/s.
  // The common east scale is evaluated halfway between own north 75 and target 67.
  const targets = t < 5 ? [] : [
    { mmsi: "000000021", ...gps(20 - 2 * ((t>=28 ? t : Math.min(t, 22)) - 15), 67, 71), cog_deg: 270, groundspeed_mps: 2,
      heading_deg: 270, length_m: 8, beam_m: 2.6, age_s: t>=28 ? 0 : Math.max(0, t - 22), valid: t < 25 || t>=28 },
    { mmsi: "000000034", ...gps(-58 + t * 2, 130 - t * 1.5), cog_deg: bearing(2, -1.5),
      heading_deg: bearing(2, -1.5), length_m: 6, beam_m: 2.2, groundspeed_mps: 2.5, age_s: 0, valid:true },
  ];
  return {
    ...gps(east, north), cog_deg: course, heading_deg: heading, target_heading_deg: course,
    ...(harbor && {active_ais:targets.filter(a=>a.valid).map(a=>({...a,id:"nav:ais:"+a.mmsi})),
      valid_targets:targets.filter(a=>a.valid).length,received_targets:targets.length}),
    home: {...origin}, waypoints: [0, 50, 70, 90, 110, 150].map(n => gps(harbor ? 0 : 24 * turn(n / 5), n)),
    groundspeed_mps: Math.hypot(ve, 5), stw_mps: Math.hypot(ve - 0.4, 4.7),
    turn_dps: yawRate + 1.2 * Math.cos(0.6 * t), mode: "AUTO",
    drive: harbor ? "rudder" : "differential",
    ...(harbor ? { rudder_deg: rudder, target_rudder_deg: 13 * Math.sin((t + 0.35) * 0.55), shaft_rpm: rpm(0), targets } :
      { port_rpm: rpm(1), starboard_rpm: rpm(-1) }),
    wind_from_deg: from, wind_mps: wind, apparent_wind_deg: (bearing(appE,appN) - heading + 540) % 360 - 180,
    apparent_wind_mps: Math.hypot(appE,appN),
    ...sounding(t, depth, !harbor, 5 + Math.cos(t * 1.9)),
    rc: [harbor ? rudder / 16 : yawRate / 18, 0.47, ve / 5, 0.7 * Math.cos(0.91 * t), -1, 1],
    motors: (harbor ? [0] : [1, -1]).map((side) => ({ id: side === 0 ? "M" : side > 0 ? "P" : "S",
      rpm: rpm(side), current: rpm(side) * 0.017, command: rpm(side) / 27, temp: 31 + 0.3 * t - side })),
  };
}

export function sample(id: string, t: number): Signals {
  if (!Number.isFinite(t) || t < 0 || t > 30) return {};
  const scene = { synthetic_scene: id };
  if (id === "gust-flight") return { ...scene, ...gustFlight(t) };
  if (id === "shoal") return { ...scene, ...shoal(t) };
  if (id === "quad-flight" || id === "fixed-wing") return { ...scene, deviceType: id, ...flight(t, id === "fixed-wing") };
  if (id === "usv" || id === "harbor-ais") return { ...scene, deviceType: id, ...marine(t, id === "harbor-ais") };
  return {};
}
