import type { DataSource } from "../datasource.ts";
import type { ExtDataSource } from "../extensions/extDataSource.ts";
import { t } from "../i18n.ts";
import { rotationQuat } from "../robot/robotData.ts";
import { cameraPoint, cameras, type CityCamera } from "./cityRig.ts";
import { labels } from "./labels.ts";
import { activeStreetActor, lastScan, scanPeriodNs, streetActors, type StreetActor } from "./lidarCity.ts";

const base = "base_link";
const optical = (c: CityCamera) => c.name + "_optical";

// ROS 2 sensor_msgs/msg/CameraInfo, CDR_LE. Alignment starts after the
// encapsulation header. The static pinhole camera has zero lens distortion.
function cameraInfo(c: CityCamera,shift=0) {
  const f = c.focal, u = c.width / 2 + shift, v = c.height / 2;
  const value = {
    header: { stamp: { sec: 0, nanosec: 0 }, frame_id: optical(c) },
    height: c.height, width: c.width, distortion_model: "plumb_bob",
    d: [0, 0, 0, 0, 0],
    k: [f, 0, u, 0, f, v, 0, 0, 1],
    r: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    p: [f, 0, u, 0, 0, f, v, 0, 0, 0, 1, 0],
    binning_x: 0, binning_y: 0,
    roi: { x_offset: 0, y_offset: 0, height: 0, width: 0, do_rectify: false },
  };
  const bytes = new Uint8Array(512);
  const view = new DataView(bytes.buffer);
  bytes[1] = 1;
  let pos = 12; // encapsulation + stamp at t=0
  const align = (n: number) => { pos += (n - (pos - 4) % n) % n; };
  function uint(value: number) {
    align(4);
    view.setUint32(pos, value, true);
    pos += 4;
  }
  function str(value: string) {
    const text = new TextEncoder().encode(value);
    uint(text.length + 1);
    bytes.set(text, pos);
    pos += text.length + 1;
  }
  str(value.header.frame_id);
  uint(value.height);
  uint(value.width);
  str(value.distortion_model);
  uint(value.d.length);
  align(8);
  for (const n of [...value.d, ...value.k, ...value.r, ...value.p]) {
    view.setFloat64(pos, n, true);
    pos += 8;
  }
  pos += 25; // binning and region of interest are all zero (full resolution)
  return { bytes: bytes.subarray(0, pos), value };
}

// Each matrix maps a sensor to base_link, column-major, as in TF snapshots.
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function cameraPose(c: CityCamera) {
  const { x, y, z } = c;
  // The base unit axes in optical coordinates form the rows of the inverse rotation.
  const a = cameraPoint(c, x + 1, y, z);
  const b = cameraPoint(c, x, y + 1, z);
  const d = cameraPoint(c, x, y, z + 1);
  const q = rotationQuat([...a, ...b, ...d]);
  if (!q) throw Error(labels().deviceError);
  const mat4 = [a[0], b[0], d[0], 0, a[1], b[1], d[1], 0, a[2], b[2], d[2], 0, x, y, z, 1];
  const transform = {
    parent_frame_id: base, child_frame_id: optical(c), timestamp: { sec: 0, nsec: 0 },
    translation: { x, y, z }, rotation: { x: q[0], y: q[1], z: q[2], w: q[3] },
  };
  return { mat4, transform };
}

// Transform the three direction columns and the origin into the selected
// fixed frame. Only the origin is affected by the camera's translation.
function inFrame(m: number[], fixed?: CityCamera) {
  if (!fixed) return m;
  const out = [];
  for (let i = 0; i < 16; i += 4) {
    const d = 1 - m[i + 3];
    out.push(...cameraPoint(fixed, m[i] + d * fixed.x, m[i + 1] + d * fixed.y, m[i + 2] + d * fixed.z), m[i + 3]);
  }
  return out;
}

