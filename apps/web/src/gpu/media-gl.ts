import {replayTiming} from "../perf.ts";
import {glTimer} from "./media-timer.ts";
import { softwareAdapter, type MediaOptions, type MediaPixels, type MediaSurface } from "./media.ts";

// Chromium typically evicts older contexts when a page exceeds its GL budget.
// Leave room for 3D scenes and other overlays before hitting that limit.
const MEDIA_GL_LIMIT = 10;
let live = 0;
type GL = WebGL2RenderingContext;

const vertex = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
const fragment = `#version 300 es
precision highp float;
uniform sampler2D frame;
out vec4 pixel;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  p.y = textureSize(frame, 0).y - 1 - p.y;
  pixel = texelFetch(frame, p, 0);
}`;

function attach(gl: GL, program: WebGLProgram, type: number, code: string) {
  const shader = gl.createShader(type);
  if (!shader) throw Error("Shader allocation failed");
  try {
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  } finally {
    // The program owns the attached shader until it, too, is deleted.
    gl.deleteShader(shader);
  }
}

export function createMediaGL(
  canvas: HTMLCanvasElement, options: MediaOptions, fail: () => void,
  nativeWall = false,
): MediaSurface | null {
  if (!nativeWall || !options.onRestored) return openGL(canvas, options, fail, nativeWall);
  // A transient GPU reset invalidates every texture at once. Give the
  // original canvas a single chance to restore during the playback grace
  // period. The track owns the latest frame throughout, including on pause.
  let failed = false;
  const fallback = () => {
    if (failed) return;
    failed = true;
    fail();
  };
  let wait: ReturnType<typeof setTimeout> | undefined;
  const stopWaiting = () => {
    clearTimeout(wait);
    wait = undefined;
    canvas.removeEventListener("webglcontextrestored", restore);
  };
  function restore() {
    stopWaiting();
    // No further retries. A failed rebuild or a second loss goes straight
    // to the usual worker fallback, as do explicit renderer selections.
    active = openGL(canvas, options, fallback, true);
    if (!active || active.software) return fallback();
    replayTiming?.("video.contextRestored", performance.now() - lostAt);
    options.onRestored?.();
  }
  let lostAt = 0;
  let active = openGL(canvas, options, fail, true, event => {
    event.preventDefault();
    lostAt = performance.now();
    replayTiming?.("video.contextLost", 1);
    active?.dispose();
    active = null;
    canvas.addEventListener("webglcontextrestored", restore);
    wait = setTimeout(() => { stopWaiting(); fallback(); }, 120);
  });
  if (!active) return null;
  return {
    get software() { return active?.software; },
    stage: active.stage ? (frame, remaining) => active?.stage?.(frame, remaining) : undefined,
    draw: (frame,w,h,origin) => active?.draw(frame,w,h,origin) ?? false,
    redraw: () => active?.redraw(),
    dispose() {
      stopWaiting();
      active?.dispose();
      active = null;
    },
  };
}

