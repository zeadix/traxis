import {sceneDrawStats} from "./drawStats";
import {glTimer} from "../gpu/media-timer";
/**
 * H4：WebGL2 回退渲染器——无 WebGPU 环境的 3D 路径（有深度遮挡）。
 *
 * 与 WebGPU 渲染器（renderer.ts）同语义：
 * - 同一份 SceneBuffers + buildCamera MVP（GL 投影矩阵原生 [-1,1] 深度，无需重映射）；
 * - 实例化图元：单位网格（unitMeshes，顶点布局一致）× 每实例 mat3/平移/尺寸/颜色/圆台缩放，
 *   顶点着色器逐语义复刻 WGSL vs_inst（定向光 + 环境项）；不透明先画（写深度），
 *   透明后画（混合、不写深度）；线/三角单通道混合（顶点 alpha，预乘）；点云 gl.POINTS；
 * - 网格地面/坐标轴按 renderer2d 的 C4 语义程序化生成（Z-up：z=0 地面；主要 5m ±30m，次要 1m ±5m）；
 * - 主题色每帧解析（themeColor 有缓存、切主题即失效）——背景/网格跟随明暗主题；
 * - 线宽与 2D 一致（网格 1px、坐标轴 1.5px、场景线 1px，单位 CSS px）；
 * - 选中框/车模轮廓/测量标记是覆盖层（overlayLineVertices）：最后画、不做深度测试，始终可见。
 */
import { buildCamera, createPointSelector, type CameraState, type PointDrawStats, type SceneBuffers, type SceneRenderer } from "./renderer";
import { replayTiming } from "../perf";
import { createGlStreams } from "./glStreams";
import { linkScenePrograms } from "./glPrograms";
import { deferredSurface } from "./deferredSurface";
import { createTriangleBatches, createVisibleGrid } from "./renderBatches";
import { createSceneGrid, directionalLight } from "./environment";
import { clipSpace, createBackdropMesh } from "./backdrop.ts";
import { buildUnitCone, buildUnitCube, buildUnitCylinder, buildUnitSphere } from "./unitMeshes";
import { buildAtlas, textTriangles } from "./textAtlas";
import { hexToRgb01, themeColor } from "../theme";

/** 解析任意 CSS 颜色（hex / rgb() / hsl() / 命名色）→ [r,g,b,a]（0..1，保留 alpha）。 */
let colorProbe: CanvasRenderingContext2D | null = null;
const colorMemo = new Map<string, [number, number, number, number]>();
function parseColor(v: string, fallback: [number, number, number, number]): [number, number, number, number] {
  const hit = colorMemo.get(v);
  if (hit) return hit;
  try {
    colorProbe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (colorProbe) {
      colorProbe.clearRect(0, 0, 1, 1);
      colorProbe.fillStyle = v;
      colorProbe.fillRect(0, 0, 1, 1);
      const d = colorProbe.getImageData(0, 0, 1, 1).data;
      const out: [number, number, number, number] = [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255];
      colorMemo.set(v, out);
      return out;
    }
  } catch {
    /* 非法颜色走 fallback */
  }
  return fallback;
}

