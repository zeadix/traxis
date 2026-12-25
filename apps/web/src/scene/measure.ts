/**
 * 测量工具（3D 补强）：屏幕点 → 地面（z=0）射线求交 → 两点世界距离。
 * 相机矩阵由 renderer.buildCamera 提供（与渲染完全一致）。
 */
import { buildCamera, type CameraState } from "./renderer";

export interface MeasurePoint {
  world: [number, number, number];
  screen: [number, number];
}

/**
 * 屏幕点 → 世界地面点（z = planeZ）。
 * 反投影：先求 clip 空间方向，再用相机逆矩阵（刚体）变换到世界。
 */
export function screenToGround(
  scene: { center: [number, number, number]; radius: number },
  camera: CameraState,
  aspect: number,
  px: number,
  py: number,
  width: number,
  height: number,
  planeZ = 0,
): [number, number, number] | null {
  const mvp = buildCamera(scene, camera, aspect);
  // 求逆（4x4 通用高斯消元，矩阵小、调用频率低）
  const inv = invert4(mvp);
  if (!inv) return null;
  const ndcX = (px / Math.max(1, width)) * 2 - 1;
  const ndcY = 1 - (py / Math.max(1, height)) * 2;
  const unproject = (z: number): [number, number, number, number] => {
    const x = inv[0] * ndcX + inv[4] * ndcY + inv[8] * z + inv[12];
    const y = inv[1] * ndcX + inv[5] * ndcY + inv[9] * z + inv[13];
    const zz = inv[2] * ndcX + inv[6] * ndcY + inv[10] * z + inv[14];
    const w = inv[3] * ndcX + inv[7] * ndcY + inv[11] * z + inv[15];
    if (Math.abs(w) < 1e-9) return [NaN, NaN, NaN, NaN];
    return [x / w, y / w, zz / w, w];
  };
  const near = unproject(-1);
  const far = unproject(1);
  if (!Number.isFinite(near[0]) || !Number.isFinite(far[0])) return null;
  const dz = far[2] - near[2];
  if (Math.abs(dz) < 1e-9) return null;
  // 参数 t 使 z = planeZ
  const t = (planeZ - near[2]) / dz;
  if (!Number.isFinite(t) || t < 0 || t > 1) return null;
  return [near[0] + (far[0] - near[0]) * t, near[1] + (far[1] - near[1]) * t, planeZ];
}

/** 4x4 列主序求逆（伴随矩阵法）。 */
export function invert4(m: Float32Array): Float32Array | null {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const id = 1 / det;
  return new Float32Array([
    (a11 * b11 - a12 * b10 + a13 * b09) * id,
    (a02 * b10 - a01 * b11 - a03 * b09) * id,
    (a31 * b05 - a32 * b04 + a33 * b03) * id,
    (a22 * b04 - a21 * b05 - a23 * b03) * id,
    (a12 * b08 - a10 * b11 - a13 * b07) * id,
    (a00 * b11 - a02 * b08 + a03 * b07) * id,
    (a32 * b02 - a30 * b05 - a33 * b01) * id,
    (a20 * b05 - a22 * b02 + a23 * b01) * id,
    (a10 * b10 - a11 * b08 + a13 * b06) * id,
    (a01 * b08 - a00 * b10 - a03 * b06) * id,
    (a30 * b04 - a31 * b02 + a33 * b00) * id,
    (a21 * b02 - a20 * b04 - a23 * b00) * id,
    (a11 * b07 - a10 * b09 - a12 * b06) * id,
    (a00 * b09 - a01 * b07 + a02 * b06) * id,
    (a31 * b01 - a30 * b03 - a32 * b00) * id,
    (a20 * b03 - a21 * b01 + a22 * b00) * id,
  ]);
}

export function distance3(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
