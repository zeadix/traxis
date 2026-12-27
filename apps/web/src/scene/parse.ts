/**
 * SceneUpdate 解析：foxglove.SceneUpdate JSON -> 渲染用图元缓冲。
 *
 * 支持（v3，GPU instancing）：arrows / cubes / spheres / cylinders / lines / triangles / texts / poses；
 *  - 参数化图元（盒/球/柱/箭头）输出**实例记录**（mat3 行 + 平移 + size + 颜色 + 圆台缩放，
 *    21 float），实体在 GPU 展开，只有主动开启线框或描边时才为实例附加边线；
 *  - 任意几何（lines/triangles/poses 轴）仍 CPU 展开（本质是动态顶点）；
 *  - 四元数旋转与 TF 帧变换在 CPU 侧组合进实例的 mat3/平移（世界 = Frame ∘ Pose ∘ 局部）；
 *  - 球 size 语义 = 直径（对齐 Foxglove；单位网格半径 0.5）；
 *  - texts 走 atlas 纹理（parse 阶段只生成 quad + uv，颜色随贴图采样）；
 *  - models：内嵌 glb（base64 或字节数组）解析后按 pose/scale/color 变换并入三角流。
 *
 * 实体生命周期（id 替换 / lifetime 过期 / deletions）由 EntityStore 在 Scene3DPanel 侧处理，
 * 本文件只负责"单条 SceneUpdate 消息"的解析。
 */
import { adaptColor, adaptTextColor } from "../theme.ts";
import type { ScenePaint, SceneRole } from "./appearance";

export interface SceneLines {
  /** Per-segment stroke multiplier. Absent for the common all-unit-width case. */
  widths?: Float32Array;
  /** line-list 展开（每段 2 顶点），交错 xyz + rgba */
  vertexData: Float32Array;
  vertexCount: number;
  /** 透明/不透明标记（line 无透明度即全部 false） */
  transparent: Uint8Array;
  transparentCount: number;
}

export interface SceneTriangles {
  /** Physical mesh bounds for wire-only models (which have no filled triangles). */
  wireBounds?: Bounds;
  /** triangle-list 展开：仅用户 triangles 图元 + poses 轴线走 lines，xyz+rgba */
  vertexData: Float32Array;
  vertexCount: number;
  transparent: Uint8Array;
  transparentCount: number;
}

/** 实例集合：交错实例记录（INSTANCE_STRIDE float/实例）。 */
export interface ObjectRef {channel: number; id: string}
export interface ObjectLink {
  linkedObject?: ObjectRef | null;
  onLinkObject?: (object: ObjectRef | null) => void;
}
export interface InstanceSet {
  entityIds?: (string | undefined)[];
  vertexData: Float32Array;
  /** 实例数（非顶点数）。 */
  count: number;
}

// Track picking offsets per channel, without allocating an ObjectRef for
// every grid cell each time another layer changes. Keep only the ID arrays.
export class CubeLinks {
  private readonly spans: {channel: number; start: number; ids: (string | undefined)[]}[] = [];
  private count = 0;

  append(channel: number, bucket: InstanceSet) {
    if (bucket.count && bucket.entityIds) {
      this.spans.push({channel, start: this.count, ids: bucket.entityIds});
    }
    this.count += bucket.count;
  }

  get(index: number): ObjectRef | undefined {
    for (const {channel, start, ids} of this.spans) {
      if (index < start) return;
      if (index >= start + ids.length) continue;
      const id = ids[index - start];
      return id ? {channel, id} : undefined;
    }
  }

  indexOf(link: ObjectRef): number {
    if (!link.id) return -1;
    for (const {channel, start, ids} of this.spans) {
      if (channel !== link.channel) continue;
      const i = ids.indexOf(link.id);
      if (i >= 0) return start + i;
    }
    return -1;
  }
}

const shapes = ["cube", "sphere", "cylinder", "cone"] as const;
type Shape = typeof shapes[number];
type Picked = {type:Shape; index:number; transparent?:boolean};

// Every shape and opacity bucket has its own offsets in mergeScenes. Resolve
// against those offsets rather than assuming that a picked index survives a seek.
export class SceneLinks {
  private readonly groups = new Map<Shape, {opaque:CubeLinks; transparent:CubeLinks}>();

  append(channel:number, meshes:ParsedScene["meshes"]) {
    for (const shape of shapes) {
      const mesh = meshes[shape];
      if (!mesh.opaque.count && !mesh.transparent.count) continue;
      let pair = this.groups.get(shape);
      if (!pair) {
        pair = {opaque:new CubeLinks(), transparent:new CubeLinks()};
        this.groups.set(shape, pair);
      }
      pair.opaque.append(channel, mesh.opaque);
      pair.transparent.append(channel, mesh.transparent);
    }
  }

  get(pick:Picked) {
    return this.groups.get(pick.type)?.[pick.transparent ? "transparent":"opaque"].get(pick.index);
  }

  find(link:ObjectRef, previous?:Picked):Picked | undefined {
    const same = previous && this.get(previous);
    if (same?.channel === link.channel && same.id === link.id) return previous;
    const locate = (type:Shape) => {
      const pair = this.groups.get(type);
      if (!pair) return;
      const solid = pair.opaque.indexOf(link);
      if (solid >= 0) return {type,index:solid,transparent:false};
      const index = pair.transparent.indexOf(link);
      if (index >= 0) return {type,index,transparent:true};
    };
    if (previous) {
      const matched = locate(previous.type);
      if (matched) return matched;
    }
    for (const shape of shapes) {
      if (shape === previous?.type) continue;
      const matched = locate(shape);
      if (matched) return matched;
    }
  }
}

/** 一类参数化图元的实例（按透明度分桶）。 */
export interface MeshInstances {
  opaque: InstanceSet;
  transparent: InstanceSet;
}

/** 实例记录步长（float）：mat3 行主序(9) + 平移(3) + size(3) + 颜色(4) + 圆台缩放(2)。 */
export const INSTANCE_STRIDE = 21;

export interface TextQuad {
  /** 4 顶点（双三角），交错 xy(billboard 锚点 z) + uv + rgba + size(xy 屏幕像素) */
  vertexData: Float32Array;
  vertexCount: number;
  /** 文字原始字符串（供 atlas 生成；按渲染顺序） */
  labels: string[];
  /** 同步挂到 stats 供 UI 提示超出 atlas 丢弃的文字数 */
  droppedCount: number;
}

