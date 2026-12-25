/** Media backends borrow the source for the duration of render(). */
export type MediaPixels = HTMLImageElement | ImageBitmap | VideoFrame;
export type MediaBackend = "webgpu" | "webgl2";
export interface MediaOptions {
  kind: "image" | "video";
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
  readonly software?: boolean;
  render(source: MediaPixels): boolean;
  destroy(): void;
}
export interface MediaSurface {
  readonly software?: boolean;
  draw(source: MediaPixels, width: number, height: number): boolean;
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

export function samplingEnabled() {
  return typeof document !== "undefined" && document.documentElement.dataset.renderMonitor === "open";
}
