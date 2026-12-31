/** Media backends borrow the source for the duration of render(). */
export type MediaPixels = HTMLImageElement | ImageBitmap | VideoFrame;
export type MediaBackend = "webgpu" | "webgl2";
export interface MediaOptions {
  kind: "image" | "video";
  /** Automatic routing only. Never set for manual overrides or fallback attempts. */
  denseWall?: boolean;
  /** Caller owns the returned clone. Only used for capture after a staged upload. */
  captureFrame?(): VideoFrame | undefined;
  start?: MediaBackend;
  signal?: AbortSignal;
  /** Called only after a canvas was claimed. Retry on a fresh canvas. */
  onFailure?: (backend: MediaBackend) => void;
  onRestored?: () => void;
  onBudget?: () => void;
  /** Draw pass only, in milliseconds, when supported by the current driver. */
  onGpuTime?: (ms: number) => void;
}
export interface MediaRenderer {
  readonly backend: MediaBackend;
  readonly nativeWall?: boolean;
  readonly software?: boolean;
  stage?(frame: VideoFrame, idleMs: number): void;
  render(source: MediaPixels, origin?: object): boolean;
  destroy(): void;
}
export interface MediaSurface {
  readonly software?: boolean;
  stage?(frame: VideoFrame, idleMs: number): void;
  draw(source: MediaPixels, width: number, height: number, origin?: object): boolean;
  redraw(): void;
  dispose(): void;
}

export function dimensions(source: MediaPixels) {
  if ("displayWidth" in source) return [source.displayWidth, source.displayHeight];
  if ("naturalWidth" in source) return source.complete ? [source.naturalWidth, source.naturalHeight] : [0,0];
  return [source.width, source.height];
}

export function softwareAdapter(name?: string, fallback?: boolean) {
  if (fallback || /swiftshader|llvmpipe|softpipe|software rasterizer|microsoft basic render|lavapipe/i.test(name ?? "")) return true;
  if (/nvidia|radeon|intel|apple|adreno|mali|geforce|powervr/i.test(name ?? "")) return false;
  return undefined;
}

/** Software GPU uploads and readbacks duplicate work for decoded images
 * and standalone video frames. Keep the wall's grouped render path, and
 * never override a requested backend or infer software from an unknown GPU. */
export function softwareFallback(
  kind: MediaOptions["kind"], preference: MediaBackend | "auto" | "2d", software?: boolean, wall?: object,
) {
  if (preference !== "auto" || !software) return;
  if (kind === "image") return "softwareImage";
  if (!wall) return "software";
}

export function samplingEnabled() {
  return typeof document !== "undefined" && document.documentElement.dataset.renderMonitor === "open";
}

// On Chromium/Linux with NVIDIA, importing many decoded external textures in
// parallel can occupy most of one CPU core. Limit the native GL path to this
// measured combination, leaving all other devices on the shared GPU device.
export function preferWallGL(agent: string, vendor?: string) {
  return /Linux/.test(agent) && !/Android/.test(agent) && /Chrom(?:e|ium)\//.test(agent) &&
    vendor?.toLowerCase() === "nvidia";
}

// Share the scene's adapter probe with the camera wall. Do not hold an
// additional live WebGL context or create one for each lane.
let glName: string | undefined;
export function glAdapterName(context?: WebGL2RenderingContext) {
  if (glName !== undefined) return glName;
  let gl = context;
  try {
    gl ??= document.createElement("canvas").getContext("webgl2") ?? undefined;
    const debug = gl?.getExtension("WEBGL_debug_renderer_info");
    glName = debug && gl ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) || "" : "";
  } catch {
    glName = "";
  } finally {
    if (!context) gl?.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return glName;
}

export function directWallVideo(agent: string, adapter = glAdapterName()) {
  return softwareAdapter(adapter) === false && preferWallGL(agent, adapter?.match(/\bnvidia\b/i)?.[0]);
}
