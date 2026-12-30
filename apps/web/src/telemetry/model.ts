/** Deterministic synthetic signals shared by the recording generator and instruments.
 * Time is seconds relative to the recording origin. Display units are degrees,
 * km/h, kW and percent. The source converts ROS fields to SI at its boundary.
 */
import words from "./modelWords.json" with { type: "json" };
import { instruments } from "./projects.ts";

type Language = keyof typeof words;
export const tmPi = Math.PI;
export const tmD = Math.PI / 180;
export const tmBound = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
export function tmSm(value: number, from: number, to: number) {
  const x = tmBound((value - from) / (to - from));
  return x * x * (3 - 2 * x);
}

export function tmVelocity(t: number) {
  return 31 + 23 * tmSm(t, 0, 6.5) - 19 * tmSm(t, 6.6, 11.1) + 15 * tmSm(t, 11.35, 16.4)
    - 50 * tmSm(t, 18.1, 22) + 17 * tmSm(t, 26.9, 30.3);
}
export function tmSteering(t: number) {
  return 4 * Math.sin(1.5 * t) + 58 * Math.sin((t - 9.77) * .75) * Math.exp(-(((t - 12.7) / 2.7) ** 2))
    - 27 * Math.sin(t * 1.2) * Math.exp(-(((t - 6) / 2.1) ** 2));
}
export const tmAccel = (t: number) => (tmVelocity(t + .03) - tmVelocity(t - .03)) / (.06 * 3.6);
export const tmBrake = (t: number) => tmBound(-tmAccel(t) * 16, 0, 100);
export function tmThrottle(t: number) {
  const a = tmAccel(t);
  return tmBound((a * 22 + 14) * tmSm(tmVelocity(t), 0, 4) * (1 - tmSm(-a, 0, .2)), 0, 100);
}

export const tmMode = (t: number, lang: Language = "zh") =>
  t > 17.4 && t < 25.8 ? words[lang].manual : words[lang].assisted;
export function tmAdas(t: number, lang: Language = "zh") {
  const w = words[lang];
  const mode = tmMode(t, lang);
  return [
    mode,
    mode === w.assisted && t > 1.2 && t < 27.5 ? w.following : w.standby,
    mode === w.assisted && t > 2.6 ? w.keeping : w.standby,
    t > 18.15 && t < 20.25 ? w.braking : w.standby,
  ];
}

export const tmUnit = ["km/h", "°", "%"];
type Track = [target: (t: number) => number, actual: (t: number) => number, min: number, max: number];
export const tmTrackFns: Track[] = [
  [t => tmVelocity(t + .42) + .9 * Math.sin(.81 * t) * tmSm(tmVelocity(t), 0, 12), tmVelocity, 0, 60],
  [t => tmSteering(t + .25) * 1.06, tmSteering, -75, 75],
  [t => tmBrake(t + .22) * 1.04, tmBrake, 0, 100],
];

const offsets = [0, 25, 70, 0, 70, 0];
const amplitudes = [30, 15, 18, 50, 15, 70];
const frequencies = [.42, .6, .61, .8, .75, .52];
const cellOffsets = Array.from({length: 96}, (_, i) => 3.862 + .007 * Math.sin(i * 2.2) - (i === 71 ? .017 : 0));
const thermalOffsets = cellOffsets.map((_, i) => Math.sin(i / 9) * 1.5 + (i === 36 ? 3.3 : 0));

// Odometry and the IMU use the same heading. The analytic integral starts at
// zero so jumping to a later sample doesn't require replaying earlier IMU data.
const yawRate = (t: number) => .48 * Math.sin(t * .6 + .8);
const heading = (t: number) => (.48 / .6) * (Math.cos(.8) - Math.cos(t * .6 + .8));

export function tmModel(t: number, joint = 2, lang: Language = "zh") {
  const speed = tmVelocity(t), steer = tmSteering(t), accel = tmAccel(t);
  const brake = tmBrake(t), gas = tmThrottle(t), gear = t > 22.45 && t < 26.7 ? "P" : "D";
  const tire = steer / 14.8;
  const turn = t > 10 && t < 14.7 ? "L" : t > 4.65 && t < 6.85 ? "R" : "";
  // Positive battery current flows into the pack. Bus power is positive when driving.
  const amps = -(gas * 1.69 + 6 - brake * 1.06);
  const temp = 31.4 + .72 * Math.sin(t * .44) + t * .022;
  const drop = .00035 * Math.max(0, -amps);
  const volts = cellOffsets.map((v, i) => v + .004 * Math.sin(i * 1.35 + t * .7) - drop);
  const temps = thermalOffsets.map((v, i) => temp + v + .66 * Math.cos(i * 5.4 + t * .33));
  // Cell 72 develops excess resistance under regenerative load.
  const imbalance=tmSm(t,18,19.8)*(1-tmSm(t,20,22.6));
  volts[71]+=.084*imbalance;
  temps[71]+=6.8*imbalance;
  const voltage = volts.reduce((v, x) => v + x, 0);
  const soc = 78.68 - .015 * t + .09 * tmSm(t, 18, 22);
  const power = -(voltage * amps) / 1000, rpm = Math.round(speed * 72.6);
  const torque = rpm < 1 ? 0 : (power - 1.4) * (power < 1.4 ? 1.07 : .92) * 9550 / Math.max(600, rpm);
  const joints = offsets.map((x, i) => x + amplitudes[i] * Math.sin(t * frequencies[i] + i * 1.4));
  const jVel = amplitudes.map((x, i) => x * frequencies[i] * Math.cos(t * frequencies[i] + i * 1.4));
  const jLoad = joints.map((a, i) => Math.sin(a * tmD) * (6 - i) * 1.4);
  const vx = .84 + .48 * Math.cos(t * .55), vy = .38 * Math.sin(t * .72), rot = yawRate(t);
  const forces = [
    12 * Math.sin(t * 1.3), 8.3 * Math.cos(t * .54), -22 + 5 * Math.sin(t * .6),
    1.8 * Math.sin(t * .71), 2 * Math.cos(t * .9), .7 * Math.cos(t * .6),
  ];
  return {
    t, speed, steer, tire, turn, accel, brake, gas, gear, door: t >= 23 && t < 26.2,
    amps, volts, temps, voltage, temp, soc, power, rpm, torque, mode: tmAdas(t, lang),
    joints, jVel, jLoad, joint, vx, vy, rot, forces,
  };
}
export const carWheelbase = 2.7;
export const bikeWheelbase = 1.44;
export const bikeRadius = .315;

