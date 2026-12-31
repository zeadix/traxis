import type { DataSource } from "../datasource";
import type { PackageInfo } from "../loader";
import { ExtDataSource, pathValue } from "../extensions/extDataSource.ts";
import { demoId, isDrivingDemo, type originalIds } from "./projects.ts";
import { labels } from "./labels.ts";
import { deviceProfile, isProId, proProjects } from "../pro/catalog.ts";
import { demoMotion, sceneHz } from "../scene/roadWorldSamples.ts";
import {
  tmAdvance, tmAngles, tmCanValues, tmD, tmDefs, tmModel, motorcycleFrame, tmPressures, tmRpm, tmTrackFns, tmWheelSpeeds,
  sampleRates, type PlanarPose, type TelemetryFrame, type TelemetryTopic,
} from "./model.ts";

/** The demo bus also exposes the originating channels for independent comparisons. */
const topics: Record<(typeof originalIds)[number], readonly TelemetryTopic[]> = {
  aeb: ["/vehicle/state", "/vehicle/wheels", "/vehicle/control", "/vehicle/adas"],
  regen: ["/battery_state", "/vehicle/motor", "/vehicle/state"],
  force: ["/joint_states", "/robot/wrench"],
  can: ["/can/rx", "/vehicle/state", "/battery_state", "/vehicle/motor", "/vehicle/wheels"],
  omni: ["/robot/odom", "/imu/data"],
  motorcycle: ["/vehicle/state", "/vehicle/wheels"],
  steering: ["/vehicle/state", "/vehicle/wheels", "/vehicle/control"],
};

const schema: Record<TelemetryTopic, string> = {
  "/vehicle/state": "traxis.demo.VehicleState",
  "/vehicle/wheels": "traxis.demo.WheelState",
  "/vehicle/control": "traxis.demo.Control",
  "/vehicle/adas": "traxis.demo.Assist",
  "/battery_state": "sensor_msgs/BatteryState",
  "/vehicle/motor": "traxis.demo.Motor",
  "/joint_states": "sensor_msgs/JointState",
  "/robot/odom": "traxis.demo.MobileBase",
  "/imu/data": "sensor_msgs/Imu",
  "/robot/wrench": "geometry_msgs/WrenchStamped",
  "/can/rx": "can_msgs/Frame",
};

function rotation(roll: number, pitch: number, yaw: number) {
  const cr = Math.cos(roll / 2), sr = Math.sin(roll / 2);
  const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
  return {
    x: sr * cp * cy - cr * sp * sy,
    y: cr * sp * cy + sr * cp * sy,
    z: cr * cp * sy - sr * sp * cy,
    w: cr * cp * cy + sr * sp * sy,
  };
}

