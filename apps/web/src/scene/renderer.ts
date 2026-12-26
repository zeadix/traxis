import {sceneDrawStats} from "./drawStats";
import {gpuTimer, type TimerDevice, type TimerEncoder} from "../gpu/media-timer";
import {isSoftwareDevice} from "../gpu/video-pipeline";
/**
 * 3D 场景渲染器（WebGPU）。
 *
 * - 共享 GPU device（gpu/video-pipeline 的单例）；
 * - MVP 矩阵 uniform（透视 + 轨道相机，JS 侧 mat4 计算）；
 * - alpha 混合（premultiplied one / one-minus-src-alpha），opaque 先画、transparent 后画；
 * - 三条管线：line-list / triangle-list（不透明+透明两遍）/ point-quad（Phase 4 接入）；
 * - text billboard 管线：VS 用相机 right/up 把世界中心点展开为屏幕对齐 quad，FS 采样 atlas；
 * - 顶点缓冲 grow-only 容量复用（destroy() 时释放）。
 */

// ---- 最小 mat4（列主序） ----
export type Mat4 = Float32Array;

export function mat4Perspective(fovyRad: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovyRad / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

export function mat4Ortho(top: number, right: number, bottom: number, left: number, near: number, far: number): Mat4 {
  const rl = right - left;
  const tb = top - bottom;
  const fn = far - near;
  return new Float32Array([
    2 / rl, 0, 0, 0,
    0, 2 / tb, 0, 0,
    0, 0, -2 / fn, 0,
    -(right + left) / rl, -(top + bottom) / tb, -(far + near) / fn, 1,
  ]);
}

export function mat4LookAt(
  eye: [number, number, number],
  target: [number, number, number],
  up: [number, number, number],
): Mat4 {
  const zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  const zl = Math.hypot(zx, zy, zz) || 1;
  const z0 = zx / zl, z1 = zy / zl, z2 = zz / zl;
  const [x0, x1, x2] = normalize(cross(up, [z0, z1, z2]));
  const [y0, y1, y2] = cross([z0, z1, z2], [x0, x1, x2]);
  return new Float32Array([
    x0, y0, z0, 0,
    x1, y1, z1, 0,
    x2, y2, z2, 0,
    -(x0 * eye[0] + x1 * eye[1] + x2 * eye[2]),
    -(y0 * eye[0] + y1 * eye[1] + y2 * eye[2]),
    -(z0 * eye[0] + z1 * eye[1] + z2 * eye[2]),
    1,
  ]);
}

/** 2D 俯视：相机在上方沿 -Z 看地面。 */
export function mat4LookAtTop(target: [number, number, number], dist: number): Mat4 {
  return mat4LookAt([target[0], target[1], target[2] + dist], target, [0, 1, 0]);
}

function cross(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

export function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  return out;
}

// ---- 场景入参（与 parse.ts ParsedScene 对齐） ----

import type { InstanceSet } from "./parse";
import type { SceneEnvironment } from "./appearance";
import { createSceneGrid, directionalLight, environmentReach, gridLod } from "./environment";
import { clipSpace, createBackdropMesh } from "./backdrop.ts";
import { createLineWidths, createTriangleBatches, createVisibleGrid } from "./renderBatches";
import { hexToRgb01, themeColor } from "../theme";
import { buildUnitCube, buildUnitSphere, buildUnitCylinder, buildUnitCone } from "./unitMeshes";
import { buildAtlas, textTriangles } from "./textAtlas";

export interface SceneBuffers {
  /** Source revision, unchanged by redraws for camera or theme changes. */
  contentKey?: string;
  appearance?: SceneEnvironment;
  carShadow?: boolean;
  lines: { vertexData: Float32Array; vertexCount: number; transparent: Uint8Array; transparentCount: number; widths?: Float32Array };
  triangles: { vertexData: Float32Array; vertexCount: number; transparent: Uint8Array; transparentCount: number };
  /** lines 末尾这段顶点是覆盖层（选中框/车模轮廓/测量标记）：有深度的渲染器最后画、不做深度测试 */
  overlayLineVertices?: number;
  /** Contact shadow vertex prefix. Draw before objects, without depth writes. */
  shadowTriangleVertices?: number;
  /** 网格地面/坐标轴可见性（设置面板控制；缺省显示） */
  showGrid?: boolean;
  /** 参数化图元实例（GPU 展开） */
  meshes: {
    cube: { opaque: InstanceSet; transparent: InstanceSet };
    sphere: { opaque: InstanceSet; transparent: InstanceSet };
    cylinder: { opaque: InstanceSet; transparent: InstanceSet };
    cone: { opaque: InstanceSet; transparent: InstanceSet };
  };
  texts: { vertexData: Float32Array; vertexCount: number; labels: string[]; droppedCount: number };
  /** 点云（xyz+rgba，7 float/点；instance 展开 quad） */
  points?: {
    vertexData: Float32Array;
    vertexCount: number;
    /** 逐点直径（CSS px）。缺省或 0 使用相机的全局点大小。 */
    sizes?: Float32Array;
    /** 分块 AABB（视锥裁剪，千万点 LOD） */
    chunks?: { start: number; count: number; min: [number, number, number]; max: [number, number, number] }[];
    /** 点数预算（超出时按块抽稀） */
    budget?: number;
  };
  center: [number, number, number];
  radius: number;
}

/** 从 MVP 提取 6 个视锥平面（Gribb-Hartmann），法线朝内。 */
export function frustumPlanes(mvp: Mat4): Float32Array {
  const p = new Float32Array(24);
  const m = (r: number, c: number) => mvp[c * 4 + r];
  // 左/右/下/上/近/远
  const rows: [number, number, number][] = [
    [3, 0, 1],
    [3, 0, -1],
    [3, 1, 1],
    [3, 1, -1],
    [3, 2, 1],
    [3, 2, -1],
  ];
  for (let i = 0; i < 6; i++) {
    const [wr, rr, sign] = rows[i];
    for (let c = 0; c < 4; c++) p[i * 4 + c] = m(wr, c) + sign * m(rr, c);
  }
  return p;
}

/** AABB 与视锥相交（保守：任一平面外则剔除）。 */
export function aabbInFrustum(planes: Float32Array, min: [number, number, number], max: [number, number, number]): boolean {
  for (let i = 0; i < 6; i++) {
    const a = planes[i * 4];
    const b = planes[i * 4 + 1];
    const c = planes[i * 4 + 2];
    const d = planes[i * 4 + 3];
    // 取 AABB 上沿法线最远点（positive vertex）
    const px = a >= 0 ? max[0] : min[0];
    const py = b >= 0 ? max[1] : min[1];
    const pz = c >= 0 ? max[2] : min[2];
    if (a * px + b * py + c * pz + d < 0) return false;
  }
  return true;
}

export interface CameraState {
  yaw: number;
  pitch: number;
  dist: number;
  /** 2D 俯视模式（true 时忽略 yaw/pitch，使用正交投影） */
  mode2D: boolean;
  /** 相机目标点（平移用；缺省 = 场景中心） */
  target?: [number, number, number];
  /** 点大小（像素） */
  pointSize?: number;
}

/** 相机 → MVP 矩阵（WebGPU/2D 渲染器与面板侧拾取共用，保证投影一致）。 */
export function buildCamera(
  scene: { center: [number, number, number]; radius: number },
  camera: CameraState,
  aspect: number,
): Mat4 {
  const target = camera.target ?? scene.center;
  const cp = Math.cos(camera.pitch);
  const sp = Math.sin(camera.pitch);
  const dist = Math.max(0.05, camera.dist);
  let proj: Mat4;
  let view: Mat4;
  if (camera.mode2D) {
    // Match the perspective camera's scale at the current distance. The old
    // radius-based ortho scale made switching to top view jump far away.
    const halfH = Math.max(0.05, dist * Math.tan(Math.PI / 6));
    const halfW = halfH * aspect;
    proj = mat4Ortho(halfH, halfW, -halfH, -halfW, -dist * 100, dist * 100);
    view = mat4LookAtTop(target, dist);
  } else {
    // Small models can still have grid lines and paths many metres away.
    const far = Math.max(scene.radius * 50, dist + gridLod(dist).half, dist + Math.hypot(...target) + environmentReach(scene.radius));
    proj = mat4Perspective((60 * Math.PI) / 180, aspect, 0.05, far);
    const eye: [number, number, number] = [
      target[0] + dist * cp * Math.cos(camera.yaw),
      target[1] + dist * cp * Math.sin(camera.yaw),
      target[2] + dist * sp,
    ];
    view = mat4LookAt(eye, target, [0, 0, 1]);
  }
  return mat4Multiply(proj, view);
}

/** 最近一次点云绘制统计（LOD 效果，供面板显示）。 */
export interface PointDrawStats {
  total: number;
  drawn: number;
  chunks: number;
  visibleChunks: number;
  /** Original vertex IDs for the last draw. Undefined means no decimation. */
  indices?: Uint32Array;
}

/** Compact before upload. Sample across visible points, never skip entire scan
 * strips based on the ordinal of an unrelated (possibly culled) chunk. */
export function createPointSelector() {
  let scratch = new Float32Array(0);
  let sizeScratch = new Float32Array(0);
  let ids = new Uint32Array(0);
  return (points: NonNullable<SceneBuffers["points"]>, mvp: Mat4) => {
    const {vertexCount: total, vertexData, chunks} = points;
    const planes = frustumPlanes(mvp);
    const visible = chunks?.length
      ? chunks.filter(c => aabbInFrustum(planes, c.min, c.max))
      : [{start: 0, count: total}];
    const count = visible.reduce((n,c) => n + c.count, 0);
    const drawn = Math.min(count, Math.max(0, Math.floor(points.budget ?? total)));
    const stats:PointDrawStats = {total, drawn, chunks: chunks?.length ?? 0, visibleChunks: chunks?.length ? visible.length : 0};
    const sizes = points.sizes?.length === total ? points.sizes : undefined;
    if (drawn === total) return {stats, data: vertexData, sizes};
    if(ids.length<drawn) ids=new Uint32Array(drawn);
    stats.indices=ids.subarray(0,drawn);
    if (scratch.length < drawn * 7) scratch = new Float32Array(drawn * 7);
    if (sizes && sizeScratch.length < drawn) sizeScratch = new Float32Array(drawn);
    let base = 0, out = 0;
    for (const chunk of visible) {
      if (drawn === count) {
        for(let i=0;i<chunk.count;i++) ids[base+i]=chunk.start+i;
        scratch.set(vertexData.subarray(chunk.start * 7, (chunk.start + chunk.count) * 7), base * 7);
        if (sizes) sizeScratch.set(sizes.subarray(chunk.start, chunk.start + chunk.count), base);
      } else {
        while (out < drawn) {
          const idx = Math.floor((out + 0.5) * count / drawn) - base;
          if (idx >= chunk.count) break;
          ids[out]=chunk.start+idx;
          const from = (chunk.start + idx) * 7;
          for (let k = 0; k < 7; k++) scratch[out * 7 + k] = vertexData[from + k];
          if (sizes) sizeScratch[out] = sizes[chunk.start + idx];
          out++;
        }
      }
      base += chunk.count;
    }
    return {stats, data: scratch.subarray(0, drawn * 7), sizes: sizes && sizeScratch.subarray(0, drawn)};
  };
}

export interface SceneRenderer {
  /** 最近点云绘制统计（LOD 命中）。 */
  readonly pointStats?: PointDrawStats;
  /** Active backend displayed in the scene and render monitor. */
  readonly backend?: string;
  render(scene: SceneBuffers, camera: CameraState, playing?: boolean): void;
  /** 切换/更新文字图集（仅当 parse.ts 给的 labels 变化时调用）。返回 droppedCount 供面板展示。 */
  setTextAtlas(labels: string[], width?: number, height?: number): { dropped: number; uploaded: boolean };
  destroy(): void;
}

// ---- 着色器 ----

const GPUTextureUsage_USAGE = 0x4 | 0x2 | 0x10; // TEXTURE_BINDING|COPY_DST|RENDER_ATTACHMENT

// 通用：xyz + rgba（line-list / triangle-list 共用）
// i18n-ignore：着色器源码里的注释，不翻译
const SCENE_WGSL = /* wgsl */ `
struct Uniforms {
  mvp : mat4x4<f32>,
  viewport : vec2<f32>,
  pointSize : f32,
  light : f32,
};
@group(0) @binding(0) var<uniform> u : Uniforms;

struct VsOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) color : vec4<f32>,
}

@vertex
fn vs(@location(0) position : vec3<f32>, @location(1) color : vec4<f32>) -> VsOut {
  var o : VsOut;
  o.pos = u.mvp * vec4<f32>(position, 1.0);
  o.color = color;
  return o;
}

@fragment
fn fs(i : VsOut) -> @location(0) vec4<f32> {
  if (i.color.a <= 0.0) { discard; }
  return vec4<f32>(i.color.rgb * i.color.a, i.color.a);
}

// Native WebGPU lines have a fixed device-pixel width. Expand configured
// strokes in CSS pixels with the same near clip and edge coverage as WebGL2.
struct WideLine {
  @builtin(position) pos : vec4<f32>,
  @location(0) color : vec4<f32>,
  @location(1) dist : f32,
  @location(2) @interpolate(flat) halfWidth : f32,
}
const LINE_CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-1,0), vec2<f32>(1,0), vec2<f32>(1,1),
  vec2<f32>(-1,0), vec2<f32>(1,1), vec2<f32>(-1,1),
);
@vertex
fn vs_line(@location(0) a: vec3<f32>, @location(1) ca: vec4<f32>,
  @location(2) b: vec3<f32>, @location(3) cb: vec4<f32>,
  @location(4) width: f32, @builtin(vertex_index) vi: u32) -> WideLine {
  var p = u.mvp * vec4<f32>(a, 1.0);
  var q = u.mvp * vec4<f32>(b, 1.0);
  var o: WideLine;
  if (p.w < 0.05 && q.w < 0.05) {
    o.pos = vec4<f32>(0, 0, 2, 1);
    return o;
  }
  if (p.w < 0.05) { p = mix(p, q, (0.05 - p.w) / (q.w - p.w)); }
  if (q.w < 0.05) { q = mix(q, p, (0.05 - q.w) / (p.w - q.w)); }
  let edge = (q.xy / q.w - p.xy / p.w) * u.viewport;
  let normal = vec2<f32>(-edge.y, edge.x) / max(length(edge), 0.0001);
  let corner = LINE_CORNERS[vi];
  let clip = mix(p, q, corner.y);
  o.halfWidth = select(0.5, width * 0.5, width > 0);
  o.dist = (o.halfWidth + 1.0) * corner.x;
  let offset = normal * o.dist * 2.0 / u.viewport;
  o.pos = vec4<f32>(clip.xy + offset * clip.w, clip.z - clip.w * 0.000002, clip.w);
  o.color = mix(ca, cb, corner.y);
  return o;
}
@fragment
fn fs_line(i: WideLine) -> @location(0) vec4<f32> {
  let alpha = i.color.a * clamp(i.halfWidth + 0.5 - abs(i.dist), 0.0, min(1.0, 2.0 * i.halfWidth));
  if (alpha <= 0.0) { discard; }
  return vec4<f32>(i.color.rgb * alpha, alpha);
}

// 实例化图元：单位网格顶点（loc0）× 每实例 mat3 行(loc1..3) + 平移(4) + size(5) +
// 颜色(6) + 圆台缩放(7)。xy 半径按局部 z 在 bottom/top 缩放间插值（圆台/圆锥通用）。
struct VsInstOut {
  @builtin(position) pos   : vec4<f32>,
  @location(0)       color : vec4<f32>,
}

@vertex
fn vs_inst(
  @location(0) lpos : vec3<f32>,
  @location(8) lnrm : vec3<f32>,
  @location(1) r0 : vec3<f32>,
  @location(2) r1 : vec3<f32>,
  @location(3) r2 : vec3<f32>,
  @location(4) tpos : vec3<f32>,
  @location(5) size : vec3<f32>,
  @location(6) color : vec4<f32>,
  @location(7) scales : vec2<f32>,
) -> VsInstOut {
  var p = lpos;
  if (scales.x != scales.y) {
    let s = mix(scales.x, scales.y, p.z);
    p = vec3<f32>(p.x * s, p.y * s, p.z);
  }
  let lp = vec3<f32>(p.x * size.x, p.y * size.y, p.z * size.z);
  let w = vec3<f32>(
    r0.x * lp.x + r0.y * lp.y + r0.z * lp.z + tpos.x,
    r1.x * lp.x + r1.y * lp.y + r1.z * lp.z + tpos.y,
    r2.x * lp.x + r2.y * lp.y + r2.z * lp.z + tpos.z,
  );
  // 定向光（世界空间固定方向），法线用实例旋转（mat3 行）变换
  let wn = normalize(vec3<f32>(
    dot(r0, lnrm),
    dot(r1, lnrm),
    dot(r2, lnrm),
  ));
  let L = normalize(vec3<f32>(0.4, 0.6, 0.8));
  let ndl = max(dot(wn, L), 0.0);
  let ambient = 0.45;
  let lit = ambient + u.light * ndl;
  var o : VsInstOut;
  o.pos = u.mvp * vec4<f32>(w, 1.0);
  o.color = vec4<f32>(color.rgb * lit, color.a);
  return o;
}
`;

// text billboard：VS 输入世界中心 + uv + rgba + size(px)。
// 屏幕对齐展开在裁剪空间完成（投影后偏移 clip.xy × w），对透视/正交都正确。
// i18n-ignore：着色器源码里的注释，不翻译
const TEXT_WGSL = /* wgsl */ `
struct Uniforms {
  mvp     : mat4x4<f32>,
  viewport: vec2<f32>,
};
@group(0) @binding(0) var<uniform> u : Uniforms;
@group(0) @binding(1) var samp : sampler;
@group(0) @binding(2) var atlas : texture_2d<f32>;

struct VsIn {
  @location(0) worldPos : vec3<f32>,
  @location(1) uv       : vec2<f32>,
  @location(2) color    : vec4<f32>,
  @location(3) sizePx   : vec2<f32>,
}
struct VsOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv       : vec2<f32>,
  @location(1) color    : vec4<f32>,
}

@vertex
fn vs_text(i : VsIn) -> VsOut {
  var o : VsOut;
  let centerClip = u.mvp * vec4<f32>(i.worldPos, 1.0);
  // 像素偏移 → clip：2px/viewport，乘 w 保持透视正确（除法在光栅化阶段）
  let px = 2.0 * i.sizePx.x / u.viewport.x;
  let py = 2.0 * i.sizePx.y / u.viewport.y;
  o.pos = vec4<f32>(centerClip.xy + vec2<f32>(px, py) * centerClip.w, centerClip.zw);
  o.uv = i.uv;
  o.color = i.color;
  return o;
}

@fragment
fn fs_text(i : VsOut) -> @location(0) vec4<f32> {
  let a = select(textureSample(atlas, samp, i.uv).r, 1.0, i.uv.x < 0.0);
  return vec4<f32>(i.color.rgb * i.color.a * a, i.color.a * a);
}
`;

// point：instance=点，vertex_index=quad 角（两三角），VS 内屏幕空间展开；圆形点在 FS discard
// i18n-ignore：着色器源码里的注释，不翻译
const POINT_WGSL = /* wgsl */ `
struct Uniforms {
  mvp      : mat4x4<f32>,
  viewport : vec2<f32>,
  pointSize: f32,
};
@group(0) @binding(0) var<uniform> u : Uniforms;

struct VsOut {
  @builtin(position) pos    : vec4<f32>,
  @location(0)       color  : vec4<f32>,
  @location(1)       corner : vec2<f32>,
}

const CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
  vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0),
);

fn expandPoint(position: vec3<f32>, color: vec4<f32>, vi: u32, size: f32) -> VsOut {
  var clip = u.mvp * vec4<f32>(position, 1.0);
  let c = CORNERS[vi];
  let px = size / u.viewport.x;
  let py = size / u.viewport.y;
  clip.x += c.x * px * clip.w;
  clip.y += c.y * py * clip.w;
  var o : VsOut;
  o.pos = clip;
  o.color = color;
  o.corner = c;
  return o;
}

@vertex
fn vs(@location(0) position: vec3<f32>, @location(1) color: vec4<f32>,
      @builtin(vertex_index) vi: u32) -> VsOut {
  return expandPoint(position, color, vi, u.pointSize);
}
@vertex
fn vs_sized(@location(0) position: vec3<f32>, @location(1) color: vec4<f32>,
      @location(2) size: f32, @builtin(vertex_index) vi: u32) -> VsOut {
  return expandPoint(position, color, vi, select(u.pointSize, size, size > 0));
}

@fragment
fn fs(i : VsOut) -> @location(0) vec4<f32> {
  if (i.color.a <= 0.0 || dot(i.corner, i.corner) > 1.0) { discard; }
  return vec4<f32>(i.color.rgb * i.color.a, i.color.a);
}
`;

// ---- 单位网格（非索引 triangle-list，GPU 实例化共享） ----
// 约定：立方体半边 0.5（size=全尺寸）；球半径 0.5（size=直径，对齐 Foxglove）；
// 圆柱 z∈[0,1] 半径 0.5（size=包围盒；xy 由 scales 插值）；圆锥沿 +x 底半径 0.5 → 尖端 x=1。

/** 交错 pos(3)+normal(3)；法线用于定向光着色。 */


// ---- 类型/接口最小化（保持与原版兼容） ----

type DeviceLike = TimerDevice & {
  createShaderModule(d: { code: string }): unknown;
  createRenderPipeline(d: unknown): { getBindGroupLayout(i: number): unknown };
  createBuffer(d: { size: number; usage: number; mappedAtCreation?: boolean }): {
    destroy(): void;
  };
  queue: {
    submit(c: unknown[]): void;
    onSubmittedWorkDone?(): Promise<void>;
    writeBuffer(b: unknown, off: number, data: ArrayBufferView): void;
    writeTexture(
      d: { texture: unknown },
      data: ArrayBufferView,
      d2: { bytesPerRow: number; rowsPerImage?: number },
      s: [number, number, number],
    ): void;
  };
  createBindGroup(d: unknown): unknown;
  createTexture(d: { size: { width: number; height: number }; format: string; usage: number }): {
    createView(): unknown;
    destroy(): void;
  };
  createSampler(d: { magFilter: string; minFilter: string }): unknown;
  createCommandEncoder(): TimerEncoder & {
    copyBufferToTexture?: (...a: unknown[]) => void;
    beginRenderPass(d: unknown): {
      setPipeline(p: unknown): void;
      setBindGroup(i: number, b: unknown): void;
      setVertexBuffer(i: number, b: unknown): void;
      draw(n: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
      drawIndexed?(i: { indexCount: number; instanceCount?: number }): void;
      end(): void;
    };
    finish(): unknown;
  };
  addEventListener?(t: string, f: (e: unknown) => void): void;
};

// ---- Grow-only buffer 工具 ----

/** 深度纹理按尺寸缓存：每帧 createTexture 是分配+泄漏热点。 */
class DepthTexCache {
  private tex: { destroy(): void } | null = null;
  private view: unknown;
  private w = 0;
  private h = 0;
  constructor(
    private device: DeviceLike,
    private usage: number,
  ) {}
  ensure(width: number, height: number): unknown {
    if (!this.tex || this.w !== width || this.h !== height) {
      this.tex?.destroy();
      const tex = this.device.createTexture({
        size: { width, height },
        format: "depth24plus",
        usage: this.usage,
      });
      this.tex = tex;
      this.view = tex.createView();
      this.w = width;
      this.h = height;
    }
    return this.view;
  }
  destroy() {
    this.tex?.destroy();
    this.tex = null;
    this.view = undefined;
  }
}

class GrowBuffer {
  private buf: { destroy(): void } | null = null;
  private cap = 0;
  /** 上次写入的数据引用：场景重建会新建 Float32Array，引用相同 = 数据相同，跳过重传 */
  private lastData: ArrayBufferView | null = null;
  constructor(private device: DeviceLike, private usage: number) {}
  ensure(size: number): { buf: { destroy(): void }; write: (data: ArrayBufferView) => void } {
    if (size > this.cap) {
      if (this.buf) this.buf.destroy();
      this.cap = Math.max(64, size);
      this.buf = this.device.createBuffer({ size: this.cap, usage: this.usage });
      this.lastData = null;
    }
    const b = this.buf!;
    return {
      buf: b,
      write: (data) => {
        if (data === this.lastData) return; // 同一数组引用：内容未变，跳过重传
        this.device.queue.writeBuffer(b, 0, data);
        this.lastData = data;
      },
    };
  }
  destroy() {
    this.buf?.destroy();
    this.buf = null;
    this.cap = 0;
    this.lastData = null;
  }
}

// ---- Atlas 生成（offscreen canvas → 单通道纹理） ----

// ---- 渲染器 ----

// A shared device may outlive many scenes. Its lost promise must not keep a
// retired renderer and the scene buffers captured by that renderer alive.
function watchSceneDevice(device: DeviceLike, notify?: () => void) {
  const state = {lost: false, notify};
  (device as {lost?: Promise<unknown>}).lost?.then(() => {
    state.lost = true;
    state.notify?.();
  });
  return state;
}

export async function createSceneRenderer(
  canvas: HTMLCanvasElement,
  getDevice: () => Promise<unknown>,
  onDeviceLost?: () => void,
): Promise<SceneRenderer | null> {
  try {
    const deviceOrNull = (await getDevice()) as unknown as DeviceLike | null;
    // A missing device is a normal capability result. The caller tries
    // WebGL2 next and reports the backend that actually initialized.
    if (!deviceOrNull) return null;
    const device: DeviceLike = deviceOrNull;
    // 共享 device 可能被浏览器回收（多 WebGPU canvas + 硬解码压力）。丢失后本渲染器
    // 全部调用失效（黑屏不恢复——视频管线会自重建所以看起来只有 3D 坏了），
    // 这里通知面板重建渲染器。

    const ctx = canvas.getContext("webgpu") as unknown as {
      configure(d: { device: DeviceLike; format: string; alphaMode: string }): void;
      unconfigure?(): void;
      getCurrentTexture(): { createView(): unknown };
    } | null;
    if (!ctx) {
      console.warn("[XVP-3D] WebGPU context unavailable");
      return null;
    }
    const format = (navigator as unknown as { gpu: { getPreferredCanvasFormat(): string } }).gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: "opaque" });

    const module = device.createShaderModule({ code: SCENE_WGSL });
    const textModule = device.createShaderModule({ code: TEXT_WGSL });
    const pointModule = device.createShaderModule({ code: POINT_WGSL });

    const mkPipeline = (topology: "line-list" | "triangle-list", label: string, depthWrite = true, depthCompare = "less") =>
      device.createRenderPipeline({
        layout: "auto",
        label,
        vertex: {
          module,
          entryPoint: "vs",
          buffers: [
            {
              arrayStride: 28, // 3 pos + 4 color
              attributes: [
                { shaderLocation: 0, offset: 0, format: "float32x3" },
                { shaderLocation: 1, offset: 12, format: "float32x4" },
              ],
            },
          ],
        },
        fragment: { module, entryPoint: "fs", targets: [{ format, blend: { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" } } }] },
        primitive: { topology },
        depthStencil: { format: "depth24plus", depthWriteEnabled: depthWrite, depthCompare },
      });

    const opaqueTriPipeline = mkPipeline("triangle-list", "opaque-tri");
    // 透明：深度写入关闭（避免透明片元互相遮挡、挡住后续混合）
    const transparentTriPipeline = mkPipeline("triangle-list", "transparent-tri", false);
    const linePipeline = mkPipeline("line-list", "line", true, "less-equal");
    const overlayPipeline = mkPipeline("line-list", "overlay", false, "always");
    const makeWideLinePipeline = (overlay: boolean, grid = false) => device.createRenderPipeline({
      layout: "auto",
      label: grid ? "grid" : overlay ? "wide-overlay" : "wide-lines",
      vertex: {
        module, entryPoint: "vs_line",
        buffers: [
          { stepMode: "instance", arrayStride: 56, attributes: [
            { shaderLocation: 0, offset: 0, format: "float32x3" },
            { shaderLocation: 1, offset: 12, format: "float32x4" },
            { shaderLocation: 2, offset: 28, format: "float32x3" },
            { shaderLocation: 3, offset: 40, format: "float32x4" },
          ] },
          { stepMode: "instance", arrayStride: 4, attributes: [{ shaderLocation: 4, offset: 0, format: "float32" }] },
        ],
      },
      fragment: { module, entryPoint: "fs_line", targets: [{ format, blend: {
        color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
        alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
      } }] },
      primitive: { topology: "triangle-list" },
      depthStencil: { format: "depth24plus", depthWriteEnabled: !overlay && !grid, depthCompare: overlay ? "always" : "less-equal" },
    });
    const gridPipeline = makeWideLinePipeline(false, true);
    let wideLine: ReturnType<typeof makeWideLinePipeline> | undefined;
    let wideOverlay: ReturnType<typeof makeWideLinePipeline> | undefined;

    // 实例化图元管线：loc0=单位网格顶点，loc1..7=实例记录（84 字节步长）
    const VERTEX_CD = 0x20 | 0x8; // VERTEX | COPY_DST
    const INSTANCE_STRIDE_BYTES = 84;
    const mkInstPipeline = (depthWrite: boolean) =>
      device.createRenderPipeline({
        layout: "auto",
        label: depthWrite ? "inst-opaque" : "inst-transparent",
        vertex: {
          module,
          entryPoint: "vs_inst",
          buffers: [
            {
              arrayStride: 24, // 单位网格 xyz + normal
              attributes: [
                { shaderLocation: 0, offset: 0, format: "float32x3" },
                { shaderLocation: 8, offset: 12, format: "float32x3" },
              ],
            },
            {
              stepMode: "instance",
              arrayStride: INSTANCE_STRIDE_BYTES,
              attributes: [
                { shaderLocation: 1, offset: 0, format: "float32x3" }, // mat3 行 0
                { shaderLocation: 2, offset: 12, format: "float32x3" }, // 行 1
                { shaderLocation: 3, offset: 24, format: "float32x3" }, // 行 2
                { shaderLocation: 4, offset: 36, format: "float32x3" }, // 平移
                { shaderLocation: 5, offset: 48, format: "float32x3" }, // size
                { shaderLocation: 6, offset: 60, format: "float32x4" }, // 颜色
                { shaderLocation: 7, offset: 76, format: "float32x2" }, // 圆台缩放
              ],
            },
          ],
        },
        fragment: { module, entryPoint: "fs", targets: [{ format, blend: { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" } } }] },
        primitive: { topology: "triangle-list" },
        depthStencil: { format: "depth24plus", depthWriteEnabled: depthWrite, depthCompare: "less" },
      });
    const instOpaquePipeline = mkInstPipeline(true);
    const instTransparentPipeline = mkInstPipeline(false);

    // 单位网格静态缓冲（一次上传，全部实例共享）
    const unitMeshes: { cube: { buf: { destroy(): void }; count: number }; sphere: { buf: { destroy(): void }; count: number }; cylinder: { buf: { destroy(): void }; count: number }; cone: { buf: { destroy(): void }; count: number } } = (() => {
      const mk = (data: Float32Array) => {
        const buf = device.createBuffer({ size: data.byteLength, usage: VERTEX_CD });
        device.queue.writeBuffer(buf, 0, data);
        return { buf, count: data.length / 6 };
      };
      return {
        cube: mk(buildUnitCube()),
        sphere: mk(buildUnitSphere()),
        cylinder: mk(buildUnitCylinder()),
        cone: mk(buildUnitCone()),
      };
    })();

    const makePointPipeline = (sized: boolean) => device.createRenderPipeline({
      layout: "auto",
      label: "points",
      vertex: {
        module: pointModule,
        entryPoint: sized ? "vs_sized" : "vs",
        buffers: [
          {
            // instance 步进：draw(6, N) 时每实例取一个点（否则全部实例读前 6 顶点）
            stepMode: "instance",
            arrayStride: 28, // xyz + rgba
            attributes: [
              { shaderLocation: 0, offset: 0, format: "float32x3" },
              { shaderLocation: 1, offset: 12, format: "float32x4" },
            ],
          },
          ...(sized ? [{stepMode: "instance", arrayStride: 4, attributes: [
            {shaderLocation: 2, offset: 0, format: "float32"},
          ]}] : []),
        ],
      },
      fragment: {
        module: pointModule,
        entryPoint: "fs",
        targets: [{ format, blend: { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" } } }],
      },
      primitive: { topology: "triangle-list" },
      depthStencil: { format: "depth24plus", depthWriteEnabled: true, depthCompare: "less" },
    });
    const pointPipeline = makePointPipeline(false);
    let sizedPoints: ReturnType<typeof makePointPipeline> | undefined;

    // text 管线（layout 需要 2 个 bind group：uniform + sampler + texture）—— 用 "auto"
    const textPipeline = (() => {
      // 简化：直接用 descriptor 而非 layout:auto 会失败；使用 auto 让设备自动布局
      return device.createRenderPipeline({
        layout: "auto",
        label: "text",
        vertex: {
          module: textModule,
          entryPoint: "vs_text",
          buffers: [
            {
              arrayStride: 44, // 3 + 2 + 4 + 2 = 11 floats
              attributes: [
                { shaderLocation: 0, offset: 0, format: "float32x3" },
                { shaderLocation: 1, offset: 12, format: "float32x2" },
                { shaderLocation: 2, offset: 20, format: "float32x4" },
                { shaderLocation: 3, offset: 36, format: "float32x2" },
              ],
            },
          ],
        },
        fragment: {
          module: textModule,
          entryPoint: "fs_text",
          targets: [{ format, blend: { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" } } }],
        },
        primitive: { topology: "triangle-list" },
        depthStencil: { format: "depth24plus", depthWriteEnabled: false, depthCompare: "less" },
      });
    })();

    // All pipelines share this 80-byte prefix: MVP, CSS viewport, point diameter, light.
    const uniform = device.createBuffer({ size: 80, usage: 0x40 | 0x8 });
    const uniformData = new Float32Array(20);
    const backdrop = createBackdropMesh();
    const backdropGB = new GrowBuffer(device, VERTEX_CD);
    const screenUniform = device.createBuffer({size:80, usage:0x40 | 0x8});
    device.queue.writeBuffer(screenUniform, 0, clipSpace);
    const screenGroup = device.createBindGroup({
      layout: transparentTriPipeline.getBindGroupLayout(0),
      entries: [{binding:0, resource:{buffer:screenUniform}}],
    });
    const buildGrid = createSceneGrid();
    const visibleGrid = createVisibleGrid();
    const getWidths = createLineWidths();
    const splitTriangles = createTriangleBatches();
    const gridWidthsGB = new GrowBuffer(device, VERTEX_CD);
    const gridGB = new GrowBuffer(device, VERTEX_CD);
    const lineGB = new GrowBuffer(device, VERTEX_CD);
    const widthGB = new GrowBuffer(device, VERTEX_CD);
    const triGB = new GrowBuffer(device, VERTEX_CD);
    const textGB = new GrowBuffer(device, VERTEX_CD);
    const pointGB = new GrowBuffer(device, VERTEX_CD);
    const sizeGB = new GrowBuffer(device, VERTEX_CD);
    // queue.writeBuffer precedes submission of all draws. Opaque and translucent
    // instances must not overwrite each other's vertex data in the same frame.
    const kinds = ["cube", "sphere", "cylinder", "cone"] as const;
    const instanceBuffers = kinds.map(kind => ({
      kind, opaque: new GrowBuffer(device, VERTEX_CD), transparent: new GrowBuffer(device, VERTEX_CD),
    }));
    const depthTex = new DepthTexCache(device, GPUTextureUsage_USAGE);

    // text atlas
    const atlasW = 512, atlasH = 512;
    let atlasTex: { createView(): unknown; destroy(): void } | null = null;
    let atlasSampler: unknown = null;
    let atlasMapping: { u0: number; v0: number; u1: number; v1: number }[] = [];
    let lastLabelHash = "";
    function ensureAtlas() {
      if (!atlasTex) {
        atlasTex = device.createTexture({ size: { width: atlasW, height: atlasH }, format: "r8unorm", usage: GPUTextureUsage_USAGE });
        atlasSampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
      }
    }

    function setTextAtlas(labels: string[]) {
      const h = labels.join("");
      if (h === lastLabelHash) return { dropped: 0, uploaded: false };
      lastLabelHash = h;
      ensureAtlas();
      const built = buildAtlas(labels, atlasW, atlasH);
      atlasMapping = built.mapping;
      device.queue.writeTexture(
        { texture: atlasTex },
        built.data,
        { bytesPerRow: atlasW, rowsPerImage: atlasH },
        [atlasW, built.rows, 1],
      );
      return { dropped: built.dropped, uploaded: true };
    }

    const selectPoints = createPointSelector();
    let lastPointStats: PointDrawStats | undefined;
    const stats = sceneDrawStats(canvas);
    const timer = gpuTimer(device, stats.gpu);
    const software = isSoftwareDevice(device);
    if (software != null) canvas.dataset.softwareGpu = String(software);
    const lifecycle = watchSceneDevice(device, onDeviceLost);
    return {
      backend: "webgpu",
      get pointStats() {
        return lastPointStats;
      },
      setTextAtlas(labels) {
        return setTextAtlas(labels);
      },
      render(scene, camera) {
        if (lifecycle.lost) return; // 设备已丢失：静默跳过，等待面板重建渲染器
        const start = performance.now();
        const dpr = window.devicePixelRatio || 1;
        const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
        const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }

        const mvp = buildCamera(scene, camera, w / h);
        uniformData.set(mvp);
        uniformData[16] = Math.max(1, canvas.clientWidth);
        uniformData[17] = Math.max(1, canvas.clientHeight);
        uniformData[18] = camera.pointSize ?? 2;
        uniformData[19] = directionalLight(scene.appearance);
        device.queue.writeBuffer(uniform, 0, uniformData);

        const enc = device.createCommandEncoder();
        const timestampWrites = timer?.begin();
        const pass = enc.beginRenderPass({
          timestampWrites,
          colorAttachments: [
            {
              view: ctx.getCurrentTexture().createView(),
              clearValue: hexToRgb01(scene.appearance?.background ?? themeColor("--xv-canvas-bg")),
              loadOp: "clear",
              storeOp: "store",
            },
          ],
          depthStencilAttachment: {
            view: depthTex.ensure(canvas.width, canvas.height),
            depthClearValue: 1,
            depthLoadOp: "clear",
            depthStoreOp: "store",
          },
        });

        const bindGroup = (pipeline: { getBindGroupLayout(i: number): unknown }) =>
          device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: { buffer: uniform } }],
          });

        const background = backdrop(scene.appearance, camera);
        if (background) {
          const screen = backdropGB.ensure(background.byteLength);
          screen.write(background);
          pass.setPipeline(transparentTriPipeline);
          pass.setBindGroup(0, screenGroup);
          pass.setVertexBuffer(0, screen.buf);
          pass.draw(background.length / 7);
        }
        const envEnd = scene.shadowTriangleVertices ?? 0;
        const {data, opaqueEnd} = splitTriangles(scene.triangles);
        const tri = data.length ? triGB.ensure(data.byteLength) : undefined;
        tri?.write(data);
        const drawTriangles = (first: number, end: number, pipeline: typeof opaqueTriPipeline) => {
          if (!tri || first >= end) return;
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, bindGroup(pipeline));
          pass.setVertexBuffer(0, tri.buf);
          pass.draw(end - first, 1, first);
        };
        drawTriangles(0, envEnd, transparentTriPipeline); // background never writes depth
        drawTriangles(envEnd, opaqueEnd, opaqueTriPipeline);

        const drawInstances = (phase: "opaque" | "transparent") => {
          const pipeline = phase === "opaque" ? instOpaquePipeline : instTransparentPipeline;
          for (const buffers of instanceBuffers) {
            const mesh = unitMeshes[buffers.kind];
            const set = scene.meshes[buffers.kind][phase];
            if (!set.count) continue;
            const b = buffers[phase].ensure(set.vertexData.byteLength);
            b.write(set.vertexData);
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindGroup(pipeline));
            pass.setVertexBuffer(0, mesh.buf);
            pass.setVertexBuffer(1, b.buf);
            pass.draw(mesh.count, set.count);
          }
        };
        drawInstances("opaque");

        if (scene.showGrid !== false) {
          const {vertexData, widths, axisStart} =
            visibleGrid(buildGrid(camera, scene.appearance), mvp, uniformData[16], uniformData[17]);
          const grid = gridGB.ensure(vertexData.byteLength);
          grid.write(vertexData);
          pass.setVertexBuffer(0, grid.buf);
          if (axisStart) {
            pass.setPipeline(gridPipeline);
            pass.setBindGroup(0, bindGroup(gridPipeline));
            const gridWidths = gridWidthsGB.ensure(widths.byteLength);
            gridWidths.write(widths);
            pass.setVertexBuffer(1, gridWidths.buf);
            pass.draw(6, axisStart / 2);
          }
          pass.setPipeline(linePipeline);
          pass.setBindGroup(0, bindGroup(linePipeline));
          pass.draw(vertexData.length / 7 - axisStart, 1, axisStart);
        }

        drawTriangles(opaqueEnd, scene.triangles.vertexCount, transparentTriPipeline);
        drawInstances("transparent");

        const widths = getWidths(scene.lines);
        const baseEnd = Math.max(0, scene.lines.vertexCount - (scene.overlayLineVertices ?? 0));
        const drawLines = (overlay: boolean) => {
          const first = overlay ? baseEnd : 0;
          const count = overlay ? scene.lines.vertexCount - baseEnd : baseEnd;
          if (!count) return;
          const b = lineGB.ensure(scene.lines.vertexData.byteLength);
          b.write(scene.lines.vertexData);
          pass.setVertexBuffer(0, b.buf);
          if (widths) {
            const width = widthGB.ensure(widths.byteLength);
            width.write(widths);
            const pipeline = overlay ? (wideOverlay ??= makeWideLinePipeline(true)) : (wideLine ??= makeWideLinePipeline(false));
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindGroup(pipeline));
            pass.setVertexBuffer(1, width.buf);
            pass.draw(6, count / 2, 0, first / 2);
          } else {
            const pipeline = overlay ? overlayPipeline : linePipeline;
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindGroup(pipeline));
            pass.draw(count, 1, first);
          }
        };
        drawLines(false);

        if (scene.points && scene.points.vertexCount > 0) {
          const {data, stats, sizes} = selectPoints(scene.points, mvp);
          lastPointStats = stats;
          if (stats.drawn) {
            const b = pointGB.ensure(data.byteLength);
            b.write(data);
            const pipeline = sizes ? (sizedPoints ??= makePointPipeline(true)) : pointPipeline;
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindGroup(pipeline));
            pass.setVertexBuffer(0, b.buf);
            if (sizes) {
              const size = sizeGB.ensure(sizes.byteLength);
              size.write(sizes);
              pass.setVertexBuffer(1, size.buf);
            }
            pass.draw(6, stats.drawn);
          }
        } else lastPointStats = undefined;
        drawLines(true);

        // 文字（透明后画）
        const patched=scene.texts.vertexCount && atlasMapping.length===scene.texts.labels.length
          ? textTriangles(scene.texts.vertexData,atlasMapping,scene.appearance?.labelBacking) : undefined;
        if (patched?.length && atlasTex) {
          const b = textGB.ensure(patched.byteLength);
          b.write(patched);
          pass.setPipeline(textPipeline);
          pass.setBindGroup(0, device.createBindGroup({
            layout: textPipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: uniform } },
              { binding: 1, resource: atlasSampler },
              { binding: 2, resource: atlasTex.createView() },
            ],
          }));
          pass.setVertexBuffer(0, b.buf);
          pass.draw(patched.length/11);
        }

        pass.end();
        if (timestampWrites) timer?.encode(enc);
        device.queue.submit([enc.finish()]);
        stats.submitted(start, scene.contentKey, device.queue);
        if (timestampWrites) void timer?.readback();
      },
      destroy() {
        stats.dispose();
        lifecycle.notify = undefined;
        lifecycle.lost = true;
        ctx.unconfigure?.();
        timer?.dispose();
        depthTex.destroy();
        backdropGB.destroy();
        screenUniform.destroy();
        lineGB.destroy();
        triGB.destroy();
        textGB.destroy();
        pointGB.destroy();
        uniform.destroy();
        widthGB.destroy();
        sizeGB.destroy();
        for (const buffers of instanceBuffers) {
          buffers.opaque.destroy();
          buffers.transparent.destroy();
        }
        unitMeshes.cube.buf.destroy();
        unitMeshes.sphere.buf.destroy();
        unitMeshes.cylinder.buf.destroy();
        unitMeshes.cone.buf.destroy();
        gridGB.destroy();
        gridWidthsGB.destroy();
        atlasTex?.destroy();
      },
    };
  } catch (e) {
    console.warn("[XVP-3D] WebGPU initialization failed", String(e).slice(0, 300));
    return null;
  }
}