export interface ParsedScene {
  lines: SceneLines;
  triangles: SceneTriangles;
  /** 参数化图元实例（GPU 展开）：cube / sphere / cylinder（含箭头杆）/ cone（箭头头）。 */
  meshes: { cube: MeshInstances; sphere: MeshInstances; cylinder: MeshInstances; cone: MeshInstances };
  texts: TextQuad;
  /** 场景中心（相机目标）。 */
  center: [number, number, number];
  /** 场景半径（相机距离建议）。 */
  radius: number;
  /** ROS Marker 的 POINTS 并进来的点（xyz + rgba，7 float/点）；没有时长度为 0 */
  markerPoints: Float32Array;
  /** Keep original marker RGB only if a display override actually changed it. */
  markerSource?: Float32Array;
  markerTopic?: string;
  /** 解析不了 coordinate 系的 frame_id → 引用它的次数：这些图元按原样画在了错误的位置上 */
  unresolvedFrames: [string, number][];
  /** 图元统计。 */
  stats: {
    lines: number;
    linePoints: number;
    cubes: number;
    spheres: number;
    cylinders: number;
    arrows: number;
    triangles: number;
    trianglesPoints: number;
    texts: number;
    poses: number;
    models: number;
    /** ROS Marker 的 POINTS */
    points: number;
  };
}

// ---------- 输入形状（foxglove.SceneUpdate JSON） ----------

interface Vec3 { x: number; y: number; z: number }
interface Quat { x: number; y: number; z: number; w: number }
interface Color { r: number; g: number; b: number; a: number }
interface Pose { position: Vec3; orientation?: Quat }

/** 帧变换（TF 树求值结果）：局部 3x3 行主序旋转 + 平移，把 frame 系点映射到 fixed 系。 */
export interface FrameXform {
  m: Float32Array; // 9 元素行主序
  t: [number, number, number];
}
/** frame_id → 帧变换解析器（不可解析的帧返回 null，实体按原样绘制）。 */
export type FrameResolver = (frameId: string) => FrameXform | null;

/** 模型解析器（B9）：按 ModelPrimitive 取已解析的 glb 网格；未加载返回 null。 */
export type ModelData = string | number[] | Uint8Array;
export type ModelResolver = (model: { url?: string; data?: ModelData }) => import("./gltf").GltfMesh | null | undefined;

/** Tags added by internal adapters. Input entities remain untouched. */
interface SceneTag { sceneRole?: SceneRole }

interface LinePrimitive extends SceneTag {
  type?: number; // 0 LINE_STRIP, 1 LINE_LOOP, 2 LINE_LIST
  pose?: Pose;
  thickness?: number; // 未使用（WebGPU 不支持粗线）
  scale_invariant?: boolean; // 未使用
  points?: Vec3[];
  color?: Color;
  colors?: Color[];
  indices?: number[];
}
interface CubePrimitive extends SceneTag { pose?: Pose; size?: Vec3; color?: Color }
interface SpherePrimitive extends SceneTag { pose?: Pose; size?: Vec3; color?: Color }
interface CylinderPrimitive extends SceneTag {
  pose?: Pose;
  size?: Vec3;
  bottom_scale?: number;
  top_scale?: number;
  color?: Color;
}
interface ArrowPrimitive extends SceneTag {
  pose?: Pose;
  shaft_length?: number;
  shaft_diameter?: number;
  head_length?: number;
  head_diameter?: number;
  color?: Color;
}
interface TriangleListPrimitive extends SceneTag {
  pose?: Pose;
  points?: Vec3[];
  color?: Color;
  colors?: Color[];
  indices?: number[];
}
interface TextPrimitive extends SceneTag {
  pose?: Pose;
  billboard?: boolean;
  font_size?: number;
  scale_invariant?: boolean; // 未使用
  color?: Color;
  text?: string;
}
interface ModelPrimitive extends SceneTag {
  pose?: Pose;
  scale?: Vec3;
  color?: Color;
  override_color?: boolean;
  url?: string;
  media_type?: string;
  /** 内嵌模型字节：base64 字符串，或 JSON 的字节数组（foxglove json 编码两种都见过） */
  data?: ModelData;
}
export interface SceneEntity extends SceneTag {
  timestamp?: { sec: number; nsec: number };
  frame_id?: string;
  id?: string;
  lifetime?: { sec: number; nsec: number };
  frame_locked?: boolean;
  metadata?: { key: string; value: string }[];
  deviceType?: string;
  arrows?: ArrowPrimitive[];
  cubes?: CubePrimitive[];
  spheres?: SpherePrimitive[];
  cylinders?: CylinderPrimitive[];
  lines?: LinePrimitive[];
  triangles?: TriangleListPrimitive[];
  texts?: TextPrimitive[];
  models?: ModelPrimitive[];
  // poses 是 foxglove.PosesInFrame（不在 SceneEntity 内）的常见用法：
  // 这里也允许在 entity 上携带（兼容真实语料/未来扩展），与官方 8 图元并列。
  poses?: (SceneTag & { pose?: Pose })[];
  points3d?: SceneTag & { points: Vec3[]; color?: Color; colors?: Color[]; pose?: Pose };
}
interface SceneUpdate {
  entities?: SceneEntity[];
  deletions?: { type?: number; id?: string; timestamp?: { sec: number; nsec: number } }[];
}

// ---------- 常量 ----------

const DEFAULT_COLOR: Color = { r: 0.4, g: 0.7, b: 1.0, a: 1.0 };
const AXIS_LEN = 3; // 坐标轴长度（poses）
const SHAFT_TO_X = new Float32Array([0,0,1, 0,1,0, -1,0,0]);

function colorOf(c: Color | undefined): Color {
  return c ?? DEFAULT_COLOR;
}

const ALPHA_THRESHOLD = 0.999;

// ---------- 四元数 / 矩阵工具 ----------

type Mat3 = Float32Array; // 9 元素，行主序

const IDENTITY = Float32Array.of(1,0,0, 0,1,0, 0,0,1);

/** 四元数 → 3x3 行主序旋转矩阵。无 orientation 走单位。 */
function quatToMat3(q: Quat | undefined): Mat3 {
  if (!q || (q.x === 0 && q.y === 0 && q.z === 0 && q.w === 1)) return IDENTITY;
  const m = new Float32Array(9);
  const x = q.x, y = q.y, z = q.z, w = q.w;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  m[0] = 1 - 2 * (yy + zz);
  m[1] = 2 * (xy - wz);
  m[2] = 2 * (xz + wy);
  m[3] = 2 * (xy + wz);
  m[4] = 1 - 2 * (xx + zz);
  m[5] = 2 * (yz - wx);
  m[6] = 2 * (xz - wy);
  m[7] = 2 * (yz + wx);
  m[8] = 1 - 2 * (xx + yy);
  return m;
}

/** 局部点 (m, p) → 世界点（旋转 + 平移），返回 Vec3。 */
function transformPoint(m: Mat3, p: Vec3, off: Vec3): Vec3 {
  return {
    x: m[0] * p.x + m[1] * p.y + m[2] * p.z + off.x,
    y: m[3] * p.x + m[4] * p.y + m[5] * p.z + off.y,
    z: m[6] * p.x + m[7] * p.y + m[8] * p.z + off.z,
  };
}

function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  const o = new Float32Array(9);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) {
      o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  return o;
}
function mat3Vec(a: Mat3, v: Vec3): Vec3 {
  return {
    x: a[0] * v.x + a[1] * v.y + a[2] * v.z,
    y: a[3] * v.x + a[4] * v.y + a[5] * v.z,
    z: a[6] * v.x + a[7] * v.y + a[8] * v.z,
  };
}

