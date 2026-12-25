/**
 * ROS 标准消息 → 内部可渲染结构的适配器（P2）。
 *
 * 输入是 xv-rosmsg 表驱动解码出的 JSON（字段名与 ROS .msg 一致），
 * 输出复用现有渲染管线（SceneUpdate 图元 / 点云 / 图像）。
 */

// ---------- 通用类型 ----------

export interface RosPoint {
  x: number;
  y: number;
  z: number;
}

export interface RosColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface SceneLine {
  type: 0 | 1 | 2;
  points: RosPoint[];
  color: RosColor;
  pose?: { position: RosPoint; orientation?: { x: number; y: number; z: number; w: number } };
}

export interface SceneCube {
  pose: { position: RosPoint; orientation?: { x: number; y: number; z: number; w: number } };
  size: RosPoint;
  color: RosColor;
}

export interface SceneSphere extends SceneCube {}
export interface SceneCylinder extends SceneCube {
  bottom_scale?: number;
  top_scale?: number;
}
export interface SceneArrow {
  pose: { position: RosPoint; orientation?: { x: number; y: number; z: number; w: number } };
  shaft_length: number;
  shaft_diameter: number;
  head_length: number;
  head_diameter: number;
  color: RosColor;
}
export interface SceneText {
  pose: { position: RosPoint };
  text: string;
  font_size: number;
  color: RosColor;
}

export interface AdaptedEntity {
  id?: string;
  sceneRole?: "path" | "pose";
  /** Keep the input available for field rules even when the adapter normalizes IDs. */
  data?: RosMarker | RosPath | RosPoseStamped | RosPoseArray;
  frame_id?: string;
  lifetime?: { sec: number; nsec: number };
  lines?: SceneLine[];
  cubes?: SceneCube[];
  spheres?: SceneSphere[];
  cylinders?: SceneCylinder[];
  arrows?: SceneArrow[];
  poses?: { pose: RosPoseStamped["pose"] }[];
  texts?: SceneText[];
  /** ROS Marker 的 POINTS：点 + 颜色，场景解析器并进点缓冲（SceneUpdate 自己没有点类型）。
   *  colors 与 points 等长时逐点着色，否则用 color */
  points3d?: { points: RosPoint[]; color: RosColor; colors?: RosColor[]; pose?: { position: RosPoint; orientation?: { x: number; y: number; z: number; w: number } } };
}

// ---------- 工具 ----------

const Q_IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

function quatFromYaw(yaw: number) {
  return { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) };
}

function colorFromRos(c: { r?: number; g?: number; b?: number; a?: number } | undefined, fallback: RosColor): RosColor {
  if (!c) return fallback;
  return {
    r: typeof c.r === "number" ? c.r : fallback.r,
    g: typeof c.g === "number" ? c.g : fallback.g,
    b: typeof c.b === "number" ? c.b : fallback.b,
    a: typeof c.a === "number" ? c.a : fallback.a,
  };
}

function poseOf(p: { position?: RosPoint; orientation?: { x: number; y: number; z: number; w: number } } | undefined) {
  return {
    position: p?.position ?? { x: 0, y: 0, z: 0 },
    orientation: p?.orientation ?? Q_IDENTITY,
  };
}

// ---------- LaserScan（sensor_msgs/LaserScan）----------

export interface RosLaserScan {
  header?: { frame_id?: string };
  angle_min: number;
  angle_max: number;
  angle_increment: number;
  range_min: number;
  range_max: number;
  ranges: number[];
  intensities?: number[];
}

/** LaserScan → 折线（按有效距离切段，颜色按强度）。 */
export function adaptLaserScan(msg: RosLaserScan, color: RosColor = { r: 1, g: 0.4, b: 0.2, a: 1 }): AdaptedEntity {
  const pts: RosPoint[] = [];
  const n = msg.ranges?.length ?? 0;
  for (let i = 0; i < n; i++) {
    const r = msg.ranges[i];
    if (!Number.isFinite(r) || r < msg.range_min || r > msg.range_max) continue;
    const a = msg.angle_min + i * msg.angle_increment;
    pts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r, z: 0 });
  }
  return {
    id: "laserscan",
    frame_id: msg.header?.frame_id,
    lines: pts.length >= 2 ? [{ type: 0, points: pts, color }] : [],
  };
}

