import type {CameraState} from "./renderer";
import {rgb, type SceneEnvironment, type RGBA} from "./appearance.ts";

type Stop = [offset: number, color: RGBA];
interface Backdrop {
  bands: Stop[];
  glow?: {x: number; y: number; rx: number; ry: number; stops: Stop[]};
}

// Normalized screen coordinates, independent of the scene's extent and origin.
// The reference view has its horizon at 32%. Match the camera's vertical FOV
// when pitching, with no artificial skyline in orthographic or overhead views.
export function sceneBackdrop(env: SceneEnvironment, camera: CameraState): Backdrop | undefined {
  if (!env.backdrop || env.backdrop === "flat" || env.gradientStrength === 0) return;
  const dark = env.mode === "dark";
  const custom = env.customBackdrop;
  const bg = rgb(env.background);
  const stop = (offset: number, hex: string, a = 1): Stop => {
    const c = rgb(hex);
    const mix = (v: number, b: number) => b + (v - b) * env.gradientStrength;
    return [offset, {r: mix(c.r, bg.r), g: mix(c.g, bg.g), b: mix(c.b, bg.b), a}];
  };
  if (env.backdrop === "soft") {
    const stops = custom
      ? [stop(0, env.skyHorizon), stop(.36, env.groundFar), stop(.68, env.skyTop), stop(1, env.ground)]
      : dark
        ? [stop(0, "#8f99a5"), stop(.33, "#626d7b"), stop(.61, "#424c59"), stop(1, "#282f39")]
        : [stop(0, "#ffffff"), stop(.32, "#f7f8fa"), stop(.68, "#e0e5eb"), stop(1, "#c4cdda")];
    return {bands: [], glow: {x: .49, y: dark ? .30 : .34, rx: dark ? .67 : .68, ry: dark ? .87 : .90, stops}};
  }
  const h = camera.mode2D ? -1 : Math.max(-1, Math.min(2, .5 - Math.tan(camera.pitch) * Math.sqrt(3) / 2));
  const twilight = env.backdrop === "twilight";
  // Preserve the user's four environment colors even for old style profiles.
  if (custom) {
    if (camera.mode2D) return {bands: [stop(0, env.ground), stop(1, env.ground)]};
    return {
      bands: [
        stop(h - .45, env.skyTop), stop(h, env.skyHorizon),
        stop(h + (twilight ? .06 : 0), env.groundFar), stop(h + (twilight ? .68 : .18), env.ground),
      ]
    };
  }
  const horizon = Math.max(-.24, Math.min(1.42, h));
  const at = (y: number) => horizon + (y - .32) * (y < .32
    ? Math.max(.55, horizon / .32) : Math.max(.55, (1 - horizon) / .68));
  const bands = twilight
    ? [stop(at(0), env.skyTop), stop(at(dark ? .19 : .18), dark ? "#656f91" : "#d6d9ef"),
    stop(at(dark ? .29 : .30), dark ? "#9997af" : "#f7e6e1"), stop(horizon, env.skyHorizon),
    stop(at(dark ? .36 : .38), env.groundFar), stop(at(dark ? .49 : .62), dark ? "#4b5771" : "#c9d3e3"),
    ...(dark ? [stop(at(.74), "#374761")] : []), stop(at(1), env.ground)]
    : dark
      ? [stop(at(0), "#203550"), stop(at(.17), "#3d5f83"), stop(at(.29), "#7891aa"), stop(horizon, "#8ca6ba"),
      stop(at(.39), "#5b748d"), stop(at(.53), "#3e566f"), stop(at(.77), "#293b51"), stop(at(1), "#1f2c3d")]
      : [stop(at(0), "#91b8e1"), stop(at(.18), "#c3ddf5"), stop(at(.28), "#ebf5fc"), stop(horizon, "#f8fcff"),
      stop(at(.41), "#e2ecf3"), stop(at(.65), "#cfdfea"), stop(at(1), "#b5c9de")];
  const tint = twilight ? (dark ? "#ffcc9f" : "#ffe4bf") : (dark ? "#aacde0" : "#fffefa");
  const alpha = twilight ? (dark ? .56 : .79) : (dark ? .50 : .68);
  return {
    bands, glow: {
      x: twilight ? .72 : .66, y: twilight ? horizon : at(.29), rx: .65, ry: .27,
      stops: [stop(0, tint, alpha), stop(1, tint, 0)],
    }
  };
}

