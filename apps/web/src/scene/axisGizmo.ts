/**
 * 姿态 Gizmo（U5）：右下角的小圆盘，画 X/Y/Z 三根轴在当前相机下的朝向。
 *
 * 独立 2D 小 canvas，与主渲染后端无关（只读相机的 yaw/pitch，正交投影三根轴）。
 * 约定与主画布一致：X 红（车头）、Y 绿、Z 蓝（竖直）。
 */
import { themeColor } from "../theme.ts";
import type { SceneEnvironment } from "./appearance";

export interface GizmoCamera {
  yaw: number;
  pitch: number;
}

// The compass only depends on orientation, viewport and theme. A paused
// panel with a fixed camera needs no frame callback or canvas layout read.
export function axisRedraw(
  current: () => GizmoCamera, draw: (camera: GizmoCamera) => void,
  request = requestAnimationFrame, cancel = cancelAnimationFrame,
) {
  let pending: number | undefined, retired = false;
  let yaw = NaN, pitch = NaN;
  function schedule(force = false) {
    if (retired || pending !== undefined) return;
    const c = current();
    if (!force && yaw === c.yaw && pitch === c.pitch) return;
    pending = request(() => {
      pending = undefined;
      if (retired) return;
      const latest = current();
      yaw = latest.yaw;
      pitch = latest.pitch;
      draw(latest);
    });
  }
  return {
    changed: () => schedule(),
    invalidate: () => schedule(true),
    dispose() {
      retired = true;
      if (pending !== undefined) cancel(pending);
      pending = undefined;
    },
  };
}

const AXES = [
  { x: 1, y: 0, z: 0, color: "#e23b3b", label: "X" },
  { x: 0, y: 1, z: 0, color: "#2fbf5f", label: "Y" },
  { x: 0, y: 0, z: 1, color: "#3b6fe2", label: "Z" },
] as const;

/** 把世界方向按相机 yaw/pitch 正交投影到屏幕。
 * 基向量与渲染器 buildCamera 完全一致：eye = target + dist·(cp·cos yaw, cp·sin yaw, sp)，up = +Z。 */
function projectAxis(axis: { x: number; y: number; z: number }, yaw: number, pitch: number) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  // forward：eye → target（相机注视方向）
  const f = [-cp * Math.cos(yaw), -cp * Math.sin(yaw), -sp];
  // right = normalize(f × up)，up = +Z
  let rx = f[1] * 1 - f[2] * 0;
  let ry = f[2] * 0 - f[0] * 1;
  let rz = f[0] * 0 - f[1] * 0;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl; ry /= rl; rz /= rl;
  // up' = right × forward
  const ux = ry * f[2] - rz * f[1];
  const uy = rz * f[0] - rx * f[2];
  const uz = rx * f[1] - ry * f[0];
  return {
    // 屏幕 x 向右 = ·right；屏幕 y 向下 = −(·up')
    x: axis.x * rx + axis.y * ry + axis.z * rz,
    y: -(axis.x * ux + axis.y * uy + axis.z * uz),
    // depth > 0：轴指向相机一侧（画实心标签）
    depth: -(axis.x * f[0] + axis.y * f[1] + axis.z * f[2]),
  };
}

export function drawAxisGizmo(canvas: HTMLCanvasElement, cam: GizmoCamera, appearance?: SceneEnvironment): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  const width = Math.floor(w*dpr), height = Math.floor(h*dpr);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) / 2 - 4;

  // 底盘：微弱的圆底，让它在任何画布内容上都可读
  ctx.beginPath();
  ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
  ctx.fillStyle = appearance?.background ?? themeColor("--xv-canvas-bg");
  ctx.globalAlpha = 0.72;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = appearance?.border ?? themeColor("--xv-border");
  ctx.lineWidth = 1;
  ctx.stroke();

  const len = r - 8;
  ctx.font = `600 9px ${themeColor("--xv-font-ui", "system-ui")}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const a of AXES) {
    const color = appearance?.[`axis${a.label}`] ?? a.color;
    const p = projectAxis(a, cam.yaw, cam.pitch);
    const ex = cx + p.x * len;
    const ey = cy + p.y * len;
    ctx.globalAlpha = 0.35 + 0.65 * Math.max(0, p.depth);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    // 轴标签放在端点外一点；深度 < 0（指向远处）时画空心的
    const lx = cx + p.x * (len + 6);
    const ly = cy + p.y * (len + 6);
    ctx.globalAlpha = 1;
    if (p.depth >= 0) {
      ctx.fillStyle = appearance?.text ?? color;
      ctx.fillText(a.label, lx, ly);
    } else {
      ctx.strokeStyle = appearance?.text ?? color;
      ctx.lineWidth = 0.8;
      ctx.strokeText(a.label, lx, ly);
    }
    ctx.globalAlpha = 1;
  }
}