// ---------- Path / PoseStamped / PoseArray ----------

export interface RosPoseStamped {
  header?: { frame_id?: string };
  pose: { position: RosPoint; orientation?: { x: number; y: number; z: number; w: number } };
}
export interface RosPath {
  header?: { frame_id?: string };
  poses: RosPoseStamped[];
}
export interface RosPoseArray {
  header?: { frame_id?: string };
  poses: { position: RosPoint; orientation?: { x: number; y: number; z: number; w: number } }[];
}

/** A stamped pose has no body geometry. Show the measured axes and a +X heading glyph. */
export function adaptPoseStamped(msg: RosPoseStamped): AdaptedEntity | null {
  const frame = msg?.header?.frame_id;
  const p = msg?.pose?.position;
  const q = msg?.pose?.orientation;
  if (typeof frame !== "string" || !frame.trim() || !p || !q ||
      ![p.x, p.y, p.z].every(v => Number.isFinite(v) && Number.isFinite(Math.fround(v))) ||
      ![q.x, q.y, q.z, q.w].every(Number.isFinite)) return null;
  const norm = Math.hypot(q.x, q.y, q.z, q.w);
  if (!Number.isFinite(norm) || norm < 1e-12) return null;
  const pose = {
    position: p,
    orientation: { x: q.x / norm, y: q.y / norm, z: q.z / norm, w: q.w / norm },
  };
  return {
    id: "pose", sceneRole: "pose", frame_id: frame, data: msg,
    poses: [{ pose }],
    arrows: [{
      pose, shaft_length: 2.3, shaft_diameter: 0.13, head_length: 0.7, head_diameter: 0.45,
      color: { r: 1, g: 0.2, b: 0.2, a: 1 },
    }],
    texts: [{
      pose: { position: { ...p, z: p.z + 3.65 } },
      text: `${frame}  (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) m`,
      font_size: 13, color: { r: 0.7, g: 0.8, b: 1, a: 1 },
    }],
  };
}

/** Path → 折线 + 每点小坐标轴（可选）。 */
export function adaptPath(msg: RosPath, color: RosColor = { r: 0.3, g: 0.9, b: 0.5, a: 1 }): AdaptedEntity {
  const pts = (msg.poses ?? []).map((p) => p.pose.position);
  const lines: SceneLine[] = [];
  if (pts.length >= 2) lines.push({ type: 0, points: pts, color });
  if (pts.length === 0) return { id: "path", frame_id: msg.header?.frame_id, lines: [] };
  return {
    id: "path",
    sceneRole: "path",
    data: msg,
    frame_id: msg.header?.frame_id,
    lines,
    texts: [
      {
        pose: { position: pts[pts.length - 1] },
        text: `${pts.length}`,
        font_size: 12,
        color,
      },
    ],
  };
}

/** PoseArray → 每点小箭头（3 轴短线）。 */
export function adaptPoseArray(msg: RosPoseArray, color: RosColor = { r: 0.9, g: 0.6, b: 0.2, a: 1 }): AdaptedEntity {
  const lines: SceneLine[] = [];
  const L = 0.3;
  for (const p of msg.poses ?? []) {
    const { x, y, z } = p.position;
    // 只画朝向短线（yaw）
    const q = p.orientation ?? Q_IDENTITY;
    const yaw = Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
    lines.push({
      type: 2,
      points: [
        { x, y, z },
        { x: x + Math.cos(yaw) * L, y: y + Math.sin(yaw) * L, z },
      ],
      color,
    });
  }
  return { id: "posearray", frame_id: msg.header?.frame_id, sceneRole: "pose", data: msg, lines };
}