/**
 * 组合实体级变换：世界 = Frame ∘ Pose ∘ 局部。
 * frame_id 不可解析（无 TF/断链）时退化为仅 Pose（与无 TF 行为一致）。
 */
function entityXform(
  pose: Pose | undefined,
  frameId: string | undefined,
  resolveFrame?: FrameResolver,
): { m: Mat3; off: Vec3 } {
  const m = quatToMat3(pose?.orientation);
  const off = pose?.position ?? { x: 0, y: 0, z: 0 };
  if (!frameId || !resolveFrame) return { m, off };
  const fx = resolveFrame(frameId);
  if (!fx) return { m, off };
  return {
    m: m === IDENTITY ? fx.m : mat3Mul(fx.m, m),
    off: (() => {
      const p = mat3Vec(fx.m, off);
      return { x: p.x + fx.t[0], y: p.y + fx.t[1], z: p.z + fx.t[2] };
    })(),
  };
}

// A uniform grid has a single rotation and half extent in world space.
// Check all dimensions and rotations before using the shared transform.
// Mixed primitives, including rotated markers, use the normal per-box path.
function uniformBoxes(cubes: CubePrimitive[]) {
  if (cubes.length < 64) return false;
  const size = cubes[0].size;
  if (!size || !isFinitePt(size)) return false;
  for (const {size:s, pose} of cubes) {
    const q = pose?.orientation;
    if (!s || s.x!==size.x || s.y!==size.y || s.z!==size.z || !pose?.position ||
        (q && (q.x!==0 || q.y!==0 || q.z!==0 || q.w!==1))) return false;
  }
  return true;
}

// ---------- 推送辅助 ----------

function pushVert(arr: number[], x: number, y: number, z: number, c: Color, light=1) {
  arr.push(x, y, z, c.r*light, c.g*light, c.b*light, c.a);
}
// ---------- 边界追踪 ----------

interface Bounds { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }
function newBounds(): Bounds {
  return { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
}
function isFinitePt(p: Vec3): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}
function trackB(b: Bounds, p: Vec3): boolean {
  if (!isFinitePt(p)) return false;
  b.minX = Math.min(b.minX, p.x);
  b.minY = Math.min(b.minY, p.y);
  b.minZ = Math.min(b.minZ, p.z);
  b.maxX = Math.max(b.maxX, p.x);
  b.maxY = Math.max(b.maxY, p.y);
  b.maxZ = Math.max(b.maxZ, p.z);
  return true;
}

// ---------- 图元展开（接收变换后的"已变换点"与图元级色） ----------

type Paint = Color & Partial<Pick<ReturnType<ScenePaint["paint"]>, "surface" | "lineWidth" | "textScale">>;

function styleOf(style: ScenePaint | undefined, entity: SceneEntity, prim: SceneTag,
                 role: SceneRole, color: Color): Paint {
  if (style) {
    // Labels use their own contrast and size policy even on a tagged robot.
    const kind = prim.sceneRole ?? (role === "label" ? role : entity.sceneRole ?? role);
    return style.paint(kind, color, entity);
  }
  if (role === "line") {
    const [r,g,b] = adaptColor(color.r, color.g, color.b);
    return {r,g,b,a:color.a};
  }
  if (role === "label") {
    const [r,g,b,a] = adaptTextColor(color.r, color.g, color.b, color.a);
    return {r,g,b,a};
  }
  return color;
}

function stroke(c: Paint): Paint {
  if (c.surface !== "outline") return c;
  const bias = .2126*c.r + .7152*c.g + .0722*c.b > .5 ? 0 : .6;
  return {r:c.r*.4+bias, g:c.g*.4+bias, b:c.b*.4+bias, a:c.a, lineWidth:c.lineWidth};
}

// Retain wire instances for ray picking, linked selections and camera fitting.
// The renderer skips the transparent fill. Geometry bounds and IDs never change.
function fill(c: Paint): Color {
  return c.surface === "wire" ? {r:c.r,g:c.g,b:c.b,a:0} : c;
}

// A wire scene can have millions of segments. Grow packed arrays directly so
// the parser does not also hold a JS number[] copy of all expanded vertices.
class LineWriter {
  private vertices = new Float32Array(0);
  private widths?: Float32Array;
  private segments = 0;

  segment(a: Vec3, b: Vec3, ca: Paint, cb = ca) {
    const at = this.segments*14;
    if (at === this.vertices.length) {
      const next = new Float32Array(Math.max(32*14, at*2));
      next.set(this.vertices);
      this.vertices = next;
    }
    const v = this.vertices;
    v[at] = a.x; v[at+1] = a.y; v[at+2] = a.z;
    v[at+3] = ca.r; v[at+4] = ca.g; v[at+5] = ca.b; v[at+6] = ca.a;
    v[at+7] = b.x; v[at+8] = b.y; v[at+9] = b.z;
    v[at+10] = cb.r; v[at+11] = cb.g; v[at+12] = cb.b; v[at+13] = cb.a;
    const width = ca.lineWidth ?? 1;
    if (width !== 1 || this.widths) {
      if (!this.widths || this.widths.length === this.segments) {
        const next = new Float32Array(v.length/14).fill(1);
        if (this.widths) next.set(this.widths);
        this.widths = next;
      }
      this.widths[this.segments] = width;
    }
    this.segments++;
  }

  path(points: Vec3[], type: number, color: Paint, colors?: Paint[]) {
    const n = points.length;
    if (n < 2) return;
    for (let i=0; i+1<n; i+=type===2 ? 2 : 1) {
      this.segment(points[i],points[i+1],colors?.[i] ?? color,colors?.[i+1] ?? color);
    }
    if (type === 1 && n > 2) this.segment(points[n-1], points[0], colors?.[n-1] ?? color, colors?.[0] ?? color);
  }

  finish(): SceneLines {
    const vertexCount = this.segments*2;
    const vertexData = this.vertices.subarray(0, vertexCount*7);
    const transparent = new Uint8Array(vertexCount);
    let transparentCount = 0;
    for (let i=0;i<vertexCount;i++) {
      if (vertexData[i*7+6] < ALPHA_THRESHOLD) { transparent[i] = 1; transparentCount++; }
    }
    return {vertexData, vertexCount, transparent, transparentCount, widths:this.widths?.subarray(0,this.segments)};
  }
}

const circle = (n: number) => Array.from({length:n}, (_,i) => {
  const t = 2*Math.PI*i/n;
  return [Math.cos(t)*.5,Math.sin(t)*.5] as const;
});
const EQUATOR = circle(16);
const MERIDIAN = circle(24);
const RIM = circle(18);

