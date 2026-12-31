/** Geometry drawn in world coordinates. Screen gradients live in backdrop.ts. */
import type { CameraState, SceneBuffers } from "./renderer";
import type { SceneEnvironment } from "./appearance";
import { themeColor, hexToRgb01 } from "../theme.ts";

// Keep the previous far plane for scene geometry, grid lines and hit testing.
export const environmentReach = (radius: number) => Math.max(60, radius * 6) * Math.hypot(1, 0.45);

// Only the shadow strength varies. Keep one private prefix and copy it
// into each scene so tinting or picking cannot mutate another frame.
let lastShadow: {strength: number; data: Float32Array} | undefined;
function contactShadow(strength: number) {
  if (lastShadow?.strength === strength) return lastShadow.data;
  const shadow = new Float32Array(3 * 20 * 3 * 7);
  let offset = 0;
  const ring = (rx: number, ry: number, opacity: number) => {
    const v = (x: number, y: number) => {
      shadow[offset] = x;
      shadow[offset+1] = y;
      shadow[offset+2] = -.015;
      shadow[offset+6] = opacity * strength;
      offset += 7;
    };
    for (let i = 0; i < 20; i++) {
      const a = i * Math.PI / 10, b = (i + 1) * Math.PI / 10;
      v(Math.cos(a) * rx, Math.sin(a) * ry);
      v(Math.cos(b) * rx, Math.sin(b) * ry);
      v(0, 0);
    }
  };
  ring(2.9, 1.55, .04);
  ring(2.4, 1.25, .05);
  ring(1.9, .95, .07);
  lastShadow = {strength, data: shadow};
  return shadow;
}

/** The contact shadow belongs to the car, independent of grid and backdrop.
 * Three translucent rings darken the actual pixels beneath the vehicle. */
export function appendEnvTriangles(buffers: SceneBuffers): SceneBuffers {
  const strength = (buffers.appearance?.shadow ?? 0.5) * 2;
  if (!buffers.carShadow || strength <= 0) return buffers;
  const shadow = contactShadow(strength);

  // Preserve the shadow prefix when opaque and translucent objects are partitioned.
  const t = buffers.triangles;
  const merged = new Float32Array(shadow.length + t.vertexData.length);
  merged.set(shadow);
  merged.set(t.vertexData, shadow.length);
  const shadowTriangleVertices = shadow.length / 7;
  const transparent = new Uint8Array(merged.length / 7);
  transparent.set(t.transparent, shadowTriangleVertices);
  return {
    ...buffers, shadowTriangleVertices,
    triangles: {vertexData: merged, vertexCount: merged.length / 7, transparent, transparentCount: t.transparentCount},
  };
}

// Keep the fine lattice near the target. Coarser lines extend towards the horizon.
// All half spans are multiples of four cells so fade samples stay on intersections.
export function gridLod(dist: number) {
  if (dist < 4) return { minor: .25, major: 1, half: 24, minorHalf: 8 };
  if (dist < 8) return { minor: .5, major: 2.5, half: 50, minorHalf: 16 };
  if (dist <= 16) return { minor: 1, major: 5, half: 100, minorHalf: 32 };
  if (dist <= 32) return { minor: 1, major: 5, half: 180, minorHalf: 60 };
  if (dist <= 60) return { minor: 2, major: 10, half: 320, minorHalf: 104 };
  if (dist <= 100) return { minor: 5, major: 25, half: 600, minorHalf: 180 };
  if (dist <= 150) return { minor: 10, major: 50, half: 1000, minorHalf: 280 };
  const scale = 2 ** Math.max(0, Math.floor(Math.log2(dist / 200)));
  return { minor: 25 * scale, major: 100 * scale, half: 2000 * scale, minorHalf: 600 * scale };
}

function fade(radius: number) {
  const t = Math.min(1, Math.max(0, (radius - .25) / .75));
  return 1 - t * t * (3 - 2 * t);
}

const snap = (value: number, step: number) => Math.round(value / step) * step;

/** 跟随目标时，主次网格分别以整格移动。格内平移、旋转和同档缩放复用缓冲。 */
export function createSceneGrid() {
  let previousKey = "";
  let lines: { vertexData: Float32Array; widths: Float32Array; axisStart: number } | undefined;
  return (camera: CameraState, appearance?: SceneEnvironment) => {
    const cx = camera.target?.[0] ?? 0;
    const cy = camera.target?.[1] ?? 0;
    const lod = gridLod(camera.dist);
    const minorX = snap(cx, lod.minor), minorY = snap(cy, lod.minor);
    const majorX = snap(cx, lod.major), majorY = snap(cy, lod.major);
    const grid = appearance?.grid ?? themeColor("--xv-canvas-grid", "#40444c");
    const {axisX, axisY, axisZ} = appearance ?? {};
    const key = [minorX, minorY, majorX, majorY, lod.minor, lod.half, grid, axisX, axisY, axisZ].join("|");
    if (lines && key === previousKey) return lines;

    const data: number[] = [];
    const {r,g,b} = hexToRgb01(grid);
    const widths: number[] = [];
    const layer = (cx: number, cy: number, step: number, half: number, width: number, opacity: number) => {
      const stride = half / 4;
      for (let i = -half; i <= half; i += step) {
        const x = cx + i, y = cy + i;
        const vertical = step === lod.major || x % lod.major !== 0;
        const horizontal = step === lod.major || y % lod.major !== 0;
        let a = 0;
        for (let j = -4; j < 4; j++) {
          const start = j * stride, end = start + stride;
          const next = opacity * fade(Math.hypot(i, end) / half);
          if (vertical) {
            data.push(x, cy+start, 0, r,g,b,a, x, cy+end, 0, r,g,b,next);
            widths.push(width);
          }
          if (horizontal) {
            data.push(cx+start, y, 0, r,g,b,a, cx+end, y, 0, r,g,b,next);
            widths.push(width);
          }
          a = next;
        }
      }
    };
    layer(minorX, minorY, lod.minor, lod.minorHalf, .55, .36);
    layer(majorX, majorY, lod.major, lod.half, .8, .58);
    const axisStart = data.length / 7;
    const axis = (x: number, y: number, z: number, color: string) => {
      const {r, g, b} = hexToRgb01(color);
      data.push(0,0,0,r,g,b,0.9, x,y,z,r,g,b,0.9);
    };
    axis(3,0,0,axisX ?? "#ff3333");
    axis(0,3,0,axisY ?? "#33ff33");
    axis(0,0,3,axisZ ?? "#3366ff");
    previousKey = key;
    lines = {vertexData: new Float32Array(data), widths: new Float32Array(widths), axisStart};
    return lines;
  };
}

/** 0 表示只有环境光，0.7 对应历史着色器的定向光强度。 */
export function directionalLight(appearance?: SceneEnvironment) {
  return 0.55 * ((appearance?.light ?? 0.7) / 0.7);
}
