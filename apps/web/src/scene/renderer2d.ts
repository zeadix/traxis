import {sceneDrawStats} from "./drawStats";
/**
 * 3D 场景 Canvas2D 回退渲染器：环境无 WebGPU（requestAdapter 为空/上下文回收）
 * 时的降级路径——投影 + 2D 绘制，保证网格/物体/文字可见。
 *
 * 与 renderer.ts（WebGPU）实现同一 SceneRenderer 接口，面板无感切换：
 * - 相机/投影数学一致（mat4 助手复用）；
 * - 实例图元和三角网格共用像素深度，普通线和点检查遮挡，标注最后绘制；
 * - 点云：逐点方形采样（上限 10 万，超出均匀抽稀）；
 * - 文字：投影锚点直接 fillText（无需 atlas）。
 *
 * 性能（关键）：逐图元 beginPath/stroke/fill 在软件光栅下单帧可达数百 ms，
 * 这里按「样式分组批量绘制」：
 * - 同色线段合并进一个 Path2D，一次 stroke；
 * - 同一面板复用像素和深度缓冲，整帧仅合成一次；
 * - 颜色字符串全部缓存（Map），不在绘制循环里拼字符串；
 * - 投影结果写入复用的暂存对象；
 * - 画布外图元裁剪（放大观察主车时，远处几何不再消耗绘制调用）。
 */
import {
  buildCamera,
  frustumPlanes,
  aabbInFrustum,
  type SceneBuffers,
  type CameraState,
  type SceneRenderer,
} from "./renderer";
import { SoftwareDepth } from "./softwareDepth";
import { themeColor } from "../theme";
import { createSceneGrid, directionalLight } from "./environment";
import { drawBackdrop, sceneBackdrop } from "./backdrop";
import { labelPlate } from "./textAtlas";

const MAX_2D_POINTS = 100_000;

/** 投影后的屏幕点（CSS 像素）+ 视空间深度。 */
interface Proj {
  x: number;
  y: number;
  z: number; // NDC depth for the current projection
}