const readings = {
  "/vehicle/state": (s) => ({
    speed_kph: s.speed, steering_deg: s.steer, throttle_pct: s.gas, brake_pct: s.brake,
    ...(s.bike && {lean_deg:s.bike.lean/tmD,tire_angle_rad:s.tire*tmD}),
    accel_mps2: s.accel, gear: s.gear, turn: s.turn,
  }),
  "/vehicle/wheels": (s) => s.bike ? ({
    wheel_ids:["front","rear"], wheel_speed_kph:s.bike.speeds, pressure_kpa:s.bike.pressures,
    tire_angle_rad:s.tire*tmD, lean_deg:s.bike.lean/tmD,
  }) : ({
    wheel_speed_kph: tmWheelSpeeds(s), pressure_kpa: tmPressures(s.t), tire_angle_rad: s.tire * tmD, door_open: s.door,
  }),
  "/vehicle/control": (s) => ({
    target_speed_kph: tmTrackFns[0][0](s.t), actual_speed_kph: s.speed,
    target_wheel_angle_deg: tmTrackFns[1][0](s.t), wheel_angle_deg: s.steer,
    target_brake_pct: tmTrackFns[2][0](s.t), brake_pct: s.brake,
  }),
  "/vehicle/adas": ({mode: [control_mode, acc, lka, aeb]}) => ({control_mode, acc, lka, aeb}),
  "/battery_state": (s) => ({
    percentage: s.soc / 100, voltage: s.voltage, current: s.amps, temperature: s.temp,
    cell_voltage: s.volts, cell_temperature: s.temps, power_kw: s.power,
    cell_spread_mv:(Math.max(...s.volts)-Math.min(...s.volts))*1000,
    thermal_spread_c:Math.max(...s.temps)-Math.min(...s.temps),
  }),
  "/vehicle/motor": (s) => ({rpm: s.rpm, torque_nm: s.torque, output_kw: s.power}),
  "/joint_states": (s) => ({
    name: s.joints.map((_, i) => "J" + (i + 1)),
    position: s.joints.map(angle => angle * tmD), velocity: s.jVel.map(rate => rate * tmD), effort: s.jLoad,
  }),
  "/robot/odom": (s, {x, y, a}) => ({
    pose: {pose: {position: {x, y, z: 0}, orientation: rotation(0, 0, a)}},
    twist: {twist: {linear: {x: s.vx, y: s.vy, z: 0}, angular: {x: 0, y: 0, z: s.rot}}},
    wheel_speed_rpm: tmRpm(s),
  }),
  "/imu/data": ({t, vx, vy, rot}) => {
    const {roll, pitch, yaw} = tmAngles(t);
    const cr = Math.cos(roll * tmD), sr = Math.sin(roll * tmD);
    const cp = Math.cos(pitch * tmD), sp = Math.sin(pitch * tmD);
    const rollRate = 18 * .65 * Math.cos(.65 * t) * tmD;
    const pitchRate = 12 * .92 * Math.cos(.92 * t) * tmD;
    // Convert planar body-velocity derivatives to acceleration, then to the
    // tilted sensor axes. These synthetic accelerations are gravity compensated.
    const ax = -.48 * .55 * Math.sin(t * .55) - rot * vy;
    const ay = .38 * .72 * Math.cos(t * .72) + rot * vx;
    return {
      orientation: rotation(roll * tmD, pitch * tmD, yaw * tmD),
      angular_velocity: {
        x: rollRate - rot * sp,
        y: pitchRate * cr + rot * sr * cp,
        z: -pitchRate * sr + rot * cr * cp,
      },
      linear_acceleration: {x: cp * ax, y: sr * sp * ax + cr * ay, z: cr * sp * ax - sr * ay},
    };
  },
  "/robot/wrench": ({forces: [fx, fy, fz, tx, ty, tz]}) => ({
    wrench: {force: {x: fx, y: fy, z: fz}, torque: {x: tx, y: ty, z: tz}},
  }),
} satisfies Record<Exclude<TelemetryTopic, "/can/rx">, (sample: TelemetryFrame, pose: PlanarPose) => object>;

/** ExtDataSource supplies ordered JSON messages, point lookups and series queries.
 * Generated recordings are fully resident and never allocate video or sparse pages.
 */
export class TelemetrySource extends ExtDataSource implements DataSource {
  readonly recordingIdentity = {};
  readonly block_lazy = false;
  readonly packPaths: string[] = [];
  video_frame_alone() {return new Uint8Array();}
  note_playhead() {}
  set_sparse_budget() {}
  sparse_budget_stats() {return '{"used":0,"budget":0,"evictedBytes":0,"evictedPages":0}';}

  private cachedInfo?: PackageInfo;
  get info(): PackageInfo {
    return this.cachedInfo ??= {
      url: this.baseUrl, startNs: this.start_time_ns(), endNs: this.end_time_ns(),
      messageCount: this.message_count(), channelCount: this.channel_count(), trackCount: 0, videoTracks: [],
    };
  }

  // Publish scalar leaves in arrays, including nested legs and motors, so
  // e.g. position.2 and cell_voltage.71 work with the existing plot selector.
  override channels_json() {
    const channels = JSON.parse(super.channels_json()) as {id: number; paths: string[]; recommendedPanel:string; schemaName:string; kind:string}[];
    for (const ch of channels) {
      const { value } = JSON.parse(this.ros_decode_message(ch.id, this.end_time_ns()));
      // A generated device frame is both a spatial scene and a source of
      // scalar signals. Generic layouts and newly added 3D panels use this hint.
      if (value?.deviceType) ch.recommendedPanel = "scene3d";
      if (ch.schemaName==="traxis.demo.CameraImage") {
        ch.recommendedPanel="image";
        ch.kind="image";
      }
      if (ch.schemaName==="traxis.demo.PointCloud") {
        ch.recommendedPanel = "scene3d";
        ch.kind = "pointcloud";
      }
      const leaves = (v:unknown, name:string):string[] => {
        if(v==null || typeof v!=="object")return [name];
        return Object.entries(v).flatMap(([key,child])=>leaves(child,name+"."+key));
      };
      ch.paths = value?.deviceType
        ? Object.keys(value).flatMap(key=>leaves(value[key],key)).filter(path=>typeof pathValue(value,path)==="number")
        : [...new Set(ch.paths.flatMap(path => leaves(pathValue(value, path),path)))];
    }
    return JSON.stringify(channels);
  }
}

