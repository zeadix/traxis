import {glTimer} from "./media-timer.ts";
import { softwareAdapter, type MediaOptions, type MediaSurface } from "./media.ts";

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
  let timer: ReturnType<typeof glTimer>;
  let released = false;
  const dispose = () => {
    if (released) return;
    released = true;
    live--;
    canvas.removeEventListener("webglcontextlost", fail);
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
    canvas.addEventListener("webglcontextlost", fail);
    let width = 0, height = 0;
    const redraw = () => {
      if (width && !released && !g.isContextLost()) g.drawArrays(g.TRIANGLES, 0, 3);
    };
    return {
      software, dispose, redraw,
      draw(source, w, h) {
        if (g.isContextLost() || w > limit || h > limit) throw Error("GL surface unavailable");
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
        g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, source);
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