// These curves share unitMeshes' axes and dimensions. No diagonal lines
// across box faces or cylinder caps. Cone and arrow shaft both point along X.
function meshEdges(out: LineWriter, kind: "cube" | "sphere" | "cylinder" | "cone",
                   m: Mat3, off: Vec3, size: Vec3, color: Paint, bs=1, ts=1) {
  if (color.surface !== "wire" && color.surface !== "outline") return;
  const c = stroke(color);
  const at = (x:number,y:number,z:number) => transformPoint(m, {x:x*size.x,y:y*size.y,z:z*size.z},off);
  if (kind === "cube") {
    const corners = Array.from({length:8}, (_,i) => at((i&1)-.5, ((i>>1)&1)-.5, (i>>2)-.5));
    for (let i=0;i<8;i++) for (let bit=1;bit<=4;bit*=2) {
      if (!(i&bit)) out.segment(corners[i],corners[i|bit],c);
    }
  } else if (kind === "sphere") {
    out.path(EQUATOR.map(([a,b])=>at(a,b,0)),1,c);
    out.path(MERIDIAN.map(([a,b])=>at(a,0,b)),1,c);
    out.path(MERIDIAN.map(([a,b])=>at(0,a,b)),1,c);
  } else {
    const ring = (z:number, r:number) => RIM.map(([a,b]) =>
      kind==="cone" ? at(z,a*r,b*r) : at(a*r,b*r,z));
    const bottom = ring(0,bs), top = ring(1,ts);
    if (bs>0) out.path(bottom,1,c);
    if (ts>0) out.path(top,1,c);
    for (let i=0;i<RIM.length;i+=3) out.segment(bottom[i],top[i],c);
  }
}

// ---------- 文本 quad 生成 ----------

/** 文字 quad 每顶点 float 数：xyz(3) + uv(2) + rgba(4) + sizePx(2) */
export const TEXT_VERTEX_STRIDE = 11;

function emitText(
  center: Vec3, billboard: boolean, fontSize: number, c: Color, text: string,
  textVerts: number[], labels: string[],
) {
  if (!text) return;
  // billboard=true: 由渲染器用相机 right/up 在 VS 中展开为屏幕对齐 quad；
  // billboard=false: 沿 -x → +x、xy 平面（与 Foxglove 一致），VS 仍以相机为参考对 quad 做旋转。
  // 这里我们一律输出"屏幕空间尺寸 + 中心世界坐标"，billboard 与否由渲染器区分（v1 全部视为 billboard）。
  void billboard; // 暂统一 billboard
  const size = Math.max(1, fontSize || 12);
  textVerts.push(center.x, center.y, center.z, 0, 0, c.r, c.g, c.b, c.a, size, size);
  textVerts.push(center.x, center.y, center.z, 1, 0, c.r, c.g, c.b, c.a, size, size);
  textVerts.push(center.x, center.y, center.z, 1, 1, c.r, c.g, c.b, c.a, size, size);
  textVerts.push(center.x, center.y, center.z, 0, 1, c.r, c.g, c.b, c.a, size, size);
  labels.push(text);
}

// ---------- 实例输出 ----------

type InstanceBuffer = { data: Float32Array; count: number; entityIds?: InstanceSet["entityIds"] };
type InstBucket = { opaque: InstanceBuffer; transparent: InstanceBuffer };
function newInstBucket(): InstBucket {
  return {
    opaque: {data:new Float32Array(0), count:0},
    transparent: {data:new Float32Array(0), count:0},
  };
}

// Grow the packed GPU layout directly. Large grids otherwise create a second,
// temporary JS array with 21 boxed or double-precision values per cell.
function pushInstance(b: InstBucket, m: Mat3, off: Vec3, size: Vec3, c: Color, bs: number, ts: number, id?: string) {
  const bucket = c.a < ALPHA_THRESHOLD ? b.transparent : b.opaque;
  // Only scene entities with a stable ID participate in linked selection.
  // Preserve offsets for anonymous shapes without allocating an array per mesh.
  if (id || bucket.entityIds) (bucket.entityIds ??= [])[bucket.count] = id;
  const at = bucket.count++ * INSTANCE_STRIDE;
  if (at === bucket.data.length) {
    const grown = new Float32Array(Math.max(at * 2, 4 * INSTANCE_STRIDE));
    grown.set(bucket.data);
    bucket.data = grown;
  }
  const v = bucket.data;
  v.set(m, at);
  v[at+9] = off.x; v[at+10] = off.y; v[at+11] = off.z;
  v[at+12] = size.x; v[at+13] = size.y; v[at+14] = size.z;
  v[at+15] = c.r; v[at+16] = c.g; v[at+17] = c.b; v[at+18] = c.a;
  v[at+19] = bs; v[at+20] = ts;
}

function instSet({data, count, entityIds}: InstanceBuffer): InstanceSet {
  return { vertexData: data.subarray(0, count * INSTANCE_STRIDE), count, entityIds };
}

function appendCubes(
  entity: SceneEntity, cubes: CubePrimitive[], single: boolean,
  resolveFrame: FrameResolver | undefined, renderStyle: ScenePaint | undefined,
  cubeInst: InstBucket,
  lines: LineWriter, bounds: Bounds, unresolved: Map<string, number>,
) {
  // Occupancy grids often share a material across thousands of adjacent
  // cells. The effective paint depends on this entity, primitive role and
  // exact source RGBA. Restart the cache for each entity and each parse.
  const uniform = single && uniformBoxes(cubes);
  const frame = uniform && entity.frame_id ? resolveFrame?.(entity.frame_id) : undefined;
  if (uniform && entity.frame_id && unresolved.has(entity.frame_id)) unresolved.set(entity.frame_id, cubes.length);
  let lastBox: CubePrimitive | undefined;
  let material: Paint | undefined;
  for (let i=0; i<cubes.length; i++) {
    const cube = cubes[i];
    const color = colorOf(cube.color);
    const previous = colorOf(lastBox?.color);
    if (!material || cube.sceneRole !== lastBox?.sceneRole || previous.r !== color.r ||
        previous.g !== color.g || previous.b !== color.b || previous.a !== color.a) {
      material = styleOf(renderStyle,entity,cube,"box",color);
      lastBox = cube;
    }
    const c = material;
    let m: Mat3, off: Vec3;
    if (uniform) {
      m = frame?.m ?? IDENTITY;
      off = cube.pose!.position;
      if (frame) {
        off = mat3Vec(m, off);
        off.x+=frame.t[0]; off.y+=frame.t[1]; off.z+=frame.t[2];
      }
    } else {
      ({m, off} = entityXform(cube.pose, entity.frame_id, resolveFrame));
    }
    const s = cube.size ?? { x: 1, y: 1, z: 1 };
    const face = fill(c);
    // Avoid geometric growth and repeated copies for a single large
    // batch. Mixed opacity still goes through the normal bucket routing.
    if (uniform && i===0) {
      const first = face.a < ALPHA_THRESHOLD ? cubeInst.transparent : cubeInst.opaque;
      first.data = new Float32Array(cubes.length * INSTANCE_STRIDE);
    }
    pushInstance(cubeInst, m, off, s, face, 1, 1, entity.id);
    meshEdges(lines,"cube",m,off,s,c);
    if (uniform) {
      // The common extent can be applied once to the extrema of the
      // centers, before incorporating other primitive types below.
      trackB(bounds,off);
      if (i+1 < cubes.length) continue;
    }
    // The half extent on each world axis is the sum of the projected
    // local half axes. This gives the exact bounds of all eight corners.
    const x = (Math.abs(m[0]*s.x) + Math.abs(m[1]*s.y) + Math.abs(m[2]*s.z)) / 2;
    const y = (Math.abs(m[3]*s.x) + Math.abs(m[4]*s.y) + Math.abs(m[5]*s.z)) / 2;
    const z = (Math.abs(m[6]*s.x) + Math.abs(m[7]*s.y) + Math.abs(m[8]*s.z)) / 2;
    if (uniform) {
      bounds.minX-=x; bounds.minY-=y; bounds.minZ-=z;
      bounds.maxX+=x; bounds.maxY+=y; bounds.maxZ+=z;
    } else {
      trackB(bounds,{x:off.x-x, y:off.y-y, z:off.z-z});
      trackB(bounds,{x:off.x+x, y:off.y+y, z:off.z+z});
    }
  }
}

