/** Synthetic demo odometry, never applied to a recording. Coordinates in metres,
 * +x forward, +y left, +z up. Signal rates and clock match telemetry/source.ts. */
import {
  bikeRadius, bikeWheelbase, carWheelbase, sampleRates, tmCanValues, tmD, tmDefs, tmRpm, tmSm, tmSteering, tmTrackFns, tmVelocity, tmWheelSpeeds,
  type PlanarPose, type TelemetryFrame,
} from "../telemetry/model.ts";
import type { originalIds } from "../telemetry/projects.ts";
import type { Vec } from "../robot/robotData.ts";

type Demo = (typeof originalIds)[number];
type Station = PlanarPose & { s: number };
export const axleSpacing = carWheelbase;
export const wheelRadius = .335;
export const laneWidth = 3.6;
export const sceneHz = sampleRates["/vehicle/wheels"];
const ratio = 14.8;

// A bicycle model places the rear axle at the reference point. Integrate
// midpoint speed and curvature so a parked car stays put while steering.
function advance(p: Station, travel: number, tire: number, wheelbase=axleSpacing): Station {
  const da = travel * Math.tan(tire) / wheelbase;
  return {
    x:p.x + travel * Math.cos(p.a + da/2), y:p.y + travel * Math.sin(p.a + da/2),
    a:p.a + da, s:p.s + travel,
  };
}

let route: Station[] | undefined;
function course() {
  if (!route) {
    route = [{x:0,y:0,a:0,s:0}];
    for (let i = 0; i < 30*sceneHz; i++) {
      const t = (i+.5)/sceneHz;
      route.push(advance(route[i], tmVelocity(t)/(3.6*sceneHz), tmSteering(t)*tmD/ratio));
    }
  }
  return route;
}

// All road furniture and other traffic use a fixed road, independent of the
// playhead. The right and left manoeuvres each cross one lane marking.
export function roadPoint(s: number, lateral = 0, z = 0): Vec {
  const path = course();
  let lo = 0, hi = path.length-1;
  while (lo+1 < hi) {
    const mid = (lo+hi)>>1;
    if (path[mid].s <= s) lo = mid;
    else hi = mid;
  }
  const a = s >= path[hi].s ? path[hi] : path[lo];
  const offset = lateral + laneWidth*(tmSm(s,50,85) - tmSm(s,123,166));
  const cos = Math.cos(a.a), sin = Math.sin(a.a);
  return [a.x + (s-a.s)*cos - offset*sin, a.y + (s-a.s)*sin + offset*cos,z];
}

function traffic(s: number, lane: number) {
  const p = roadPoint(s,lane*laneWidth), q = roadPoint(s+.3,lane*laneWidth);
  return {position_m:p, yaw_rad:Math.atan2(q[1]-p[1],q[0]-p[0]), station_m:s};
}

// Predicted rear-axle path under the current command, without reading ahead.
export function commandedPath(position: Vec, yaw: number, speed: number, tire: number, offset=0, wheelbase=axleSpacing) {
  let p = {x:position[0],y:position[1],a:yaw,s:0};
  const point = ():Vec=>[p.x-offset*Math.sin(p.a),p.y+offset*Math.cos(p.a),.067];
  const points = [point()];
  for (let i=0;i<24;i++) {
    p = advance(p,speed*.1,tire,wheelbase);
    points.push(point());
  }
  return points;
}

/** Per-open phase and last published values. Consume signal ticks, including
 * motor updates between 3D samples, and emit a 50 Hz channel. */
export function demoMotion(deviceType: Demo) {
  const base = {deviceType, synthetic:true, frame_id:deviceType==="force"?"base_link":"odom"};
  const phase = deviceType==="motorcycle" ? [0,0] : [0,0,0,0];
  let power: number | undefined, braking: boolean | undefined, pressures: number[] | undefined;
  return (tick:number, sample:TelemetryFrame, pose:PlanarPose) => {
    if (deviceType==="regen" && tick % (100/sampleRates["/vehicle/motor"]) === 0) power = sample.power;
    if (deviceType==="aeb" && tick % (100/sampleRates["/vehicle/adas"]) === 0) braking = sample.mode[3]==="Braking";
    if (deviceType==="can" && tick % (100/tmDefs[3][2])===0) pressures=tmCanValues(sample,3).map(v=>v*.1);
    if (tick % (100/sceneHz)) return;
    if (deviceType==="force") return {
      ...base, joint_rad:sample.joints.map(a=>a*tmD), wrench_frame:"tool",
      force_n:sample.forces.slice(0,3), torque_nm:sample.forces.slice(3),
    };
    const omni = deviceType==="omni";
    const rates = sample.bike ? sample.bike.speeds.map(v=>v/(3.6*bikeRadius))
      : omni ? tmRpm(sample).map(rpm=>rpm*Math.PI/30)
      : tmWheelSpeeds(sample).map(v=>v/(3.6*wheelRadius));
    if (tick) rates.forEach((rate,i)=>phase[i]+=rate/sceneHz);
    const wheel_rad = [...phase];
    if (omni) return {
      ...base, position_m:[pose.x,pose.y,0], yaw_rad:pose.a, wheel_rad,
      velocity_mps:[sample.vx,sample.vy,0], yaw_rate_radps:sample.rot,
    };
    const t = sample.t, path = course(), p = path[tick*sceneHz/100];
    // The lead car brakes to rest 8 m beyond the ego rear axle and then departs.
    const stop = path[22*sceneHz].s+8;
    const lead = stop - 13*Math.max(16-t,0) - 13/6*Math.min(3,Math.max(19-t,0))**2
      + 1.1*Math.max(t-25.5,0)**2;
    return {
      ...base, position_m:[p.x,p.y,0], yaw_rad:p.a, station_m:p.s, wheel_rad,
      tire_rad:sample.tire*tmD, turn:sample.turn,
      ...(sample.bike ? {lean_deg:sample.bike.lean/tmD, steering_deg:sample.tire} : {door_open:sample.door}),
      speed_mps:sample.speed/3.6, brake_pct:sample.brake,
      ...(deviceType==="aeb" && {lead_distance_m:lead-p.s,brake_command_pct:tmTrackFns[2][0](t),
        closing_mps:sample.speed/3.6-(t<16?13:t<19?13*(19-t)/3:2.2*Math.max(0,t-25.5))}),
      ...(braking!=null && {aeb_active:braking}), ...(power!=null && {power_kw:power}),
      ...(pressures && {can_pressure_kpa:pressures,can_speed_kph:tmCanValues(sample,0)[0]*.01}),
      command_speed_mps:tmTrackFns[0][0](t)/3.6,
      command_tire_rad:sample.bike ? Math.atan(Math.tan(tmTrackFns[1][0](t)*tmD/ratio)*bikeWheelbase/axleSpacing)
        : tmTrackFns[1][0](t)*tmD/ratio,
      targets:[traffic(lead,0),traffic(14.6*t-12,1),traffic(14*t+15,-1),traffic(17*t-194,1)],
    };
  };
}