/** Build only the selected project. Each emit tick is an integer 10 ms offset,
 * including both endpoints. No samples, buffers or URLs survive a cancelled open.
 */
export async function createTelemetrySource(url: string, signal: AbortSignal): Promise<DataSource> {
  signal.throwIfAborted();
  const project = demoId(url);
  if (!project) throw new Error(labels().unknownSample);
  const ds = new TelemetrySource(url);
  if (isDrivingDemo(project)) {
    const { openDriving } = await import("./drivingSamples.ts");
    return openDriving(ds, project, signal);
  }
  if (project === "fusion") {
    const { openFusion } = await import("./fusion.ts");
    signal.throwIfAborted();
    return openFusion(ds, signal);
  }
  if (project === "lidar") {
    const { openLidar } = await import("./lidar.ts");
    signal.throwIfAborted();
    return openLidar(ds, signal);
  }
  if (isProId(project)) {
    const robot = proProjects[project].group === "robot";
    const motion = robot ? await import("../pro/robot/samples.ts") : undefined;
    const sample = motion?.sample ?? (await import("../pro/nav/samples.ts")).sample;
    const profile = deviceProfile(project);
    const articulated = ["quadruped","wheel-leg","hexapod","biped","bimanual","mobile-pick"].includes(profile);
    const hz = robot ? 100 : 20;
    let start = performance.now();
    for (let tick = 0; tick <= 30 * hz; tick++) {
      if (performance.now() - start >= 6) {
        await new Promise<void>(resolve => setTimeout(resolve,0));
        start = performance.now();
      }
      signal.throwIfAborted();
      const frame = sample(project,tick/hz);
      if (!ds.ingestJson("/"+project+"/state", "traxis.pro."+profile, tick*(1e9/hz), frame))
        throw new Error(labels().deviceError);
      if(articulated && motion && !ds.ingestJson("/"+project+"/joint_states","sensor_msgs/msg/JointState",tick*(1e9/hz),motion.jointState(frame)))
        throw new Error(labels().jointError);
      if(articulated && motion && !ds.ingestJson("/"+project+"/joint_commands","sensor_msgs/msg/JointState",tick*(1e9/hz),motion.jointState(frame,true)))
        throw new Error(labels().jointTargetError);
    }
    ds.finish();
    return ds;
  }
  function publish(topic: TelemetryTopic, logTimeNs: number, value: object) {
    // Signal names and enums are ASCII and independent of the selected UI locale.
    const base64 = btoa(JSON.stringify(value));
    if (!ds.ingest({topic, schemaName: schema[topic], encoding: "json", logTimeNs, base64})) {
      throw new Error(labels().timeOrderError);
    }
  }

  const motion = demoMotion(project);
  const sampleAt = (tick:number) => {
    const frame = tmModel(tick / 100, 2, "en");
    return project === "motorcycle" ? motorcycleFrame(frame) : frame;
  };
  let recoveredWh=0;
  let pose = {x: 0, y: 0, a: 0};
  let start = performance.now();
  for (let tick = 0; tick <= 3000; tick++) {
    if (performance.now() - start >= 8) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
      start = performance.now();
    }
    const timeNs = tick * 10_000_000;
    let sample: TelemetryFrame | undefined;
    for (const topic of topics[project]) {
      if (topic === "/can/rx") {
        for (const [i, [id, , hz]] of tmDefs.entries()) {
          if (tick % (100 / hz)) continue;
          sample ??= sampleAt(tick);
          const data = tmCanValues(sample, i).flatMap(v => [v & 255, v >> 8]);
          publish(topic, timeNs, {id: Number.parseInt(id, 16), dlc: 8, data});
        }
      } else if (tick % (100 / sampleRates[topic]) === 0) {
        sample ??= sampleAt(tick);
        if (topic === "/robot/odom" && tick > 0) pose = tmAdvance(pose, sample);
        const values=readings[topic](sample,pose);
        if(topic==="/battery_state") {
          if(tick) recoveredWh+=Math.max(0,-sample.power)/(3.6*sampleRates[topic]);
          Object.assign(values,{recovered_wh:recoveredWh});
        }
        publish(topic,timeNs,values);
      }
    }
    if (sample || tick % (100/sceneHz) === 0) {
      const frame = motion(tick, sample ?? sampleAt(tick), pose);
      if (frame && !ds.ingestJson("/"+project+"/state","traxis.pro."+project,timeNs,frame))
        throw new Error(labels().deviceError);
    }
  }
  ds.finish();
  return ds;
}