export function createSceneRenderer2D(canvas: HTMLCanvasElement): SceneRenderer | null {
  const ctx0 = canvas.getContext("2d");
  if (!ctx0) return null;
  const ctx2d: CanvasRenderingContext2D = ctx0;
  const buildGrid = createSceneGrid();
  const layer = document.createElement("canvas");
  const surface = layer.getContext("2d");
  if (!surface) return null;
  let pixels: ImageData | undefined;
  let buffer: SoftwareDepth | undefined;

  /** 颜色字符串缓存：float 通道 → "rgb(r,g,b)"（避免绘制循环里拼字符串）。 */
  const colorStrCache = new Map<number, string>();
  function colorStr(r: number, g: number, b: number): string {
    const ri = Math.min(255, (r * 255 + 0.5) | 0);
    const gi = Math.min(255, (g * 255 + 0.5) | 0);
    const bi = Math.min(255, (b * 255 + 0.5) | 0);
    const key = (ri << 16) | (gi << 8) | bi;
    let s = colorStrCache.get(key);
    if (s === undefined) {
      s = `rgb(${ri},${gi},${bi})`;
      if (colorStrCache.size >= 8192) colorStrCache.clear();
      colorStrCache.set(key, s);
    }
    return s;
  }

  const stats = sceneDrawStats(canvas);
  let pointStats: SceneRenderer["pointStats"];
  let ids=new Uint32Array(0);
  function render(scene: SceneBuffers, camera: CameraState) {
    pointStats=undefined;
    const start = performance.now();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const W = canvas.clientWidth || 1;
    const H = canvas.clientHeight || 1;

    // Keep line-only views on the batched path without allocating a depth image.
    const hasSurfaces = scene.triangles.vertexCount > 0 || Object.values(scene.meshes).some(m=>m.opaque.count || m.transparent.count);
    const aspect = W / Math.max(1, H);
    const mvp = buildCamera(scene, camera, aspect);

    // 投影：世界点 → CSS 屏幕像素；clip.w <= 0 在相机后方（返回 null）
    const m00 = mvp[0], m01 = mvp[4], m02 = mvp[8], m03 = mvp[12];
    const m10 = mvp[1], m11 = mvp[5], m12 = mvp[9], m13 = mvp[13];
    const m30 = mvp[3], m31 = mvp[7], m32 = mvp[11], m33 = mvp[15];
    // 复用暂存对象（绘制循环内零分配）。
    // 一次要用多个投影结果的调用点必须传各自的 out（pA/pB/pC），
    // 否则第二次 project 会覆盖第一次的返回值。
    const mkProj = (): Proj => ({ x: 0, y: 0, z: 0 });
    const proj = mkProj();
    const pA = mkProj(), pB = mkProj();
    const project = (x: number, y: number, z: number, out: Proj = proj): Proj | null => {
      const cw = m30 * x + m31 * y + m32 * z + m33;
      if (cw <= 0.001) return null;
      const cx = m00 * x + m01 * y + m02 * z + m03;
      const cy = m10 * x + m11 * y + m12 * z + m13;
      out.x = (cx / cw * 0.5 + 0.5) * W;
      out.y = (1 - (cy / cw * 0.5 + 0.5)) * H;
      out.z = (mvp[2]*x + mvp[6]*y + mvp[10]*z + mvp[14])/cw;
      return out;
    };

    // 3D 线段近裁剪：端点在近平面(w<=EPS)后时按比例裁到近平面。
    // 没有这一步，穿过相机附近的网格线会投影出横跨全屏的巨大斜线（伪影）。
    const NEAR = 0.01;
    const clipSeg3D = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): [number, number, number, number, number, number] | null => {
      const wa = m30 * ax + m31 * ay + m32 * az + m33;
      const wb = m30 * bx + m31 * by + m32 * bz + m33;
      const inA = wa > NEAR, inB = wb > NEAR;
      if (!inA && !inB) return null; // 两端都在近平面后
      let x0 = ax, y0 = ay, z0 = az, x1 = bx, y1 = by, z1 = bz;
      if (!inA) {
        const t = (NEAR - wa) / (wb - wa);
        x0 = ax + (bx - ax) * t; y0 = ay + (by - ay) * t; z0 = az + (bz - az) * t;
      } else if (!inB) {
        const t = (NEAR - wb) / (wa - wb);
        x1 = bx + (ax - bx) * t; y1 = by + (ay - by) * t; z1 = bz + (az - bz) * t;
      }
      return [x0, y0, z0, x1, y1, z1];
    };

    const segTo = (path: Path2D, seg: [number, number, number, number, number, number] | null, depth?: SoftwareDepth): boolean => {
      if (!seg) return false;
      const a = project(seg[0], seg[1], seg[2], pA);
      if (!a) return false;
      const b = project(seg[3], seg[4], seg[5], pB);
      if (!b) return false;
      // 屏幕空间 Liang-Barsky 裁剪：把线段裁到画布 ±50% 的 margin 盒内。
      // 保持方向不变，消除巨大投影坐标产生的满屏斜线伪影。
      const xmin = -W * 0.5, xmax = W * 1.5, ymin = -H * 0.5, ymax = H * 1.5;
      const dx = b.x - a.x, dy = b.y - a.y;
      let t0 = 0, t1 = 1;
      const check = (p: number, q: number): boolean => {
        if (p === 0) return q >= 0;
        const t = q / p;
        if (p < 0) {
          if (t > t1) return false;
          if (t > t0) t0 = t;
        } else {
          if (t < t0) return false;
          if (t < t1) t1 = t;
        }
        return true;
      };
      if (!check(-dx, a.x - xmin) || !check(dx, xmax - a.x) ||
          !check(-dy, a.y - ymin) || !check(dy, ymax - a.y)) return false;
      if (depth) {
        // Interpolate projected depth along the clipped line. Keep visible spans
        // batched by material, reserving unconditional overlays for selections.
        const steps = Math.max(1,Math.ceil((t1-t0)*Math.max(Math.abs(dx),Math.abs(dy))*dpr));
        let open=false;
        for(let j=0;j<steps;j++){
          const t=t0+(t1-t0)*(j+.5)/steps;
          const visible=depth.visible((a.x+dx*t)*dpr,(a.y+dy*t)*dpr,a.z+(b.z-a.z)*t);
          if(visible===open)continue;
          const edge=t0+(t1-t0)*j/steps;
          if(visible)path.moveTo(a.x+dx*edge,a.y+dy*edge);
          else path.lineTo(a.x+dx*edge,a.y+dy*edge);
          open=visible;
        }
        if(open)path.lineTo(a.x+dx*t1,a.y+dy*t1);
        return true;
      }
      path.moveTo(a.x + t0 * dx, a.y + t0 * dy);
      path.lineTo(a.x + t1 * dx, a.y + t1 * dy);
      return true;
    };

    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx2d.lineCap = "butt";
    const backdrop = scene.appearance && sceneBackdrop(scene.appearance, camera);
    if (backdrop) {
      drawBackdrop(ctx2d, W, H, backdrop);
    } else {
      ctx2d.fillStyle = scene.appearance?.background ?? themeColor("--xv-canvas-bg");
      ctx2d.fillRect(0, 0, W, H);
    }

    // Batch segments by stroke color, alpha and CSS width. Draw scene outlines
    // after fills to keep a wire or outlined shape visible in the fallback.
    const drawLines = (data: Float32Array, first: number, end: number, widths?: Float32Array, defaultWidth = 1, depth?: SoftwareDepth, fadeGrid = false) => {
      if (first >= end) return;
      // Segments are clipped individually. Extend data endpoints to keep adjoining strokes continuous.
      ctx2d.lineCap = fadeGrid ? "butt" : "square";
      const groups = new Map<string, {path: Path2D; color: string; alpha: number; width: number}>();
      for (let i = first; i + 1 < end; i += 2) {
        const o = i * 7;
        // Bucket the midpoint opacity to batch faded segments into a few paths.
        const alpha = fadeGrid ? Math.round((data[o+6] + data[o+13]) * 16) / 32 : data[o+6];
        if (alpha <= 0) continue;
        const width = widths?.[i/2] || defaultWidth;
        const color = colorStr(data[o+3], data[o+4], data[o+5]);
        const key = alpha === 1 && width === 1 ? color : `${color}|${alpha}|${width}`;
        let group = groups.get(key);
        if (!group) {
          group = {path: new Path2D(), color, alpha, width};
          groups.set(key, group);
        }
        segTo(group.path, clipSeg3D(data[o], data[o+1], data[o+2], data[o+7], data[o+8], data[o+9]), depth);
      }
      for (const {path, color, alpha, width} of groups.values()) {
        ctx2d.strokeStyle = color;
        ctx2d.globalAlpha = alpha;
        ctx2d.lineWidth = width;
        ctx2d.stroke(path);
      }
      ctx2d.globalAlpha = 1;
    };

    if (scene.showGrid !== false) {
      const {vertexData, widths, axisStart} = buildGrid(camera, scene.appearance);
      drawLines(vertexData, 0, axisStart, widths, 1, undefined, true);
      drawLines(vertexData, axisStart, vertexData.length / 7, undefined, 1.5);
    }
    if (hasSurfaces && surface) {
      if (!pixels || !buffer || layer.width!==w || layer.height!==h) {
        layer.width=w;
        layer.height=h;
        pixels=surface.createImageData(w,h);
        buffer=new SoftwareDepth(w,h,pixels.data);
      }
      buffer.render(scene,mvp,directionalLight(scene.appearance));
      surface.putImageData(pixels,0,0);
      ctx2d.drawImage(layer,0,0,w/dpr,h/dpr);
    }
    const depth=hasSurfaces ? buffer : undefined;
    ctx2d.lineCap = "butt";
    const baseEnd = Math.max(0, scene.lines.vertexCount - (scene.overlayLineVertices ?? 0));
    drawLines(scene.lines.vertexData, 0, baseEnd, scene.lines.widths, 1, depth);

    // ---- 点云（方形采样 + 分块视锥裁剪；2D 上限 10 万）----
    if (scene.points && scene.points.vertexCount > 0) {
      const d = scene.points.vertexData;
      const n = scene.points.vertexCount;
      const planes = frustumPlanes(mvp);
      const chunks = scene.points.chunks ?? [];
      const ranges: [number, number][] = [];
      let visibleTotal = 0;
      if (chunks.length > 0) {
        for (const c of chunks) {
          if (!aabbInFrustum(planes, c.min, c.max)) continue;
          ranges.push([c.start, c.start + c.count]);
          visibleTotal += c.count;
        }
      } else {
        ranges.push([0, n]);
        visibleTotal = n;
      }
      const limit = Math.min(MAX_2D_POINTS, scene.points.budget ?? MAX_2D_POINTS);
      const step = visibleTotal > limit ? Math.ceil(visibleTotal / limit) : 1;
      const capacity=Math.ceil(visibleTotal/step);
      if(ids.length<capacity)ids=new Uint32Array(capacity);
      let kept=0;
      let counter = 0;
      for (const [from, to] of ranges) {
        for (let i = from; i < to; i++) {
          const o = i * 7;
          const p = project(d[o], d[o + 1], d[o + 2]);
          if (!p) continue;
          if (counter++ % step !== 0) continue;
          if (d[o+6] <= 0 || (depth && !depth.visible(p.x*dpr,p.y*dpr,p.z))) continue;
          ids[kept++]=i;
          const s = scene.points.sizes?.[i] || camera.pointSize || 2;
          ctx2d.globalAlpha = d[o+6];
          ctx2d.fillStyle = colorStr(d[o + 3], d[o + 4], d[o + 5]);
          if (s >= 2.2) {
            ctx2d.beginPath();
            ctx2d.arc(p.x, p.y, s / 2, 0, Math.PI * 2);
            ctx2d.fill();
          } else {
            ctx2d.fillRect(p.x - s / 2, p.y - s / 2, s, s);
          }
          ctx2d.globalAlpha = 1;
        }
      }
      pointStats={total:n,drawn:kept,chunks:chunks.length,visibleChunks:ranges.length,indices:ids.subarray(0,kept)};
    }

    drawLines(scene.lines.vertexData, baseEnd, scene.lines.vertexCount, scene.lines.widths);

    // ---- 文字（投影锚点直接画）----
    if (scene.texts.vertexCount > 0) {
      const d = scene.texts.vertexData;
      ctx2d.textAlign = "center";
      ctx2d.textBaseline = "middle";
      for (let i = 0; i < scene.texts.labels.length; i++) {
        const o = i * 4 * 11; // each label owns a quad
        const p = project(d[o], d[o + 1], d[o + 2]);
        if (!p) continue;
        ctx2d.globalAlpha = d[o+8];
        const fontSize = Math.max(8, d[o + 9]);
        ctx2d.font = `${fontSize}px ui-monospace, monospace`;
        if (scene.appearance?.labelBacking) {
          const w = ctx2d.measureText(scene.texts.labels[i]).width + 8;
          ctx2d.fillStyle = colorStr(...labelPlate(d[o+5],d[o+6],d[o+7]));
          ctx2d.fillRect(p.x - w / 2, p.y - fontSize / 2 - 2, w, fontSize + 4);
        }
        ctx2d.fillStyle = colorStr(d[o + 5], d[o + 6], d[o + 7]);
        ctx2d.fillText(scene.texts.labels[i], p.x, p.y);
        ctx2d.globalAlpha = 1;
      }
    }
    stats.submitted(start, scene.contentKey);
    stats.presented();
  }

  return {
    backend: "2d",
    get pointStats(){return pointStats;},
    render,
    // 2D 路径无需 atlas（文字直接绘制）
    setTextAtlas() {
      return { dropped: 0, uploaded: false };
    },
    destroy() {
      stats.dispose();
      ids = new Uint32Array(0);
      pointStats = undefined;
      colorStrCache.clear();
      pixels=undefined;
      buffer=undefined;
      layer.width=layer.height=0;
    },
  };
}