function openGL(canvas: HTMLCanvasElement, options: MediaOptions, fail: () => void,
  nativeWall: boolean, lost?: (event: Event) => void): MediaSurface | null {
  if (live >= MEDIA_GL_LIMIT) {
    options.onBudget?.();
    return null;
  }
  const image = options.kind === "image";
  let gl: GL | null;
  try {
    gl = canvas.getContext("webgl2", {
      alpha: image, premultipliedAlpha: true, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: false,
      ...(nativeWall && {failIfMajorPerformanceCaveat:true}),
    });
  } catch { return null; }
  if (!gl) return null;
  const g = gl;
  live++;
  let program: WebGLProgram | null = null;
  let texture: WebGLTexture | null = null;
  // A non-owning identity only. DecodeWindow owns and closes this frame.
  let staged: object | undefined;
  let stagingFailed = false;
  let retryAt = 0;
  let cooldown = 1000, hits = 0;
  // Keep some headroom for the next animation tick. A slow upload raises
  // the budget immediately; only sustained fast uploads bring it back down.
  let uploadBudget = 5;
  let timer: ReturnType<typeof glTimer>;
  let released = false;
  const dispose = () => {
    if (released) return;
    released = true;
    live--;
    staged = undefined;
    canvas.removeEventListener("webglcontextlost", lost ?? fail);
    timer?.dispose();
    g.deleteTexture(texture);
    g.useProgram(null);
    g.deleteProgram(program);
    // Layout cleanup runs before React detaches the node. Defer only the
    // context release so a StrictMode effect replay can reuse the canvas.
    queueMicrotask(() => {
      if (!canvas.isConnected && !g.isContextLost()) g.getExtension("WEBGL_lose_context")?.loseContext();
    });
  };
  try {
    program = g.createProgram();
    texture = g.createTexture();
    if (!program || !texture) throw Error("GL allocation failed");
    attach(g, program, g.VERTEX_SHADER, vertex);
    attach(g, program, g.FRAGMENT_SHADER, fragment);
    g.linkProgram(program);
    if (!g.getProgramParameter(program, g.LINK_STATUS)) throw Error("GL link failed");
    g.useProgram(program);
    g.bindTexture(g.TEXTURE_2D, texture);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, image);
    const debug = g.getExtension("WEBGL_debug_renderer_info");
    const software = softwareAdapter(debug && g.getParameter(debug.UNMASKED_RENDERER_WEBGL));
    const limit = Math.min(g.getParameter(g.MAX_TEXTURE_SIZE),g.getParameter(g.MAX_RENDERBUFFER_SIZE));
    timer = glTimer(g, options.onGpuTime);
    canvas.addEventListener("webglcontextlost", lost ?? fail);
    let width = 0, height = 0;
    const upload = (frame: MediaPixels) => {
      const start = nativeWall ? performance.now() : 0;
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, frame);
      if (nativeWall) {
        const ms = performance.now() - start;
        uploadBudget = Math.min(10, Math.max(1.5, ms + 0.75, uploadBudget * 0.85));
      }
    };
    const redraw = () => {
      if (!width || released || g.isContextLost()) return;
      // The drawing buffer still shows the current image, but the single
      // texture may already contain the next one. Restore from the track
      // only for capture. Never publish a future frame to a screenshot.
      if (staged) {
        const current = options.captureFrame?.();
        if (!current) return;
        try { upload(current); staged = undefined; }
        finally { current.close(); }
      }
      g.drawArrays(g.TRIANGLES, 0, 3);
    };
    return {
      software, dispose, redraw,
      stage: nativeWall && options.captureFrame ? (frame, idleMs) => {
        if (!(idleMs >= uploadBudget) || released || stagingFailed || staged || !width || width * height > 1920 * 1080 ||
            frame.displayWidth !== width || frame.displayHeight !== height || g.isContextLost()) return;
        try {
          const start = performance.now();
          if (start < retryAt) return;
          upload(frame);
          staged = frame;
          replayTiming?.("video.stage", performance.now()-start);
        } catch { stagingFailed = true; }
      } : undefined,
      draw(source, w, h, origin) {
        // The browser can flag the loss before dispatching the event.
        if (g.isContextLost()) {
          if (lost) return false;
          throw Error("GL context lost");
        }
        if (w > limit || h > limit) throw Error("GL surface unavailable");
        const resize = width !== w || height !== h;
        if (resize) {
          if (canvas.width !== w) canvas.width = w;
          if (canvas.height !== h) canvas.height = h;
          g.viewport(0, 0, w, h);
          width = w;
          height = h;
        }
        // Keep the native VideoFrame path at fixed dimensions too.
        // texSubImage2D can force a CPU conversion for I420.
        // PTS can repeat across seeks or loops. Only reuse the exact frame.
        if (origin && origin === staged && !resize) {
          replayTiming?.("video.reuse", 1);
          if (cooldown > 1000 && ++hits === 4) cooldown = 1000;
        } else {
          // Repeated misses upload twice per presentation. A single hit
          // between misses isn't enough evidence that the wall recovered.
          if (staged) {
            retryAt = performance.now() + cooldown;
            cooldown = Math.min(8000, cooldown * 2);
            hits = 0;
            uploadBudget = Math.max(5, uploadBudget);
          }
          upload(source);
        }
        staged = undefined;
        const timed = timer?.start();
        try { g.drawArrays(g.TRIANGLES, 0, 3); }
        finally { if (timed) timer?.stop(); }
        // Avoid a GPU synchronization point on every frame.
        if (resize && g.getError() !== g.NO_ERROR) throw Error("GL upload failed");
        return true;
      },
    };
  } catch {
    dispose();
    fail();
    return null;
  }
}