// ---------- 主解析入口 ----------

export interface ParseVisibility {
  cubes?: boolean;
  spheres?: boolean;
  cylinders?: boolean;
  arrows?: boolean;
  lines?: boolean;
  triangles?: boolean;
  texts?: boolean;
  poses?: boolean;
  grid?: boolean;
}

export function parseSceneUpdate(
  update: { entities?: SceneEntity[]; deletions?: unknown },
  resolveFrame?: FrameResolver,
  visibility?: ParseVisibility,
  resolveModel?: ModelResolver,
  renderStyle?: ScenePaint,
): ParsedScene {
  const vis = {
    cubes: visibility?.cubes !== false,
    spheres: visibility?.spheres !== false,
    cylinders: visibility?.cylinders !== false,
    arrows: visibility?.arrows !== false,
    lines: visibility?.lines !== false,
    triangles: visibility?.triangles !== false,
    texts: visibility?.texts !== false,
    poses: visibility?.poses !== false,
  };
  const u = update as SceneUpdate;
  const lines = new LineWriter();
  const triVerts: number[] = [];
  const triTrans: number[] = [];
  const textVerts: number[] = [];
  const textLabels: string[] = [];
  const markerVerts: number[] = [];
  let markerSource: number[] | undefined;
  const cubeInst = newInstBucket();
  const sphereInst = newInstBucket();
  const cylinderInst = newInstBucket();
  const coneInst = newInstBucket();

  const stats = {
    lines: 0,
    linePoints: 0,
    cubes: 0,
    spheres: 0,
    cylinders: 0,
    arrows: 0,
    triangles: 0,
    trianglesPoints: 0,
    texts: 0,
    poses: 0,
    models: 0,
    points: 0,
  };
  const bounds = newBounds();
  const wireBounds = newBounds();

  const trackP = (p: Vec3) => trackB(bounds, p);

  // One path for model and per-vertex triangles. Stroke a shared indexed edge
  // once so semi-transparent meshes do not acquire darker interior seams.
  function faces(base: Paint, count: number, indices?: number[] | Uint32Array, colors?: Paint[]|((index:number)=>Paint), light?:Float32Array, skipInvisible=false) {
    const edges = base.surface === "wire" || base.surface === "outline";
    const seen = edges && indices?.length ? new Set<number>() : undefined;
    const baseStroke = edges ? stroke(base) : base;
    function edge(a: Vec3, b: Vec3, ca: Paint, cb: Paint, ia: number, ib: number) {
      if (seen) {
        const id = Math.min(ia,ib)*count + Math.max(ia,ib);
        if (seen.has(id)) return;
        seen.add(id);
      }
      lines.segment(a,b,ca===base ? baseStroke : stroke(ca),cb===base ? baseStroke : stroke(cb));
    }
    return (pa: Vec3,pb: Vec3,pc: Vec3,ia: number,ib: number,ic: number) => {
      const ca=typeof colors==="function"?colors(ia):colors?.[ia]??base;
      const cb=typeof colors==="function"?colors(ib):colors?.[ib]??base;
      const cc=typeof colors==="function"?colors(ic):colors?.[ic]??base;
      if(skipInvisible&&ca.a===0&&cb.a===0&&cc.a===0)return;
      trackP(pa); trackP(pb); trackP(pc);
      if (base.surface === "wire") {
        trackB(wireBounds,pa); trackB(wireBounds,pb); trackB(wireBounds,pc);
      } else {
        const tFlag = Math.min(ca.a,cb.a,cc.a) < ALPHA_THRESHOLD ? 1 : 0;
        pushVert(triVerts,pa.x,pa.y,pa.z,ca,light?.[ia]);
        pushVert(triVerts,pb.x,pb.y,pb.z,cb,light?.[ib]);
        pushVert(triVerts,pc.x,pc.y,pc.z,cc,light?.[ic]);
        triTrans.push(tFlag,tFlag,tFlag);
      }
      if (edges) {
        edge(pa,pb,ca,cb,ia,ib);
        edge(pb,pc,cb,cc,ib,ic);
        edge(pc,pa,cc,ca,ic,ia);
      }
    };
  }

  // 哪些 frame_id 解析不了（不在 TF 树里、断链、没选 TF 通道）：记下来交给界面提示，
  // 否则这些图元悄悄画在原处，用户不知道坐标是错的
  const unresolved = new Map<string, number>();
  // Each parse uses a single TF snapshot. Reuse the last lookup, but keep
  // counting each unresolved primitive in the diagnostics.
  const givenResolver = resolveFrame;
  let lastFrame: string | undefined;
  let lastTransform: FrameXform | null = null;
  resolveFrame = givenResolver
    ? (id) => {
        if (lastFrame !== id) {
          lastFrame = id;
          lastTransform = givenResolver(id);
        }
        const fx = lastTransform;
        if (!fx) unresolved.set(id, (unresolved.get(id) ?? 0) + 1);
        return fx;
      }
    : undefined;

  for (const entity of u.entities ?? []) {
    // ---- cubes（实例：单位立方体网格 × 变换）----
    if (vis.cubes && entity.cubes?.length) {
      appendCubes(entity,entity.cubes,u.entities?.length===1,resolveFrame,renderStyle,
        cubeInst,lines,bounds,unresolved);
      stats.cubes += entity.cubes.length;
    }

    // ---- spheres（实例：单位球半径 0.5；size = 直径）----
    for (const sphere of vis.spheres ? entity.spheres ?? [] : []) {
      const c = styleOf(renderStyle,entity,sphere,"sphere",colorOf(sphere.color));
      const pose = sphere.pose;
      const { m, off } = entityXform(pose, entity.frame_id, resolveFrame);
      const s = sphere.size ?? { x: 1, y: 1, z: 1 }; // 各轴直径
      stats.spheres += 1;
      pushInstance(sphereInst, m, off, s, fill(c), 1, 1, entity.id);
      meshEdges(lines,"sphere",m,off,s,c);
      // 边界（保守：用直径外接盒）
      trackP({ x: off.x - s.x / 2, y: off.y - s.y / 2, z: off.z - s.z / 2 });
      trackP({ x: off.x + s.x / 2, y: off.y + s.y / 2, z: off.z + s.z / 2 });
    }

    // ---- cylinders（实例：单位圆柱，圆台缩放在 VS 插值）----
    for (const cyl of vis.cylinders ? entity.cylinders ?? [] : []) {
      const c = styleOf(renderStyle,entity,cyl,"cylinder",colorOf(cyl.color));
      const pose = cyl.pose;
      const { m, off } = entityXform(pose, entity.frame_id, resolveFrame);
      const s = cyl.size ?? { x: 1, y: 1, z: 1 };
      const bs = clamp01(cyl.bottom_scale ?? 1);
      const ts = clamp01(cyl.top_scale ?? 1);
      stats.cylinders += 1;
      pushInstance(cylinderInst, m, off, s, fill(c), bs, ts, entity.id);
      meshEdges(lines,"cylinder",m,off,s,c,bs,ts);
      // 边界（最大缩放外接盒，忽略旋转的保守估计）
      const rmax = Math.max(bs, ts);
      trackP({ x: off.x - (s.x / 2) * rmax, y: off.y - (s.y / 2) * rmax, z: off.z - s.z / 2 });
      trackP({ x: off.x + (s.x / 2) * rmax, y: off.y + (s.y / 2) * rmax, z: off.z + s.z / 2 });
    }

    // ---- arrows（两个实例：圆柱杆 + 圆锥头；单位朝向 +x）----
    for (const arrow of vis.arrows ? entity.arrows ?? [] : []) {
      const c = styleOf(renderStyle,entity,arrow,"arrow",colorOf(arrow.color));
      const pose = arrow.pose;
      const { m, off } = entityXform(pose, entity.frame_id, resolveFrame);
      const shaftLen = arrow.shaft_length ?? 1;
      const shaftDia = arrow.shaft_diameter ?? 0.2;
      const headLen = arrow.head_length ?? 0.3;
      const headDia = arrow.head_diameter ?? 0.4;
      stats.arrows += 1;
      // 杆：x ∈ [0, shaftLen]，截面 yz = shaftDia
      const shaft = {x:shaftDia,y:shaftDia,z:shaftLen};
      const shaftM = mat3Mul(m,SHAFT_TO_X);
      const face = fill(c);
      pushInstance(cylinderInst, shaftM, off, shaft, face, 1, 1, entity.id);
      meshEdges(lines,"cylinder",shaftM,off,shaft,c);
      // 头：圆锥底在 x=shaftLen、尖端 +headLen
      const headOff: Vec3 = { x: shaftLen, y: 0, z: 0 };
      const headWorldOff: Vec3 = {
        x: m[0] * headOff.x + m[1] * headOff.y + m[2] * headOff.z + off.x,
        y: m[3] * headOff.x + m[4] * headOff.y + m[5] * headOff.z + off.y,
        z: m[6] * headOff.x + m[7] * headOff.y + m[8] * headOff.z + off.z,
      };
      const head = { x: headLen, y: headDia, z: headDia };
      pushInstance(coneInst, m, headWorldOff, head, face, 0, 0, entity.id);
      meshEdges(lines,"cone",m,headWorldOff,head,c,1,0);
      trackP(transformPoint(m,{x:shaftLen+headLen,y:0,z:0},off));
      trackP(headWorldOff);
      trackP(off);
    }

    // ---- lines ----
    for (const line of vis.lines ? entity.lines ?? [] : []) {
      // 这里只剔除无效点；包围盒等变换之后再算（见 worldPts）
      const pts = (line.points ?? []).filter(isFinitePt);
      if (pts.length < 2) continue;
      stats.lines += 1;
      stats.linePoints += pts.length;
      const adaptOne = (raw: Color) => styleOf(renderStyle,entity,line,"line",raw);
      const c = adaptOne(colorOf(line.color));
      const pose = line.pose;
      const { m, off } = entityXform(pose, entity.frame_id, resolveFrame);
      // indices 重映射
      let ordered = pts;
      const perVertex = line.colors?.map(adaptOne);
      let orderedColor = perVertex;
      if (line.indices && line.indices.length > 0) {
        ordered = line.indices.map((i) => pts[i] ?? pts[0]);
        if (perVertex) orderedColor = line.indices.map((i) => perVertex[i] ?? c);
      }
      // 旋转 + 平移。包围盒必须按变换后的点算：坐标系变换（TF）和折线自身的位姿
      // 都会改变它落在哪——按原始点算的话，相机取景会对不准画面
      const worldPts: Vec3[] = ordered.map((p) => {
        const w = transformPoint(m, p, off);
        trackP(w);
        return w;
      });
      const type = line.type ?? 0;
      lines.path(worldPts, type, c, orderedColor);
    }

    // ---- triangles ----
    for (const tri of vis.triangles ? entity.triangles ?? [] : []) {
      // 同 lines：包围盒按变换后的顶点算
      const pts = (tri.points ?? []).filter(isFinitePt);
      if (pts.length < 3) continue;
      stats.triangles += 1;
      stats.trianglesPoints += pts.length;
      const paint = (color:Color) => styleOf(renderStyle,entity,tri,"triangle",color);
      const { m, off } = entityXform(tri.pose, entity.frame_id, resolveFrame);
      const idx = tri.indices?.length ? tri.indices : undefined;
      const face = faces(paint(colorOf(tri.color)),pts.length,idx,tri.colors?.map(paint));
      const n = idx?.length ?? pts.length;
      for (let i=0;i+2<n;i+=3) {
        const a=idx?.[i] ?? i, b=idx?.[i+1] ?? i+1, c=idx?.[i+2] ?? i+2;
        if (!pts[a] || !pts[b] || !pts[c]) continue;
        face(transformPoint(m,pts[a],off), transformPoint(m,pts[b],off), transformPoint(m,pts[c],off),a,b,c);
      }
    }

    // ---- texts ----
    for (const txt of vis.texts ? entity.texts ?? [] : []) {
      const t = txt.text ?? "";
      if (!t) continue;
      stats.texts += 1;
      const raw = colorOf(txt.color);
      const c = styleOf(renderStyle,entity,txt,"label",raw);
      const { off } = entityXform(txt.pose, entity.frame_id, resolveFrame);
      trackP(off); // 文字锚点纳入包围盒：否则相机取景会忽略文字，标签落在视野外
      // Highlighted part names inherit the same font scale as all other labels.
      const scale = txt.sceneRole === "selected" ? renderStyle?.paint("label",raw,entity).textScale : c.textScale;
      const fontSize = (txt.font_size || 12) * (scale ?? 1);
      emitText(off, txt.billboard ?? true, fontSize, c, t, textVerts, textLabels);
    }

    // ---- poses（entity 级坐标轴）----
    for (const ps of vis.poses ? entity.poses ?? [] : []) {
      const pose = ps.pose;
      stats.poses += 1;
      // 3 条线（X红 / Y绿 / Z蓝），长度固定 AXIS_LEN
      const { m, off } = entityXform(pose, entity.frame_id, resolveFrame);
      for (const [len, col] of [[AXIS_LEN, { r: 1, g: 0.2, b: 0.2, a: 1 }], [AXIS_LEN, { r: 0.2, g: 1, b: 0.2, a: 1 }], [AXIS_LEN, { r: 0.2, g: 0.4, b: 1, a: 1 }]] as const) {
        const axis: Vec3 = col.r === 1 ? { x: 1, y: 0, z: 0 } : col.g === 1 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };
        const end: Vec3 = {
          x: m[0] * axis.x * len + m[1] * axis.y * len + m[2] * axis.z * len + off.x,
          y: m[3] * axis.x * len + m[4] * axis.y * len + m[5] * axis.z * len + off.y,
          z: m[6] * axis.x * len + m[7] * axis.y * len + m[8] * axis.z * len + off.z,
        };
        const axisColor = renderStyle?.axes?.[axis.x ? 0 : axis.y ? 1 : 2] ?? col;
        lines.segment(off,end,styleOf(renderStyle,entity,ps,"pose",axisColor));
        trackP(off);
        trackP(end);
      }
    }

    // ---- points3d：ROS Marker 的 POINTS（经适配器进来；SceneUpdate 自己没有点类型）----
    const markerPts = entity.points3d;
    if (markerPts && markerPts.points.length > 0) {
      const { m, off } = entityXform(markerPts.pose, entity.frame_id, resolveFrame);
      const base = styleOf(renderStyle,entity,markerPts,"point",colorOf(markerPts.color));
      markerPts.points.forEach((lp, i) => {
        const wp = transformPoint(m, lp, off);
        const raw = markerPts.colors?.[i];
        const c = raw ? styleOf(renderStyle,entity,markerPts,"point",raw) : base;
        const source = raw ?? colorOf(markerPts.color);
        if (!markerSource && (source.r !== c.r || source.g !== c.g || source.b !== c.b || source.a !== c.a))
          markerSource = markerVerts.slice();
        if (markerSource) pushVert(markerSource, wp.x, wp.y, wp.z, source);
        pushVert(markerVerts, wp.x, wp.y, wp.z, c);
        trackP(wp);
        stats.points += 1;
      });
    }

    // ---- models（B9）：解析出的 glb 网格按 pose/scale/color 变换后并入三角流 ----
    for (const model of vis.triangles ? entity.models ?? [] : []) {
      stats.models += 1;
      const mesh = resolveModel?.(model);
      if (!mesh) continue; // 未加载/解析失败：仅计数（UI 提示）
      const c = styleOf(renderStyle,entity,model,"mesh",model.color ?? {
        r: mesh.color[0], g: mesh.color[1], b: mesh.color[2], a: mesh.color[3]
      });
      const pose = model.pose;
      const { m, off } = entityXform(pose, entity.frame_id, resolveFrame);
      const sc = model.scale ?? { x: 1, y: 1, z: 1 };
      const pos = mesh.positions;
      const vertex = (vi: number) => {
        // glTF 是 Y-up 右手系，3D 场景是 Z-up（ROS 约定）：绕 X 轴 +90° 转换
        //   (x, y, z)_gltf → (x, -z, y)_scene
        // 否则模型会"躺倒/侧向"（车身高沿 Y 而不是 Z）。
        const gx = pos[vi * 3] * sc.x;
        const gy = pos[vi * 3 + 1] * sc.y;
        const gz = pos[vi * 3 + 2] * sc.z;
        const lx = gx;
        const ly = mesh.zUp ? gy : -gz;
        const lz = mesh.zUp ? gz : gy;
        return transformPoint(m, { x: lx, y: ly, z: lz }, off);
      };
      const idx = mesh.indices.length ? mesh.indices : undefined;
      // Static vertex lighting is shared by all backends. Explicit model colors stay literal.
      let light:Float32Array|undefined;
      if(mesh.normals && !model.color && c.surface!=="wire"){
        light=new Float32Array(mesh.vertexCount);
        light.fill(1);
        for(const group of mesh.groups??[]){
          if(group.unlit)continue;
          const rough=group.roughness??1,metal=group.metallic??0;
          const shine=(1-rough)*(.08+.16*metal);
          for(let j=group.start;j<group.start+group.count;j++){
            const id=idx?.[j]??j;
            const x=mesh.normals[3*id]/sc.x,y=mesh.normals[3*id+1]/sc.y,z=mesh.normals[3*id+2]/sc.z;
            const b=mesh.zUp?y:-z,d=mesh.zUp?z:y;
            const len=Math.sqrt(x*x+y*y+z*z);
            if(!Number.isFinite(len)||len<1e-8)continue;
            const worldZ=m[6]*x+m[7]*b+m[8]*d;
            const diffuse=Math.min(1,Math.max(0,(.36*(m[0]*x+m[1]*b+m[2]*d)-.48*(m[3]*x+m[4]*b+m[5]*d)+.8*worldZ)/len));
            light[id]=Math.min(1,.64+.30*diffuse+shine*diffuse**8);
          }
        }
      }
      const rgba=!model.color&&mesh.colors;
      const paintVertex=rgba?(i:number)=>styleOf(renderStyle,entity,model,"mesh",{
        r:rgba[4*i],g:rgba[4*i+1],b:rgba[4*i+2],a:rgba[4*i+3],
      }):undefined;
      let face = faces(c,mesh.vertexCount,idx,paintVertex,light,true);
      let group = 1;
      const n = idx?.length ?? mesh.vertexCount;
      for (let i=0;i+2<n;i+=3) {
        if (!paintVertex && !model.color && mesh.groups?.[group]?.start===i) {
          const [r,g,b,a]=mesh.groups[group++].color;
          face=faces(styleOf(renderStyle,entity,model,"mesh",{r,g,b,a}),mesh.vertexCount,idx,undefined,light,true);
        }
        const ia=idx?.[i] ?? i, ib=idx?.[i+1] ?? i+1, ic=idx?.[i+2] ?? i+2;
        if (Math.max(ia,ib,ic)>=mesh.vertexCount) continue;
        face(vertex(ia),vertex(ib),vertex(ic),ia,ib,ic);
        stats.triangles++;
        stats.trianglesPoints += 3;
      }
    }
    // 注意：entities 可能有空 models 数组（按 JSON 形状），但 hasOwnProperty 仍计
  }

  // 中心/半径
  const center: [number, number, number] = Number.isFinite(bounds.minX)
    ? [(bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2, (bounds.minZ + bounds.maxZ) / 2]
    : [0, 0, 0];
  const radius = Number.isFinite(bounds.minX)
    ? Math.max(1, Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, bounds.maxZ - bounds.minZ) / 2)
    : 10;

  return {
    markerPoints: new Float32Array(markerVerts),
    markerSource: markerSource && new Float32Array(markerSource),
    markerTopic: renderStyle?.topic,
    unresolvedFrames: [...unresolved].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
    lines: lines.finish(),
    triangles: {
      wireBounds: Number.isFinite(wireBounds.minX) ? wireBounds : undefined,
      vertexData: new Float32Array(triVerts),
      vertexCount: triVerts.length / 7,
      transparent: new Uint8Array(triTrans),
      transparentCount: triTrans.reduce((s, v) => s + v, 0),
    },
    meshes: {
      cube: { opaque: instSet(cubeInst.opaque), transparent: instSet(cubeInst.transparent) },
      sphere: { opaque: instSet(sphereInst.opaque), transparent: instSet(sphereInst.transparent) },
      cylinder: { opaque: instSet(cylinderInst.opaque), transparent: instSet(cylinderInst.transparent) },
      cone: { opaque: instSet(coneInst.opaque), transparent: instSet(coneInst.transparent) },
    },
    texts: {
      vertexData: new Float32Array(textVerts),
      vertexCount: textVerts.length / TEXT_VERTEX_STRIDE,
      labels: textLabels,
      droppedCount: 0,
    },
    center,
    radius,
    stats,
  };
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.max(0, Math.min(1, v));
}