// Both synthetic vehicles follow the same road. Convert curvature to the
// shorter wheelbase, then derive steady-state lean (positive toward the left).
export function motorcycleFrame(s: ReturnType<typeof tmModel>) {
  const curvature = Math.tan(s.tire * tmD) / carWheelbase;
  const tire = Math.atan(curvature * bikeWheelbase);
  const lean = Math.atan((s.speed / 3.6) ** 2 * curvature / 9.81);
  return {...s, tire:tire/tmD, steer:tire/tmD, gear:s.speed > .01 ? "D" : "N",
    bike:{lean, speeds:[s.speed/Math.cos(tire),s.speed], pressures:[235 + .6*Math.sin(s.t),269 + .7*Math.sin(s.t+.5)]}};
}
export type TelemetryFrame = ReturnType<typeof tmModel> & {bike?: ReturnType<typeof motorcycleFrame>["bike"]};

export function tmWheelSpeeds(s: TelemetryFrame) {
  return [-1, 1, -1, 1].map((side, i) =>
    s.speed * (1 + side * s.tire * .0022) + (s.speed > .01 ? .05 * Math.sin(s.t + i) : 0));
}
export const tmPressures = (t: number) => [245, 242, 246, 244].map((x, i) => x + .5 * Math.sin(t + i));
export function tmRpm({vx, vy, rot}: TelemetryFrame) {
  const corner = rot * .39;
  return [vx - vy - corner, vx + vy + corner, vx + vy - corner, vx - vy + corner]
    .map(v => v * 60 / (.152 * Math.PI));
}
export function tmAngles(t: number) {
  return {roll: 18 * Math.sin(t * .65), pitch: 12 * Math.sin(t * .92), yaw: heading(t) / tmD};
}

export type PlanarPose = {x: number; y: number; a: number};
/** One odometry interval, robot-frame velocities to world-frame position. */
export function tmAdvance(previous: PlanarPose, {vx, vy, t}: TelemetryFrame): PlanarPose {
  const hz = sampleRates["/robot/odom"];
  const a = heading(t);
  return {
    x: previous.x + (vx * Math.cos(a) - vy * Math.sin(a)) / hz,
    y: previous.y + (vx * Math.sin(a) + vy * Math.cos(a)) / hz,
    a,
  };
}

// Demo DBC: four little-endian unsigned 16-bit words in each frame.
type Signal = [name: string, unit: string, scale: number, offset: number];
type FrameDef = [hexId: string, name: string, hz: number, signals: Signal[]];
function dbc(lang: Language): FrameDef[] {
  const w = words[lang];
  return [
    ["180", w.motion, 50, [[w.speed, "km/h", .01, 0], [w.steering, "°", .01, -300], [w.throttle, "%", .01, 0], [w.brake, "%", .01, 0]]],
    ["241", w.battery, 10, [[w.charge, "%", .01, 0], [w.voltage, "V", .01, 0], [w.current, "A", .01, -300], [w.temperature, "°C", .01, -40]]],
    ["310", w.powertrain, 20, [[w.rpm, "rpm", 1, 0], [w.torque, "Nm", .1, -500], [w.power, "kW", .01, -150], [w.speed, "km/h", .01, 0]]],
    ["322", w.pressures, 5, [w.fl, w.fr, w.rl, w.rr].map(name => [name, "kPa", .1, 0])],
  ];
}
export const tmDefs = dbc("zh");
export const tmDefsEn = dbc("en");
export const tmHex = (v: number) => v.toString(16).toUpperCase().padStart(2, "0");
export function tmCanValues(s: TelemetryFrame, id: number) {
  const values = [
    [s.speed, s.steer, s.gas, s.brake], [s.soc, s.voltage, s.amps, s.temp],
    [s.rpm, s.torque, s.power, s.speed], tmPressures(s.t),
  ][id];
  return values.map((v, i) => {
    const [, , scale, offset] = tmDefs[id][3][i];
    return Math.round((v - offset) / scale);
  });
}

export const tmTopics = instruments.map(item => item.topic);
export type TelemetryTopic = typeof tmTopics[number];
export const sampleRates = {
  "/vehicle/state": 50, "/vehicle/wheels": 50, "/vehicle/control": 50, "/vehicle/adas": 10,
  "/battery_state": 10, "/vehicle/motor": 20, "/joint_states": 50,
  "/robot/odom": 50, "/imu/data": 50, "/robot/wrench": 100,
} satisfies Record<Exclude<TelemetryTopic, "/can/rx">, number>;

/** Match the most recent emitted sample without borrowing future measurements. */
export function sampleTime(t: number, kind: number, frame = 0) {
  const topic = tmTopics[kind];
  const hz = topic === "/can/rx" ? tmDefs[frame][2] : sampleRates[topic];
  // Convert back to integer nanoseconds before flooring to avoid 0.58 * 50 → 28.999...
  return Math.floor(Math.round(t * 1e9) / (1e9 / hz)) / hz;
}
