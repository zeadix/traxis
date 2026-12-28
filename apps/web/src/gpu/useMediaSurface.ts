import {noteMediaContent} from "./contentFrames";
import {useCallback, useLayoutEffect, useMemo, useRef, useState} from "react";
import {wallRaster} from "../wallRaster";
import {directRaster} from "../videoPixels";
import {createMediaRenderer} from "./video-pipeline";
import {dimensions, softwareFallback, type MediaRenderer} from "./media";

type Preference = "auto" | "webgpu" | "webgl2" | "2d";
export function mediaPreference(value: unknown): Preference {
  return value === "webgpu" || value === "webgl2" || value === "2d" ? value : "auto";
}

type Pixels = HTMLImageElement | VideoFrame;
type Tier = Exclude<Preference, "auto">;
type RetryReason = "webgpu" | "webgl2" | "worker" | "software" | "softwareImage";
interface Options {
  kind: "image" | "video";
  source: object;
  preference?: unknown;
  wall?: object;
  denseWall?: boolean;
  // Video consumers receive a clone. Images remain owned by ImageSwap.
  current(): Pixels | undefined;
  displayed(canvas: HTMLCanvasElement, timestamp: number): void;
  error(error: unknown): void;
}
let nextSurface = 0;
function release(frame: Pixels) { if ("close" in frame) frame.close(); }

/** Each attempt owns one canvas/context. During async setup the source already
 * owns its latest decoded pixels, so no extra VideoFrame queue is needed. */
export function useMediaSurface(options: Options) {
  const {source, kind, wall} = options;
  const preference = mediaPreference(options.preference);
  const denseWall = preference === "auto" && options.denseWall === true;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const callbacks = useRef(options);
  useLayoutEffect(() => { callbacks.current = options; });
  const stage = useRef<MediaRenderer["stage"]>(undefined);
  const sink = useRef<((frame: Pixels, origin?:object) => void) | undefined>(undefined);
  const present = useCallback((frame: Pixels, origin?:object) => {
    // A previous decoder can still call its captured output after a source switch.
    // Preference changes keep the same decoder and redirect it to the new canvas.
    if (callbacks.current.source === source && sink.current) sink.current(frame,origin);
    else release(frame);
  }, [source]);
  const id = useMemo(() => ++nextSurface, [source, preference, kind, wall, denseWall]);
  const [retry, setRetry] = useState<{id: number; start: Tier; failed: RetryReason}>();
  const attempt = retry?.id === id ? retry : undefined;
  const start = attempt?.start ?? (preference === "auto" ? "webgpu" : preference);
  const canvasKey = id + "-" + (attempt?.failed ?? "init");

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const abort = new AbortController();
    let gpu: MediaRenderer | null = null;
    let raster: ReturnType<typeof wallRaster> | undefined;
    let ctx: CanvasRenderingContext2D | null = null;
    let failed = false, budget = false, frames = 0;
    const inactive = () => failed || abort.signal.aborted;
    const state = canvas.dataset;
    state.mediaBackend = "pending";
    if (attempt) state.mediaFallback = attempt.failed;
    else if (preference === "2d" || preference === "webgl2") state.mediaFallback = "forced";
    function degrade(backend: RetryReason) {
      if (inactive()) return;
      failed = true;
      sink.current = undefined;
      setRetry({id, start: backend === "webgpu" ? "webgl2" : "2d", failed: backend});
    }
    const report = (error: unknown) => { if (!inactive()) callbacks.current.error(error); };
    const displayed = (time: number, began?: number) => {
      if (inactive()) return;
      if (began !== undefined) state.mediaSubmitMs = (performance.now() - began).toFixed(3);
      state.mediaFrames = String(++frames);
      callbacks.current.displayed(canvas, time);
      noteMediaContent(canvas);
    };
    const draw = (frame: Pixels, origin?:object) => {
      let transferred = false;
      try {
        if (inactive()) return;
        const ts = "timestamp" in frame ? frame.timestamp : 0;
        if (gpu) {
          // The renderer already validates the source dimensions. A device
          // being restored may reject a frame without a permanent failure.
          const began = performance.now();
          if (gpu.render(frame,origin)) displayed(ts, began);
          return;
        }
        const [width, height] = dimensions(frame);
        if (!width || !height) return;
        if (wall && "timestamp" in frame && preference !== "2d") {
          if (!raster && !ctx && width * height >= 1600000 && attempt?.failed !== "worker") {
            try {
              raster = wallRaster(wall, canvas, displayed, () => degrade("worker"));
              state.mediaBackend = "worker";
            } catch { return degrade("worker"); }
          }
          if (!raster && attempt?.failed === "worker") {
            ctx = canvas.getContext("2d", {willReadFrequently: true});
            if (ctx) raster = directRaster(ctx, displayed, report);
          }
          if (raster) {
            raster.render(frame);
            transferred = true;
            return;
          }
        }
        const began = performance.now();
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        ctx ??= canvas.getContext("2d");
        if (!ctx) throw Error("Canvas2D");
        if (kind === "image") ctx.clearRect(0, 0, width, height);
        ctx.drawImage(frame, 0, 0, width, height);
        displayed(ts, began);
      } catch (error) {
        if (gpu) degrade(gpu.backend);
        else report(error);
      } finally {
        if (!transferred) release(frame);
      }
    };
    const repaint = () => {
      if (inactive() || !sink.current) return;
      const frame = callbacks.current.current();
      if (frame) draw(frame);
    };
    const init = async () => {
      if (inactive()) return;
      if (start !== "2d") {
        try {
          gpu = await createMediaRenderer(canvas, {
            kind, start, denseWall: denseWall && !attempt, signal: abort.signal, onFailure: degrade,
            captureFrame() {
              const frame = callbacks.current.source === source && callbacks.current.current();
              return frame && "timestamp" in frame ? frame : undefined;
            },
            onRestored() {
              if (inactive()) return;
              delete state.mediaGpuMs;
              if (gpu?.software != null) state.mediaSoftware = String(gpu.software);
              else delete state.mediaSoftware;
              repaint();
            },
            onBudget: () => { budget = true; },
            onGpuTime: ms => { if (!inactive()) state.mediaGpuMs = ms.toFixed(3); },
          });
        } catch { return degrade(start); }
        if (inactive()) { gpu?.destroy(); gpu = null; return; }
        const fallback = softwareFallback(kind, preference, gpu?.software, wall);
        if (fallback) return degrade(fallback);
        if (gpu?.software != null) state.mediaSoftware = String(gpu.software);
        if (!gpu) state.mediaFallback = budget ? "budget" : "webgl2";
        else if (gpu.backend !== start && !gpu.nativeWall) state.mediaFallback = start;
      }
      if (!gpu) canvas.addEventListener("contextrestored", repaint, {signal:abort.signal});
      state.mediaBackend = gpu?.backend ?? "2d";
      stage.current = gpu?.stage;
      sink.current = draw;
      repaint();
    };
    // Strict Mode may immediately dispose the first mount.
    queueMicrotask(() => { void init().catch(report); });
    return () => {
      abort.abort();
      sink.current = undefined;
      stage.current = undefined;
      raster?.dispose();
      gpu?.destroy();
    };
  }, [canvasKey, id, start, attempt, preference, kind, wall, denseWall]);
  return {canvasRef, canvasKey, present, stage};
}