// 线段实例化（屏幕空间展开成 u_widthPx 宽的四边形 + 1px 抗锯齿过渡带；含近平面裁剪）：
// loc0 角标(vec2：左右 x + 沿线 t)，loc1/2 端点1 xyz+rgba，loc3/4 端点2 xyz+rgba
// i18n-ignore：着色器源码里的注释，不翻译
const VS_LINE = `#version 300 es
layout(location=0) in vec2 a_corner;
layout(location=1) in vec3 a_p1;
layout(location=2) in vec4 a_c1;
layout(location=3) in vec3 a_p2;
layout(location=4) in vec4 a_c2;
layout(location=5) in float a_width;
flat out float v_halfWidth;
uniform mat4 u_mvp;
uniform vec2 u_viewport;
uniform float u_widthPx;
out vec4 v_color;
out float v_dist; // 距线中心线的有符号像素距离（四边形两侧各外扩 1px，FS 按距离算覆盖度）
void main() {
  vec4 c1 = u_mvp * vec4(a_p1, 1.0);
  vec4 c2 = u_mvp * vec4(a_p2, 1.0);
  float n = 0.05;
  if (c1.w < n && c2.w < n) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); v_color = vec4(0.0); return; }
  if (c1.w < n) { c1 = mix(c1, c2, (n - c1.w) / (c2.w - c1.w)); }
  if (c2.w < n) { c2 = mix(c2, c1, (n - c2.w) / (c1.w - c2.w)); }
  vec2 s1 = c1.xy / max(0.0001, c1.w) * u_viewport * 0.5;
  vec2 s2 = c2.xy / max(0.0001, c2.w) * u_viewport * 0.5;
  vec2 dir = s2 - s1;
  float l = length(dir);
  vec2 nrm = l > 0.0001 ? vec2(-dir.y, dir.x) / l : vec2(0.0);
  float t = a_corner.y;
  float side = a_corner.x; // -1 左缘 / +1 右缘
  float halfW = u_widthPx * (a_width > 0.0 ? a_width : 1.0) * 0.5;
  v_halfWidth = halfW;
  float ext = halfW + 1.0;  // 外扩 1px 给抗锯齿过渡带
  vec2 px = mix(s1, s2, t) + nrm * side * ext;
  v_dist = side * ext;
  vec2 ndc = px / (u_viewport * 0.5);
  float w = mix(c1.w, c2.w, t);
  gl_Position = vec4(ndc * w, mix(c1.z, c2.z, t) / max(0.0001, w) * w, w);
  // 微量深度偏置：贴着实体表面的线框（选中框/车模外框）不被深度精度吃掉
  gl_Position.z -= gl_Position.w * 0.000002;
  v_color = mix(a_c1, a_c2, t);
}
`;

// 覆盖度抗锯齿：|d| ≤ halfW-0.5 全覆盖，到 halfW+0.5 线性衰减到 0（积分≈线宽，视觉重量与硬边线一致）
// i18n-ignore：着色器源码里的注释，不翻译
const FS_LINE = `#version 300 es
precision mediump float;
in vec4 v_color;
in float v_dist;
flat in highp float v_halfWidth;
out vec4 frag;
void main() {
  float cov = clamp(v_halfWidth + 0.5 - abs(v_dist), 0.0, min(1.0, 2.0 * v_halfWidth));
  if (cov * v_color.a <= 0.0) discard;
  frag = vec4(v_color.rgb * v_color.a * cov, v_color.a * cov);
}
`;

// 实例化：单位网格 loc0 pos + loc8 nrm（步长 24B = pos.xyz + nrm.xyz）；实例 loc1..3 mat3 行、
// loc4 平移、loc5 尺寸、loc6 颜色、loc7 圆台缩放（步长 84B = 21 float）
const VS_INST = `#version 300 es
layout(location=0) in vec3 a_lpos;
layout(location=1) in vec3 i_r0;
layout(location=2) in vec3 i_r1;
layout(location=3) in vec3 i_r2;
layout(location=4) in vec3 i_t;
layout(location=5) in vec3 i_size;
layout(location=6) in vec4 i_color;
layout(location=7) in vec2 i_scales;
layout(location=8) in vec3 a_lnrm;
uniform float u_light;
uniform mat4 u_mvp;
out vec4 v_color;
void main() {
  vec3 p = a_lpos;
  if (i_scales.x != i_scales.y) {
    float s = mix(i_scales.x, i_scales.y, p.z);
    p = vec3(p.x * s, p.y * s, p.z);
  }
  vec3 lp = vec3(p.x * i_size.x, p.y * i_size.y, p.z * i_size.z);
  vec3 w = vec3(
    dot(i_r0, lp) + i_t.x,
    dot(i_r1, lp) + i_t.y,
    dot(i_r2, lp) + i_t.z
  );
  vec3 wn = normalize(vec3(dot(i_r0, a_lnrm), dot(i_r1, a_lnrm), dot(i_r2, a_lnrm)));
  vec3 L = normalize(vec3(0.4, 0.6, 0.8));
  float lit = 0.45 + u_light * max(dot(wn, L), 0.0);
  gl_Position = u_mvp * vec4(w, 1.0);
  v_color = vec4(i_color.rgb * lit, i_color.a);
}
`;