function addRig(ds: ExtDataSource, startNs:number) {
  const poses = cameras.map(cameraPose);
  if (!ds.ingestJson("/tf_static", "foxglove.FrameTransforms", startNs, { transforms: poses.map(p => p.transform) }))
    throw Error(labels().deviceError);
  const id = ds.channelIdOf("/tf_static")!;
  const matrices = new Map([[base, identity]]);
  for (const pose of poses) matrices.set(pose.transform.child_frame_id, pose.mat4);
  const snapshots = new Map<string, string>();
  for (const fixed of matrices.keys()) {
    const camera = cameras.find(c => optical(c) === fixed);
    const frames = Object.fromEntries(Array.from(matrices, ([name, matrix]) => [name, {
      parent: name === fixed ? "" : name === base ? fixed : base,
      ageNs: 0, isStatic: true, mat4: name === fixed ? identity : inFrame(matrix, camera),
    }]));
    snapshots.set(fixed, JSON.stringify({ fixed, frames, warnings: [] }));
  }
  function snapshot(ids: Uint16Array, ns: number, fixed: string) {
    if (!ids.includes(id) || !Number.isFinite(ns) || ns < startNs)
      return JSON.stringify({ fixed, frames: {}, warnings: [t("tf.noData")] });
    return snapshots.get(fixed || base) ??
      JSON.stringify({ fixed, frames: {}, warnings: [t("live.tfFixedMissing", { fixed })] });
  }
  return snapshot;
}

const colors = {
  car: { r: .08, g: .94, b: 1, a: 1 },
  bus: { r: .43, g: 1, b: .38, a: 1 },
  pedestrian: { r: 1, g: .68, b: .08, a: 1 },
};

export interface FusionOptions {
  startNs?: number;
  objects?: (index: number, ns: number, truth: StreetActor[]) => StreetActor[];
  cloud?: boolean;
}

export function addFusionGeometry(ds: ExtDataSource & DataSource, {startNs=0,objects}:FusionOptions={}): void {
  for (const c of cameras) {
    const { bytes, value } = cameraInfo(c);
    if (!ds.ingestDecoded({
      topic: "/cameras/" + c.name + "/camera_info", schemaName: "sensor_msgs/msg/CameraInfo",
      encoding: "cdr", logTimeNs: startNs,
    }, bytes, value)) throw Error(labels().deviceError);
  }
  if (ds.baseUrl==="/samples/fusion") {
    const {bytes,value}=cameraInfo(cameras[0],42);
    if (!ds.ingestDecoded({topic:"/exercise/front/shifted_info",schemaName:"sensor_msgs/msg/CameraInfo",
      encoding:"cdr",logTimeNs:startNs},bytes,value)) throw Error(labels().deviceError);
  }
  const source: DataSource = ds;
  const snapshot = addRig(ds,startNs);
  source.tf_snapshot_multi = snapshot;
  source.tf_snapshot = (id, ns, fixed) => snapshot(Uint16Array.of(id), ns, fixed);

  for (let index = 0; index <= lastScan; index++) {
    const ns = startNs + index * scanPeriodNs;
    const timestamp = { sec: Math.floor(ns / 1e9), nsec: ns % 1e9 };
    const truth = streetActors(index).filter(a => a.id !== "ego" && activeStreetActor(a));
    const actors = objects?.(index, ns, truth) ?? truth;
    const entities = actors.map(a => ({
      id: a.id, timestamp, frame_id: base, frame_locked: true,
      metadata: [{ key: "class", value: a.kind }],
      cubes: [{
        pose: {
          position: { x: a.x, y: a.y, z: a.z },
          orientation: { x: 0, y: 0, z: Math.sin(a.yaw / 2), w: Math.cos(a.yaw / 2) },
        },
        size: { x: a.length, y: a.width, z: a.height }, color: colors[a.kind],
      }],
    }));
    // A complete frame survives arbitrary seeks, including skipped exit events.
    const update = { deletions: [{ type: 1, timestamp }], entities };
    if (!ds.ingestJson("/perception/objects", "foxglove.SceneUpdate", ns, update))
      throw Error(labels().deviceError);
  }
}