// ---------- Marker / MarkerArray ----------

export const MARKER_ARROW = 0;
export const MARKER_CUBE = 1;
export const MARKER_SPHERE = 2;
export const MARKER_CYLINDER = 3;
export const MARKER_LINE_STRIP = 4;
export const MARKER_LINE_LIST = 5;
export const MARKER_CUBE_LIST = 6;
export const MARKER_SPHERE_LIST = 7;
export const MARKER_POINTS = 8;
export const MARKER_TEXT_VIEW_FACING = 9;
export const MARKER_MESH_RESOURCE = 10;
export const MARKER_TRIANGLE_LIST = 11;

export interface RosMarker {
  header?: { frame_id?: string };
  ns?: string;
  id?: number;
  type: number;
  action?: number;
  pose?: { position: RosPoint; orientation?: { x: number; y: number; z: number; w: number } };
  scale?: RosPoint;
  color?: { r: number; g: number; b: number; a: number };
  points?: RosPoint[];
  colors?: { r: number; g: number; b: number; a: number }[];
  text?: string;
  /** 寿命（秒）→ lifetime */
  lifetime?: { sec: number; nanosec: number };
}
export interface RosMarkerArray {
  markers: RosMarker[];
}

const DEFAULT_MARKER_COLOR: RosColor = { r: 0.6, g: 0.8, b: 1, a: 1 };

/** 单个 Marker → 图元（按 type 分派）。 */
export function adaptMarker(m: RosMarker): AdaptedEntity {
  const color = colorFromRos(m.color, DEFAULT_MARKER_COLOR);
  const pose = poseOf(m.pose);
  const size = m.scale ?? { x: 1, y: 1, z: 1 };
  const ent: AdaptedEntity = {
    id: `${m.ns ?? "marker"}/${m.id ?? 0}`,
    data: m,
    frame_id: m.header?.frame_id,
    lifetime: m.lifetime ? { sec: m.lifetime.sec, nsec: m.lifetime.nanosec } : undefined,
  };
  const pts = m.points ?? [];
  switch (m.type) {
    case MARKER_ARROW:
      ent.arrows = [
        {
          pose,
          shaft_length: size.z || 1,
          shaft_diameter: Math.max(0.01, (size.x || 0.1) * 0.5),
          head_length: Math.max(0.01, (size.z || 1) * 0.25),
          head_diameter: size.x || 0.2,
          color,
        },
      ];
      break;
    case MARKER_CUBE:
      ent.cubes = [{ pose, size: { x: size.x || 1, y: size.y || 1, z: size.z || 1 }, color }];
      break;
    case MARKER_SPHERE:
      ent.spheres = [{ pose, size: { x: size.x || 1, y: size.y || 1, z: size.z || 1 }, color }];
      break;
    case MARKER_CYLINDER:
      ent.cylinders = [
        {
          pose,
          size: { x: size.x || 1, y: size.y || 1, z: size.z || 1 },
          bottom_scale: 1,
          top_scale: 1,
          color,
        },
      ];
      break;
    case MARKER_LINE_STRIP:
      ent.lines = [{ type: 0, points: pts, color, pose }];
      break;
    case MARKER_LINE_LIST:
      ent.lines = [{ type: 2, points: pts, color, pose }];
      break;
    case MARKER_CUBE_LIST:
      ent.cubes = pts.map((p) => ({ pose: { position: p, orientation: Q_IDENTITY }, size: { x: size.x || 0.2, y: size.y || 0.2, z: size.z || 0.2 }, color }));
      break;
    case MARKER_SPHERE_LIST:
      ent.spheres = pts.map((p) => ({ pose: { position: p, orientation: Q_IDENTITY }, size: { x: size.x || 0.2, y: size.y || 0.2, z: size.z || 0.2 }, color }));
      break;
    case MARKER_POINTS: {
      // ROS 的约定：colors 与 points 等长时逐点着色，否则用 Marker 的 color；
      // 位置不是有限数的点丢掉（两条数组要保持对齐）
      const perPoint = !!m.colors && m.colors.length === pts.length;
      const points: RosPoint[] = [];
      const colors: RosColor[] = [];
      pts.forEach((p, i) => {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return;
        points.push(p);
        colors.push(perPoint ? colorFromRos(m.colors![i], color) : color);
      });
      ent.points3d = { points, color, colors, pose: m.pose };
      break;
    }
    case MARKER_TEXT_VIEW_FACING:
      ent.texts = [{ pose: { position: pose.position }, text: m.text ?? "", font_size: 12, color }];
      break;
    default:
      // MESH_RESOURCE / TRIANGLE_LIST：暂以线框近似
      if (pts.length >= 2) ent.lines = [{ type: m.type === MARKER_TRIANGLE_LIST ? 2 : 0, points: pts, color, pose }];
      break;
  }
  return ent;
}