const FS_INST = `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 frag;
void main() { if (v_color.a <= 0.0) discard; frag = vec4(v_color.rgb * v_color.a, v_color.a); }
`;

// 三角面独立程序（xyz + rgba，非预乘→预乘在 FS）
const VS_TRI = `#version 300 es
layout(location=0) in vec3 a_pos;
layout(location=1) in vec4 a_color;
uniform mat4 u_mvp;
out vec4 v_color;
void main() {
  gl_Position = u_mvp * vec4(a_pos, 1.0);
  v_color = a_color;
}
`;

const FS_TRI = `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 frag;
void main() { if (v_color.a <= 0.0) discard; frag = vec4(v_color.rgb * v_color.a, v_color.a); }
`;

const VS_POINT = `#version 300 es
layout(location=0) in vec3 a_pos;
layout(location=1) in vec4 a_color;
uniform mat4 u_mvp;
layout(location=2) in float a_size;
uniform float u_pointSize;
uniform float u_dpr;
out vec4 v_color;
void main() {
  gl_Position = u_mvp * vec4(a_pos, 1.0);
  gl_PointSize = (a_size > 0.0 ? a_size : u_pointSize) * u_dpr;
  v_color = a_color;
}
`;

// 文字 billboard：loc0 worldPos(3) + uv(2)（atlas 子区）+ color(4) + pixelOffset(2)
const VS_TEXT = `#version 300 es
layout(location=0) in vec3 a_world;
layout(location=1) in vec2 a_uv;
layout(location=2) in vec4 a_color;
layout(location=3) in vec2 a_size;
uniform mat4 u_mvp;
uniform vec2 u_viewport;
out vec2 v_uv;
out vec4 v_color;
void main() {
  vec4 cc = u_mvp * vec4(a_world, 1.0);
  float px = 2.0 * a_size.x / u_viewport.x;
  float py = 2.0 * a_size.y / u_viewport.y;
  gl_Position = vec4(cc.xy + vec2(px, py) * cc.w, cc.zw);
  v_uv = a_uv;
  v_color = a_color;
}
`;

const FS_TEXT = `#version 300 es
precision mediump float;
in vec2 v_uv;
in vec4 v_color;
uniform sampler2D u_atlas;
out vec4 frag;
void main() {
  float a = v_uv.x < 0.0 ? 1.0 : texture(u_atlas, v_uv).r;
  frag = vec4(v_color.rgb * v_color.a * a, v_color.a * a);
}
`;

const FS_POINT = `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 frag;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  if (v_color.a <= 0.0 || dot(c,c) > 1.0) discard;
  frag = vec4(v_color.rgb * v_color.a, v_color.a);
}
`;

type GL = WebGL2RenderingContext;

let software:boolean|undefined;
function softwareWebGL(context?: GL){
  if(software!==undefined)return software;
  const probe=context ?? document.createElement("canvas").getContext("webgl2");
  const debug=probe?.getExtension("WEBGL_debug_renderer_info");
  const vendor=debug && probe?.getParameter(debug.UNMASKED_RENDERER_WEBGL);
  software=!!vendor && /swiftshader|llvmpipe|softpipe|software rasterizer/i.test(vendor);
  if (!context) probe?.getExtension("WEBGL_lose_context")?.loseContext();
  return software;
}