// ---------- 多通道合成 ----------

/** 合并多个 ParsedScene（3D 面板多 topic 合成渲染）：顶点流拼接 + 实例拼接 + 包围盒并集。 */
export function mergeScenes(list: ParsedScene[]): ParsedScene | null {
  const valid = list.filter(Boolean);
  if (valid.length === 0) return null;
  if (valid.length === 1) return valid[0];
  const concatI7 = (parts: ParsedScene["lines"][]) => {
    let n = 0;
    let t = 0;
    for (const p of parts) {
      n += p.vertexCount;
      t += p.transparentCount;
    }
    const out = new Float32Array(n * 7);
    const trans = new Uint8Array(n);
    let vo = 0;
    let to = 0;
    for (const p of parts) {
      out.set(p.vertexData, vo);
      trans.set(p.transparent, to);
      vo += p.vertexCount * 7;
      to += p.vertexCount;
    }
    return { vertexData: out, vertexCount: n, transparent: trans, transparentCount: t };
  };
  const lines: SceneLines = concatI7(valid.map((s) => s.lines));
  if (valid.some(s => s.lines.widths)) {
    lines.widths = new Float32Array(lines.vertexCount/2).fill(1);
    let start = 0;
    for (const s of valid) {
      if (s.lines.widths) lines.widths.set(s.lines.widths,start);
      start += s.lines.vertexCount/2;
    }
  }
  const triangles: SceneTriangles = concatI7(valid.map((s) => s.triangles));
  for (const {triangles:{wireBounds:b}} of valid) {
    if (!b) continue;
    const total = triangles.wireBounds ??= newBounds();
    trackB(total,{x:b.minX,y:b.minY,z:b.minZ});
    trackB(total,{x:b.maxX,y:b.maxY,z:b.maxZ});
  }

  const textVerts: number[] = [];
  const labels: string[] = [];
  for (const s of valid) {
    for (let i = 0; i < s.texts.vertexData.length; i++) textVerts.push(s.texts.vertexData[i]);
    for (let i = 0; i < s.texts.labels.length; i++) labels.push(s.texts.labels[i]);
  }

  const mergeSet = (sets: InstanceSet[]) => {
    let count = 0;
    let largest = sets[0];
    for (const s of sets) {
      count += s.count;
      if (s.count > largest.count) largest = s;
    }
    // Like the one-scene case, parsed batches are immutable. An unchanged
    // occupancy grid can be the only translucent contributor for many frames.
    const hasIds = sets.some(s => s.entityIds);
    if (largest.count === count && (!hasIds || largest.entityIds)) return largest;
    const out = new Float32Array(count * INSTANCE_STRIDE);
    const entityIds = hasIds ? new Array<string | undefined>(count) : undefined;
    let off = 0;
    for (const s of sets) {
      out.set(s.vertexData, off * INSTANCE_STRIDE);
      if (entityIds) {
        for (let i = 0; i < s.count; i++) entityIds[off+i] = s.entityIds?.[i];
      }
      off += s.count;
    }
    return {entityIds, vertexData: out, count};
  };
  const mergeMesh = (pick: (s: ParsedScene) => { opaque: { vertexData: Float32Array; count: number }; transparent: { vertexData: Float32Array; count: number } }) => ({
    opaque: mergeSet(valid.map((s) => pick(s).opaque)),
    transparent: mergeSet(valid.map((s) => pick(s).transparent)),
  });

  // 包围盒并集（center±radius 近似）
  let min: [number, number, number] = [Infinity, Infinity, Infinity];
  let max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let anyFinite = false;
  for (const s of valid) {
    for (const i of [0, 1, 2]) {
      min[i] = Math.min(min[i], s.center[i] - s.radius);
      max[i] = Math.max(max[i], s.center[i] + s.radius);
    }
    anyFinite = anyFinite || s.radius > 0;
  }
  const center: [number, number, number] = anyFinite
    ? [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
    : [0, 0, 0];
  const radius = anyFinite
    ? Math.max(1, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2)
    : 10;

  const sum = (f: (s: ParsedScene) => number) => valid.reduce((acc, s) => acc + f(s), 0);
  const markerLength = valid.reduce((acc, s) => acc + s.markerPoints.length, 0);
  const markerPoints = new Float32Array(markerLength);
  for (let i = valid.length - 1, at = markerLength; i >= 0; i--) {
    at -= valid[i].markerPoints.length;
    markerPoints.set(valid[i].markerPoints, at);
  }
  // 没解析的坐标系：多路合并后按 frame 累加
  const frames = new Map<string, number>();
  for (const s of valid) for (const [id, n] of s.unresolvedFrames) frames.set(id, (frames.get(id) ?? 0) + n);
  return {
    markerPoints,
    unresolvedFrames: [...frames].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
    lines,
    triangles,
    meshes: {
      cube: mergeMesh((s) => s.meshes.cube),
      sphere: mergeMesh((s) => s.meshes.sphere),
      cylinder: mergeMesh((s) => s.meshes.cylinder),
      cone: mergeMesh((s) => s.meshes.cone),
    },
    texts: {
      vertexData: new Float32Array(textVerts),
      vertexCount: textVerts.length / TEXT_VERTEX_STRIDE,
      labels,
      droppedCount: 0,
    },
    center,
    radius,
    stats: {
      points: sum((s) => s.stats.points),
      lines: sum((s) => s.stats.lines),
      linePoints: sum((s) => s.stats.linePoints),
      cubes: sum((s) => s.stats.cubes),
      spheres: sum((s) => s.stats.spheres),
      cylinders: sum((s) => s.stats.cylinders),
      arrows: sum((s) => s.stats.arrows),
      triangles: sum((s) => s.stats.triangles),
      trianglesPoints: sum((s) => s.stats.trianglesPoints),
      texts: sum((s) => s.stats.texts),
      poses: sum((s) => s.stats.poses),
      models: sum((s) => s.stats.models),
    },
  };
}