export function adaptMarkerArray(arr: RosMarkerArray): AdaptedEntity[] {
  return (arr.markers ?? []).filter((m) => (m.action ?? 0) !== 2).map(adaptMarker);
}

// ---------- OccupancyGrid ----------

export interface RosOccupancyGrid {
  header?: { frame_id?: string };
  info: { width: number; height: number; resolution: number; origin?: { position: RosPoint; orientation?: { x: number; y: number; z: number; w: number } } };
  data: number[];
}

/** OccupancyGrid → 每格一个小方块（空闲=蓝灰，占用=砖红，未知=跳过）。
 *  两端都选在浅色、深色画布底色上看得清的色：rviz 那种白/黑配，在任一种主题下都有一端融进背景。 */
export function adaptOccupancyGrid(g: RosOccupancyGrid, maxCells = 20000): AdaptedEntity {
  const { width, height, resolution } = g.info;
  const origin = g.info.origin?.position ?? { x: 0, y: 0, z: 0 };
  const cubes: SceneCube[] = [];
  const step = Math.max(1, Math.ceil((width * height) / maxCells));
  for (let i = 0; i < width * height; i += step) {
    const v = g.data[i];
    if (v < 0) continue; // 未知
    const cx = i % width;
    const cy = Math.floor(i / width);
    const occ = v / 100;
    cubes.push({
      pose: {
        position: {
          x: origin.x + (cx + 0.5) * resolution,
          y: origin.y + (cy + 0.5) * resolution,
          z: 0,
        },
        orientation: Q_IDENTITY,
      },
      size: { x: resolution, y: resolution, z: 0.05 },
      color: { r: 0.47 + 0.45 * occ, g: 0.56 - 0.26 * occ, b: 0.67 - 0.51 * occ, a: 0.9 },
    });
  }
  return { id: "occupancy", frame_id: g.header?.frame_id, cubes };
}

// ---------- TFMessage ----------

export interface RosTransformStamped {
  header?: { frame_id?: string };
  child_frame_id?: string;
  transform: { translation: RosPoint; rotation: { x: number; y: number; z: number; w: number } };
}
export interface RosTFMessage {
  transforms: RosTransformStamped[];
}

/** TFMessage → TF 边（与 tf_snapshot 的 TfEdge 同形）。 */
export function adaptTFMessage(msg: RosTFMessage): { parent: string; child: string; translation: [number, number, number]; rotation: [number, number, number, number] }[] {
  return (msg.transforms ?? []).map((t) => ({
    parent: t.header?.frame_id ?? "",
    child: t.child_frame_id ?? "",
    translation: [t.transform.translation.x, t.transform.translation.y, t.transform.translation.z],
    rotation: [t.transform.rotation.x, t.transform.rotation.y, t.transform.rotation.z, t.transform.rotation.w],
  }));
}

/** 把 AdaptedEntity 转成 parseSceneUpdate 的输入形状。 */
export function toSceneEntities(ents: AdaptedEntity[]): { entities: AdaptedEntity[] } {
  return { entities: ents };
}

export { quatFromYaw };