// Build and deduplicate the CPU mesh only on first use, even if many
// panels are created. The four immutable meshes contain no recording data.
const builders = {cube: buildUnitCube, sphere: buildUnitSphere, cylinder: buildUnitCylinder, cone: buildUnitCone};
type Shape = keyof typeof builders;
const indexed = new Map<Shape, {vertices: Float32Array; indices: Uint16Array}>();
function indexedUnit(name: Shape) {
  const cached = indexed.get(name);
  if (cached) return cached;
  const data = builders[name]();
  // Reuse vertices only when both position and normal match. In particular,
  // shared box corners with different face normals must remain distinct.
  const vertices: number[] = [];
  const indices = new Uint16Array(data.length / 6);
  const seen = new Map<string, number>();
  for (let i = 0; i < indices.length; i++) {
    const vertex = data.subarray(6 * i, 6 * i + 6);
    const key = vertex.join(",");
    let index = seen.get(key);
    if (index === undefined) {
      index = seen.size;
      seen.set(key, index);
      vertices.push(...vertex);
    }
    indices[i] = index;
  }
  const mesh = {vertices: Float32Array.from(vertices), indices};
  indexed.set(name, mesh);
  return mesh;
}

export function createSceneRendererWebGL2(canvas: HTMLCanvasElement): SceneRenderer | null {
  // preserveDrawingBuffer：供 e2e/截图在帧外读取像素（与 Canvas2D 像素断言对齐）
  const mode=new URLSearchParams(location.search).get("msaa");
  const antialias=mode==="on" || (mode!=="off" && !softwareWebGL());
  const gl = canvas.getContext("webgl2", { antialias, preserveDrawingBuffer: true }) as GL;
  if (!gl) return null;
  canvas.dataset.msaa=gl.getContextAttributes()?.antialias?"on":"off";
  canvas.dataset.softwareGl=String(softwareWebGL(gl));

  try {
    return initRenderer(canvas, gl);
  } catch (error) {
    // A failed shader or buffer setup also retires the partially built context.
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    throw error;
  }
}