// Share the same normalized stops across native Canvas gradients and the two
// GPU backends. A separate, cached clip-space mesh never enters picking, scene
// bounds, point-cloud uploads or depth tests for the actual data.
export const clipSpace = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
function triangles({bands, glow}: Backdrop) {
  const data: number[] = [];
  const v = (x: number, y: number, c: RGBA) => data.push(2 * x - 1, 1 - 2 * y, .5, c.r, c.g, c.b, c.a);
  const strip = (a: Stop, b: Stop) => {
    if (a[0] >= b[0] || a[0] >= 1 || b[0] <= 0) return;
    v(0, ...a); v(0, ...b); v(1, ...b);
    v(0, ...a); v(1, ...b); v(1, ...a);
  };
  if (bands.length) {
    strip([0, bands[0][1]], bands[0]);
    for (let i = 1; i < bands.length; i++) strip(bands[i - 1], bands[i]);
    const last = bands[bands.length - 1];
    strip(last, [1, last[1]]);
  }
  if (glow) {
    const {x, y, rx, ry, stops} = glow;
    if (!bands.length) {
      const edge = stops[stops.length - 1][1];
      strip([0, edge], [1, edge]);
    }
    const ring = (i: number, [radius, c]: Stop) => {
      const angle = i * Math.PI / 24;
      v(x + rx * radius * Math.cos(angle), y + ry * radius * Math.sin(angle), c);
    };
    for (let j = 1; j < stops.length; j++) {
      const a = stops[j - 1], b = stops[j];
      for (let i = 0; i < 48; i++) {
        ring(i, a); ring(i, b); ring(i + 1, b);
        if (j > 1) {ring(i, a); ring(i + 1, b); ring(i + 1, a);}
      }
    }
  }
  return new Float32Array(data);
}

export function createBackdropMesh() {
  let last: SceneEnvironment | undefined, lastPitch = NaN, mesh: Float32Array | undefined;
  return (env: SceneEnvironment | undefined, camera: CameraState) => {
    if (!env || !env.backdrop || env.backdrop === "flat" || env.gradientStrength === 0) return;
    const pitch = env.backdrop === "soft" ? 0 : camera.mode2D ? Infinity : camera.pitch;
    if (env !== last || pitch !== lastPitch) {
      const bg = sceneBackdrop(env, camera);
      mesh = bg && triangles(bg);
      last = env;
      lastPitch = pitch;
    }
    return mesh;
  };
}

export function drawBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number, bg: Backdrop) {
  const paint = (gradient: CanvasGradient, stops: Stop[], from = 0, to = 1) => {
    for (const [t, {r, g, b, a}] of stops) {
      gradient.addColorStop((t - from) / (to - from), `rgba(${r * 255},${g * 255},${b * 255},${a})`);
    }
    ctx.fillStyle = gradient;
  };
  const {bands, glow} = bg;
  if (bands.length) {
    const from = bands[0][0], to = bands[bands.length - 1][0];
    paint(ctx.createLinearGradient(0, from * h, 0, to * h), bands, from, to);
    ctx.fillRect(0, 0, w, h);
  }
  if (glow) {
    const {x, y, rx, ry, stops} = glow;
    ctx.save();
    ctx.scale(rx * w, ry * h);
    paint(ctx.createRadialGradient(x / rx, y / ry, 0, x / rx, y / ry, 1), stops);
    ctx.fillRect(0, 0, 1 / rx, 1 / ry);
    ctx.restore();
  }
}