function initRenderer(canvas: HTMLCanvasElement, gl: GL): SceneRenderer {
  const streams = createGlStreams(gl);
  const {upload} = streams;
  const programs = linkScenePrograms(gl, [
    [VS_LINE, FS_LINE], [VS_TRI, FS_TRI], [VS_TEXT, FS_TEXT],
    [VS_INST, FS_INST], [VS_POINT, FS_POINT],
  ]);
  const [lineProg, triProg, textProg, instProg, pointProg] = programs;
  const uTextMvp = gl.getUniformLocation(textProg, "u_mvp");
  const uTextViewport = gl.getUniformLocation(textProg, "u_viewport");
  const uTextAtlas = gl.getUniformLocation(textProg, "u_atlas");
  const ATLAS_W = 512, ATLAS_H = 512;
  const atlasTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, atlasTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, ATLAS_W, ATLAS_H, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(ATLAS_W * ATLAS_H));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  let atlasMapping: { u0: number; v0: number; u1: number; v1: number }[] = [];
  const textVbo = streams.create();
  let lastLabelHash = "";
  const uLineMvp = gl.getUniformLocation(lineProg, "u_mvp");
  const uLineViewport = gl.getUniformLocation(lineProg, "u_viewport");
  const uLineWidth = gl.getUniformLocation(lineProg, "u_widthPx");
  const uTriMvp = gl.getUniformLocation(triProg, "u_mvp");
  const uInstMvp = gl.getUniformLocation(instProg, "u_mvp");
  const uLight = gl.getUniformLocation(instProg, "u_light");
  const uPointMvp = gl.getUniformLocation(pointProg, "u_mvp");
  const uPointSize = gl.getUniformLocation(pointProg, "u_pointSize");
  const uPointDpr = gl.getUniformLocation(pointProg, "u_dpr");

  const unit = new Map<Shape, {vbo: WebGLBuffer; elements: WebGLBuffer; count: number}>();
  const instances = new Map<string, WebGLBuffer>();
  const getUnit = (name: Shape) => {
    const cached = unit.get(name);
    if (cached) return cached;
    const {vertices, indices} = indexedUnit(name);
    const vbo = streams.create();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    const elements = streams.create();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, elements);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    const mesh = {vbo, elements, count: indices.length};
    unit.set(name, mesh);
    return mesh;
  };

  // H4：VAO 隔离各管线的属性绑定（WebGL2 属性态是全局的，串用会互相污染）
  const vaoTri = gl.createVertexArray()!;
  const vaoBackdrop = gl.createVertexArray()!;
  const backdropVbo = streams.create();
  const backdrop = createBackdropMesh();
  const vaoPoint = gl.createVertexArray()!;
  const vaoText = gl.createVertexArray()!;
  const vaoInst = gl.createVertexArray()!;

  const sizeVbo = streams.create();
  const lineCornerVbo = streams.create();
  {
    // 每段 6 顶点的角标：(-1,-1),(1,-1),(1,1) / (-1,-1),(1,1),(-1,1)
    const corners = new Float32Array([-1, 0, 1, 0, 1, 1, -1, 0, 1, 1, -1, 1]);
    gl.bindBuffer(gl.ARRAY_BUFFER, lineCornerVbo);
    gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);
  }
  const triVbo = streams.create();
  const pointVbo = streams.create();

  gl.enable(gl.DEPTH_TEST);
  // LEQUAL：贴着表面的线框（选中框/车模外框）不会被共面深度吃掉
  gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const buildGrid = createSceneGrid();
  const visibleGrid = createVisibleGrid();
  const splitTriangles = createTriangleBatches();

  function setTextAtlasImpl(labels: string[]): { dropped: number; uploaded: boolean } {
    const h = JSON.stringify(labels);
    if (h === lastLabelHash) return { dropped: 0, uploaded: false };
    lastLabelHash = h;
    const built = buildAtlas(labels, ATLAS_W, ATLAS_H);
    atlasMapping = built.mapping;
    gl.bindTexture(gl.TEXTURE_2D, atlasTex);
    // R8 单通道上传（逐行 unpack 对齐 1 字节）
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ATLAS_W, built.rows, gl.RED, gl.UNSIGNED_BYTE, built.data);
    return { dropped: built.dropped, uploaded: true };
  }

  // ---- VAO 绑定辅助（仅在创建时设置布局）----
  // 线段 VAO：loc0 角标（静态），loc1..4 段实例（动态）
  const lineBatch = () => {
    const vaoSeg = gl.createVertexArray()!;
    const lineVbo = streams.create(), widthVbo = streams.create();
    gl.bindVertexArray(vaoSeg);
    gl.bindBuffer(gl.ARRAY_BUFFER, lineCornerVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, lineVbo);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 56, 0);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 56, 12);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 56, 28);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 56, 40);
    gl.vertexAttribDivisor(1, 1);
    gl.vertexAttribDivisor(2, 1);
    gl.vertexAttribDivisor(3, 1);
    gl.vertexAttribDivisor(4, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, widthVbo);
    gl.vertexAttribPointer(5, 1, gl.FLOAT, false, 4, 0);
    gl.vertexAttribDivisor(5, 1);
    return {vaoSeg, lineVbo, widthVbo};
  };
  // Separate buffers avoid overwriting a static grid whenever an overlay changes.
  const floorLines = lineBatch(), axes = lineBatch(), baseLines = lineBatch(), overlays = lineBatch();

  // 三角 VAO：loc0 pos / loc1 color（步长 28）
  for (const [vao, vbo] of [[vaoTri, triVbo], [vaoBackdrop, backdropVbo]] as const) {
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
  }

  // 点 VAO：loc0 pos / loc1 color（步长 28）
  gl.bindVertexArray(vaoPoint);
  gl.bindBuffer(gl.ARRAY_BUFFER, pointVbo);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);

  gl.bindBuffer(gl.ARRAY_BUFFER, sizeVbo);
  gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 4, 0);

  // 文字 VAO：loc0 world / loc1 uv / loc2 color / loc3 sizePx（步长 44）
  gl.bindVertexArray(vaoText);
  gl.bindBuffer(gl.ARRAY_BUFFER, textVbo);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 44, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 44, 12);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 44, 20);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 44, 36);

  gl.bindVertexArray(null);
  const selectPoints = createPointSelector();
  let lastPointStats: PointDrawStats = { total: 0, drawn: 0, chunks: 0, visibleChunks: 0 };

  const stats = sceneDrawStats(canvas);
  const timer = glTimer(gl, stats.gpu);
  const surface = softwareWebGL() && canvas.dataset.msaa === "off" ? deferredSurface(gl, replayTiming, stats.presented) : null;
  let disposed = false;
  const render = (scene: SceneBuffers, camera: CameraState, playing = false): void => {
    if (disposed || gl.isContextLost()) return;
    const start = performance.now();
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.floor((canvas.clientWidth || 400) * dpr));
    const H = Math.max(1, Math.floor((canvas.clientHeight || 300) * dpr));
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    if (!playing) surface?.destroy();
    const deferred = playing && surface?.begin(W, H);
    const timed = timer?.start();
    let complete = false;
    try {
      draw(scene, camera, W, H);
      complete = true;
    } finally {
      if (timed) timer?.stop();
      if (complete) stats.submitted(start, scene.contentKey);
      if (deferred) surface!.end(complete);
    }
    if (!deferred) stats.presented();
  };
  const draw = (scene: SceneBuffers, camera: CameraState, W: number, H: number) => {
    gl.viewport(0, 0, W, H);
    // 主题色每帧解析（themeColor 带缓存，切主题时缓存失效）——明暗主题下背景/网格都跟随
    if (scene.appearance) {
      const {r, g, b} = hexToRgb01(scene.appearance.background);
      gl.clearColor(r, g, b, 1);
    } else {
      const bg = parseColor(themeColor("--xv-canvas-bg", "#0d0f12"), [0.05, 0.06, 0.07, 1]);
      gl.clearColor(bg[0], bg[1], bg[2], 1);
    }
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const aspect = W / H;
    const mvp = buildCamera(scene, camera, aspect);
    const cssW = canvas.clientWidth || 400;
    const cssH = canvas.clientHeight || 300;

    const drawSegs = (
      {vaoSeg, lineVbo, widthVbo}: ReturnType<typeof lineBatch>,
      vertices: Float32Array, first: number, count: number, widthPx: number, depthTest: boolean,
      widths?: Float32Array,
    ) => {
      const segments = Math.floor(count / 2);
      if (!segments) return;
      gl.useProgram(lineProg);
      gl.uniformMatrix4fv(uLineMvp, false, mvp);
      gl.uniform2f(uLineViewport, cssW, cssH);
      gl.uniform1f(uLineWidth, widthPx);
      if (!depthTest) gl.disable(gl.DEPTH_TEST);
      gl.bindVertexArray(vaoSeg);
      upload(lineVbo, vertices, first * 7, segments * 14);
      if (widths && widths.length >= first / 2 + segments) {
        gl.enableVertexAttribArray(5);
        upload(widthVbo, widths, first / 2, segments);
      } else {
        gl.disableVertexAttribArray(5);
      }
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, segments);
      if (!depthTest) gl.enable(gl.DEPTH_TEST);
    };

    // ---- 实例化图元：不透明（写深度）→ 透明（混合、不写深度）----
    const drawInstances = (
      set: { vertexData: Float32Array; count: number },
      unitName: Shape,
      depthWrite: boolean,
    ) => {
      if (set.count === 0) return;
      // 每次画之前都绑回实例化程序：中间可能画过别的（U5 的环境穹顶用的是三角面程序），
      // 沿用上一个程序时顶点按那边的属性解释——盒子没了，世界原点剩一个红色的小方块
      gl.useProgram(instProg);
      gl.uniformMatrix4fv(uInstMvp, false, mvp);
      gl.uniform1f(uLight, directionalLight(scene.appearance));
      gl.depthMask(depthWrite);
      gl.bindVertexArray(vaoInst);
      // 单位网格顶点：pos.xyz + nrm.xyz = 6 float（与 WebGPU 渲染器的 arrayStride 24 一致）。
      // 这里原先按 48 字节、法线偏移 32 去读：每两个顶点丢一个、法线读到别的顶点的位置上去，
      // 盒子 / 球 / 圆柱还能看出个大概，圆锥则把整块画布涂红
      const mesh = getUnit(unitName);
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(8);
      gl.vertexAttribPointer(8, 3, gl.FLOAT, false, 24, 12);
      const key = unitName + (depthWrite ? "-opaque" : "-transparent");
      let instVbo = instances.get(key);
      if (!instVbo) instances.set(key, instVbo = streams.create());
      upload(instVbo, set.vertexData);
      const offs = [0, 12, 24, 36, 48, 60, 76];
      const sizes = [3, 3, 3, 3, 3, 4, 2];
      for (let i = 0; i < 7; i++) {
        gl.enableVertexAttribArray(1 + i);
        gl.vertexAttribPointer(1 + i, sizes[i], gl.FLOAT, false, 84, offs[i]);
        gl.vertexAttribDivisor(1 + i, 1);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.elements);
      gl.drawElementsInstanced(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0, set.count);
    };
    const background = backdrop(scene.appearance, camera);
    if (background) {
      gl.useProgram(triProg);
      gl.uniformMatrix4fv(uTriMvp, false, clipSpace);
      gl.bindVertexArray(vaoBackdrop);
      upload(backdropVbo, background);
      gl.depthMask(false);
      gl.drawArrays(gl.TRIANGLES, 0, background.length / 7);
      gl.depthMask(true);
    }
    const envEnd = scene.shadowTriangleVertices ?? 0;
    const {data, opaqueEnd} = splitTriangles(scene.triangles);
    if (data.length) upload(triVbo, data);
    const drawTriangles = (first: number, end: number, depthWrite: boolean) => {
      if (first >= end) return;
      gl.useProgram(triProg);
      gl.uniformMatrix4fv(uTriMvp, false, mvp);
      gl.depthMask(depthWrite);
      gl.bindVertexArray(vaoTri);
      gl.drawArrays(gl.TRIANGLES, first, end - first);
      gl.depthMask(true);
    };
    drawTriangles(0, envEnd, false);
    drawTriangles(envEnd, opaqueEnd, true);

    drawInstances(scene.meshes.cube.opaque, "cube", true);
    drawInstances(scene.meshes.sphere.opaque, "sphere", true);
    drawInstances(scene.meshes.cylinder.opaque, "cylinder", true);
    drawInstances(scene.meshes.cone.opaque, "cone", true);
    // ---- 网格 / 场景线 / 三角：在 mesh 之后画，深度测试让后方内容被正确遮挡 ----
    if (scene.showGrid !== false) {
      const grid = visibleGrid(buildGrid(camera, scene.appearance), mvp, cssW, cssH);
      // 网格线不写深度：地面网格不遮挡任何东西（与 2D 的「网格先画」同序），
      // 也避免与共面的坐标轴/场景线比深度时因舍入不一致出现 z-fighting（虚线状断口）
      gl.depthMask(false);
      drawSegs(floorLines, grid.vertexData, 0, grid.axisStart, 1, true, grid.widths);
      gl.depthMask(true);
      // 坐标轴写深度但与网格比不出冲突（网格没留深度），仍会被实体遮挡
      drawSegs(axes, grid.vertexData, grid.axisStart, grid.vertexData.length / 7 - grid.axisStart, 1.5, true);
    }

    drawTriangles(opaqueEnd, scene.triangles.vertexCount, false);
    gl.depthMask(false);
    drawInstances(scene.meshes.cube.transparent, "cube", false);
    drawInstances(scene.meshes.sphere.transparent, "sphere", false);
    drawInstances(scene.meshes.cylinder.transparent, "cylinder", false);
    drawInstances(scene.meshes.cone.transparent, "cone", false);
    gl.depthMask(true);

    // 末尾的 overlayLineVertices 个顶点是覆盖层（选中框/车模轮廓/测量标记）：单独画、不被实体遮挡
    const overlayVertices = Math.min(scene.overlayLineVertices ?? 0, scene.lines.vertexCount);
    const baseVertices = scene.lines.vertexCount - overlayVertices;
    if (baseVertices > 0) {
      drawSegs(baseLines, scene.lines.vertexData, 0, baseVertices, 1, true, scene.lines.widths);
    }
    // ---- 点云（gl.POINTS）----
    const pts = scene.points;
    if (pts && pts.vertexCount > 0) {
      gl.useProgram(pointProg);
      gl.uniformMatrix4fv(uPointMvp, false, mvp);
      gl.uniform1f(uPointSize, camera.pointSize ?? 2);
      gl.uniform1f(uPointDpr, W / cssW);
      const {data, sizes, stats} = selectPoints(pts, mvp);
      gl.bindVertexArray(vaoPoint);
      upload(pointVbo, data);
      if (sizes) {
        gl.enableVertexAttribArray(2);
        upload(sizeVbo, sizes);
      } else {
        gl.disableVertexAttribArray(2);
      }
      gl.drawArrays(gl.POINTS, 0, stats.drawn);
      lastPointStats = stats;
    } else if (lastPointStats.total) {
      selectPoints.clear();
      streams.empty(pointVbo);
      streams.empty(sizeVbo);
      lastPointStats = { total: 0, drawn: 0, chunks: 0, visibleChunks: 0 };
    }

    if (overlayVertices > 0) {
      drawSegs(overlays, scene.lines.vertexData, baseVertices, overlayVertices, 1, false, scene.lines.widths);
    }

    // ---- 文字 billboard（图集 R 通道；深度关、混合开）----
    if (scene.texts.vertexCount > 0 && atlasMapping.length > 0) {
      gl.useProgram(textProg);
      gl.uniformMatrix4fv(uTextMvp, false, mvp);
      gl.uniform2f(uTextViewport, cssW, cssH);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.uniform1i(uTextAtlas, 0);
      gl.depthMask(false);
      gl.bindVertexArray(vaoText);
      const data = textTriangles(scene.texts.vertexData,atlasMapping,scene.appearance?.labelBacking);
      upload(textVbo, data);
      gl.drawArrays(gl.TRIANGLES, 0, data.length/11);
      gl.depthMask(true);
    }
  };

  const renderer: SceneRenderer = {
    backend: "webgl2",
    get pointStats() {
      return lastPointStats;
    },
    render,
    setTextAtlas(labels: string[]): { dropped: number; uploaded: boolean } {
      return setTextAtlasImpl(labels);
    },
    destroy(): void {
      if (disposed) return;
      disposed = true;
      stats.dispose();
      timer?.dispose();
      surface?.destroy();
      gl.useProgram(null);
      for (const program of programs) gl.deleteProgram(program);
      selectPoints.clear();
      lastPointStats = { total: 0, drawn: 0, chunks: 0, visibleChunks: 0 };
      gl.bindVertexArray(null);
      for (const vao of [vaoBackdrop, vaoTri, vaoPoint, vaoText, vaoInst,
          floorLines.vaoSeg, axes.vaoSeg, baseLines.vaoSeg, overlays.vaoSeg]) gl.deleteVertexArray(vao);
      gl.deleteTexture(atlasTex);
      streams.destroy();
      instances.clear();
      unit.clear();
      const lose = gl.getExtension("WEBGL_lose_context");
      lose?.loseContext();
    },
  };
  return renderer;
}
