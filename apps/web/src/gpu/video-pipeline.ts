/**
 * Shared WebGPU device for scenes and media. Each media canvas keeps its last
 * texture for paused exports. The player owns VideoFrame and ImageBitmap lifetimes.
 */
import {createMediaGL} from "./media-gl.ts";
import {dimensions, preferWallGL, softwareAdapter, type MediaBackend, type MediaOptions, type MediaPixels,
  type MediaRenderer, type MediaSurface} from "./media.ts";
import {gpuTimer, type TimerDevice, type TimerEncoder} from "./media-timer.ts";
export type {MediaBackend, MediaOptions, MediaPixels, MediaRenderer} from "./media.ts";

// Minimal WebGPU interfaces used by media and shared device initialization.
interface GPUAdapterLike {
  info?: {vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean};
  isFallbackAdapter?: boolean;
  features?: {has(feature: string): boolean};
  requestDevice(options?: {requiredFeatures: string[]}): Promise<GPUDeviceLike>;
}
interface GPUDeviceLike extends TimerDevice {
  limits?: {maxTextureDimension2D: number};
  createShaderModule(desc: {code: string}): unknown;
  createRenderPipeline(desc: unknown): GPURenderPipelineLike;
  createRenderPipelineAsync?(desc: unknown): Promise<GPURenderPipelineLike>;
  createBindGroup(desc: unknown): unknown;
  createTexture(desc: unknown): GPUTextureLike;
  importExternalTexture?(desc: {source: VideoFrame}): unknown;
  createCommandEncoder(): TimerEncoder & {
    beginRenderPass(desc: unknown): {
      setPipeline(p: unknown): void;
      setBindGroup(i: number, b: unknown): void;
      draw(n: number): void;
      end(): void;
    };
    finish(): unknown;
  };
  pushErrorScope(filter: string): void;
  popErrorScope(): Promise<unknown>;
  queue: {
    copyExternalImageToTexture(
      src: { source: MediaPixels },
      dst: { texture: GPUTextureLike; premultipliedAlpha: boolean },
      size: { width: number; height: number },
    ): void;
    submit(cmd: unknown): void;
  };
  destroy(): void;
  lost: Promise<{message: string; reason?: string}>;
}
interface GPUTextureLike {
  destroy(): void;
  createView(): unknown;
}
interface GPURenderPipelineLike {
  getBindGroupLayout(i: number): unknown;
}
interface GPUCanvasContextLike {
  configure(desc: {device: GPUDeviceLike; format: string; alphaMode: string}): void;
  unconfigure(): void;
  getCurrentTexture(): {createView(): unknown};
}
declare global {
  interface Navigator {
    gpu?: {
      requestAdapter(): Promise<GPUAdapterLike | null>;
      getPreferredCanvasFormat(): string;
    };
  }
  interface HTMLCanvasElement {
    getContext(contextId: "webgpu"): GPUCanvasContextLike | null;
  }
}

// i18n-ignore：着色器源码里的注释，不翻译
const VERTEX_WGSL = /* wgsl */ `
struct VsOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
}

@vertex
fn vs(@builtin(vertex_index) vi : u32) -> VsOut {
  // 标准全屏三角形（无顶点缓冲）：覆盖 [-1, 1] x [-1, 1]，UV Y 翻转
  var pos = array<vec2<f32>, 3>(
      vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  var out : VsOut;
  let clip = pos[vi];
  out.pos = vec4<f32>(clip, 0.0, 1.0);
  out.uv = clip * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5, 0.5);
  return out;
}

`;

const BLIT_WGSL = VERTEX_WGSL + `
@group(0) @binding(0) var tex : texture_2d<f32>;

@fragment
fn fs(in : VsOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(tex));
  let coord = clamp(vec2<i32>(in.uv * vec2<f32>(dims)), vec2<i32>(0), dims - vec2<i32>(1));
  return textureLoad(tex, coord, 0);
}
`;

// Let the implementation sample decoded YUV planes directly where supported.
// Coordinates stay in the original display resolution, including paused captures.
const VIDEO_WGSL = VERTEX_WGSL + `
@group(0) @binding(0) var tex : texture_external;
@fragment
fn fs(in : VsOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(tex));
  let coord = clamp(vec2<i32>(in.uv * vec2<f32>(dims)), vec2<i32>(0), dims - vec2<i32>(1));
  return textureLoad(tex, coord);
}
`;

/** 共享 GPU device 单例（device 是昂贵共享资源；多面板复用一个）。 */
let sharedDevice: GPUDeviceLike | null = null;
let sharedDevicePromise: Promise<GPUDeviceLike | null> | null = null;
/** device 丢失的订阅（useGpuLossRedraw 用它让画完就不管的 2D 画布重画）。 */
type LossListener = (unexpected: boolean) => void;
const lossListeners = new Set<LossListener>();
let lastReset = -Infinity;

/** 订阅共享 device 丢失；返回退订函数。 */
export function onSharedDeviceLost(listener: LossListener): () => void {
  lossListeners.add(listener);
  return () => {
    lossListeners.delete(listener);
  };
}

const softwareDevices = new WeakMap<object, boolean | undefined>();
const nativeWallDevices = new WeakSet<object>();

export function isSoftwareDevice(device: object): boolean | undefined {
  return softwareDevices.get(device);
}

async function requestDevice(): Promise<GPUDeviceLike | null> {
  const gpu = navigator.gpu;
  const adapter = await gpu?.requestAdapter();
  if (!gpu || !adapter) return null;
  let selected = adapter;
  let device: GPUDeviceLike;
  if (adapter.features?.has("timestamp-query")) {
    try { device = await adapter.requestDevice({requiredFeatures:["timestamp-query"]}); }
    catch {
      // A failed optional feature must not disable rendering. Adapters are single use.
      const retry = await gpu.requestAdapter();
      if (!retry) return null;
      selected = retry;
      device = await retry.requestDevice();
    }
  } else device = await adapter.requestDevice();
  const info = selected.info;
  softwareDevices.set(device,softwareAdapter(
    [info?.vendor,info?.description,info?.architecture].join(" "),
    info?.isFallbackAdapter ?? selected.isFallbackAdapter,
  ));
  if (isSoftwareDevice(device) === false && preferWallGL(navigator.userAgent, info?.vendor))
    nativeWallDevices.add(device);
  sharedDevice = device;
  device.lost.then(info => {
    if (sharedDevice !== device) return;
    const unexpected = info?.reason !== "destroyed";
    // Repeated GPU-process resets can also invalidate unrelated GL and video
    // surfaces. Do not let each newly opened panel restart that loop.
    const now = performance.now();
    const unstable = unexpected && now - lastReset < 10000;
    if (unexpected) lastReset = now;
    sharedDevice = null;
    sharedDevicePromise = unstable ? Promise.resolve(null) : null;
    for (const listener of [...lossListeners]) listener(unexpected);
  });
  return device;
}

export function getSharedDevice(): Promise<GPUDeviceLike | null> {
  // Cache a negative capability check as well, especially on multi-camera layouts.
  return sharedDevicePromise ??= requestDevice().catch(() => null);
}

interface BlitPipeline {
  pipeline: GPURenderPipelineLike;
  layout: unknown;
}
const pipelines = new WeakMap<GPUDeviceLike, Promise<BlitPipeline>>();
const externalPipelines = new WeakMap<GPUDeviceLike, Promise<BlitPipeline>>();
async function pipelineFor(device: GPUDeviceLike, format: string, external = false) {
  const cache = external ? externalPipelines : pipelines;
  let pipeline = cache.get(device);
  if (!pipeline) {
    const module = device.createShaderModule({code:external ? VIDEO_WGSL : BLIT_WGSL});
    const descriptor = {
      layout:"auto",
      vertex:{module,entryPoint:"vs"},
      fragment:{module,entryPoint:"fs",targets:[{format}]},
      primitive:{topology:"triangle-list"},
    };
    const built = device.createRenderPipelineAsync?.(descriptor) ?? Promise.resolve(device.createRenderPipeline(descriptor));
    // A new external texture needs a new bind group, but all cameras on
    // this device can reuse the same layout throughout the stream.
    pipeline = built.then(pipeline => ({pipeline, layout:pipeline.getBindGroupLayout(0)}));
    cache.set(device,pipeline);
  }
  return pipeline;
}

async function createMediaGPU(
  canvas: HTMLCanvasElement, options: MediaOptions, fail: () => void,
): Promise<MediaSurface | null> {
  const first = await getSharedDevice();
  if (!first || options.signal?.aborted) return null;
  const format = navigator.gpu!.getPreferredCanvasFormat();
  // Compile before binding the canvas. GL can still use it after a failed probe.
  const compile = (target: GPUDeviceLike) => Promise.all([
    pipelineFor(target,format),
    options.kind === "video" && target.importExternalTexture && isSoftwareDevice(target) === false
      ? pipelineFor(target,format,true).catch(() => undefined) : undefined,
  ]);
  let [upload, external] = await compile(first);
  let heldVideo: VideoFrame | undefined;
  if (options.signal?.aborted || first !== sharedDevice) return null;
  const context = canvas.getContext("webgpu");
  if (!context) return null;
  const ctx = context;
  const image = options.kind === "image";
  let device = first;
  let texture: GPUTextureLike | undefined;
  let group: unknown;
  let timer: ReturnType<typeof gpuTimer>;
  let width = 0, height = 0, released = false, rebuilding = false, restored = false;

  function clear() {
    timer?.dispose();
    texture?.destroy();
    texture = undefined;
    heldVideo?.close();
    heldVideo = undefined;
    group = undefined;
    width = height = 0;
  }

  function configure() {
    ctx.configure({device, format, alphaMode:image ? "premultiplied" : "opaque"});
    timer = gpuTimer(device, options.onGpuTime);
  }

  async function restore() {
    if (released || rebuilding || device === sharedDevice) return;
    // Match the scene renderer: recover once, then move down a tier instead
    // of recreating devices indefinitely on an unstable driver.
    if (restored) return fail();
    rebuilding = true;
    clear();
    try {
      const replacement = await getSharedDevice();
      if (released) return;
      if (!replacement) return fail();
      [upload, external] = await compile(replacement);
      if (released) return;
      if (replacement !== sharedDevice) return fail();
      device = replacement;
      configure();
      rebuilding = false;
      restored = true;
      options.onRestored?.();
    } catch { if (!released) fail(); }
  }
  const unsubscribe = onSharedDeviceLost(restore);
  function dispose() {
    if (released) return;
    released = true;
    unsubscribe();
    clear();
    ctx.unconfigure();
  }

  function blit(sample: boolean) {
    if (!group || released || rebuilding) return;
    const encoder = device.createCommandEncoder();
    const timestampWrites = sample ? timer?.begin() : undefined;
    const pass = encoder.beginRenderPass({
      colorAttachments:[{
        view:ctx.getCurrentTexture().createView(),
        clearValue:{r:0,g:0,b:0,a:image ? 0 : 1}, loadOp:"clear", storeOp:"store",
      }],
      timestampWrites,
    });
    pass.setPipeline((heldVideo ? external! : upload).pipeline);
    pass.setBindGroup(0,group);
    pass.draw(3);
    pass.end();
    if (timestampWrites) timer?.encode(encoder);
    device.queue.submit([encoder.finish()]);
    if (timestampWrites) void timer?.readback();
  }

  try { configure(); }
  catch {
    dispose();
    fail();
    return null;
  }
  return {
    get software() { return isSoftwareDevice(device); },
    dispose,
    redraw() { blit(false); },
    draw(source,w,h) {
      if (rebuilding) return false;
      const limit = device.limits?.maxTextureDimension2D ?? Infinity;
      if (w > limit || h > limit) throw Error("Media texture too large");
      const resize = w !== width || h !== height;
      // Scope allocation errors to the owning canvas. A global uncaptured-error
      // listener per camera would incorrectly invalidate every sibling view.
      if (resize) {
        device.pushErrorScope("validation");
        device.pushErrorScope("out-of-memory");
      }
      try {
        if (resize) {
          if (canvas.width !== w) canvas.width = w;
          if (canvas.height !== h) canvas.height = h;
          width = w;
          height = h;
          texture?.destroy();
          texture = undefined;
        }
        if (external && "timestamp" in source) {
          const retained = source.clone();
          try {
            const resource = device.importExternalTexture!({source:retained});
            group = device.createBindGroup({
              layout:external.layout, entries:[{binding:0,resource}],
            });
          } catch {
            // Unsupported source format can still use the upload path.
            retained.close();
            external = undefined;
          }
          if (external) {
            texture?.destroy();
            texture = undefined;
            heldVideo?.close();
            heldVideo = retained;
            blit(true);
            return true;
          }
        }
        if (heldVideo) {
          heldVideo.close();
          heldVideo = undefined;
        }
        if (!texture) {
          texture = device.createTexture({
            size:{width,height}, format:"rgba8unorm",
            usage:0x10 | 0x04 | 0x02, // RENDER_ATTACHMENT | TEXTURE_BINDING | COPY_DST
          });
          group = device.createBindGroup({
            layout:upload.layout,
            entries:[{binding:0,resource:texture.createView()}],
          });
        }
        device.queue.copyExternalImageToTexture({source},{texture:texture!,premultipliedAlpha:image},{width,height});
        blit(true);
        return true;
      } finally {
        if (resize) {
          const owner = device;
          const check = (err: unknown) => { if (err && owner === sharedDevice && !released) fail(); };
          void device.popErrorScope().then(check,check);
          void device.popErrorScope().then(check,check);
        }
      }
    },
  };
}

const captures = new WeakMap<HTMLCanvasElement, () => void>();

/** Refresh from the last uploaded texture before drawImage(), captureStream()
 * or toBlob(). No readback or per-frame extra copy during ordinary playback. */
export function prepareMediaCapture(source: HTMLCanvasElement | HTMLImageElement) {
  captures.get(source as HTMLCanvasElement)?.();
}

// A grid of cameras mounts in one React commit. Let the frame worker
// start its reads before synchronous GL context creation occupies the main
// thread. Only share the scheduling turn, never a context or a VideoFrame.
let glStart: Promise<void> | undefined;
function scheduleVideoGL() {
  return glStart ??= new Promise<void>(resolve => setTimeout(() => {
    glStart = undefined;
    resolve();
  }, 0));
}

/** A null result without onFailure means no context was acquired. In that case
 * the caller can still attach Canvas2D or an offscreen worker to the same canvas. */
export async function createMediaRenderer(canvas: HTMLCanvasElement, options: MediaOptions): Promise<MediaRenderer | null> {
  const {signal} = options;
  if (signal?.aborted) return null;
  let backend: MediaBackend = options.start ?? "webgpu";
  let surface: MediaSurface | null = null;
  let disposed = false;
  function destroy() {
    if (disposed) return;
    disposed = true;
    signal?.removeEventListener("abort",destroy);
    if (captures.get(canvas) === capture) captures.delete(canvas);
    surface?.dispose();
  }
  function fail() {
    if (disposed || signal?.aborted) return;
    destroy();
    options.onFailure?.(backend);
  }
  function capture() {
    if (disposed) return;
    try { surface?.redraw(); } catch { fail(); }
  }

  // Only claim a GL canvas when the native path is available. If GL is
  // unavailable or the shared context budget is full, keep using WebGPU.
  let triedGL = false;
  if (options.denseWall && options.kind === "video" && backend === "webgpu") {
    const device = await getSharedDevice();
    if (signal?.aborted) return null;
    if (device && nativeWallDevices.has(device)) {
      await scheduleVideoGL();
      if (signal?.aborted) return null;
      triedGL = true;
      backend = "webgl2";
      surface = createMediaGL(canvas,options,fail,true);
      if (disposed || signal?.aborted) {
        surface?.dispose();
        return null;
      }
      if (!surface) backend = "webgpu";
    }
  }
  if (backend === "webgpu") {
    try { surface = await createMediaGPU(canvas,options,fail); }
    catch { /* A rejected probe or shader compilation leaves the canvas unclaimed. */ }
    if (disposed || signal?.aborted) {
      surface?.dispose();
      return null;
    }
  }
  if (!surface && !triedGL) {
    backend = "webgl2";
    if (options.kind === "video") {
      await scheduleVideoGL();
      if (signal?.aborted) return null;
    }
    surface = createMediaGL(canvas,options,fail);
    if (disposed || signal?.aborted) {
      surface?.dispose();
      return null;
    }
  }
  if (!surface) return null;
  captures.set(canvas,capture);
  signal?.addEventListener("abort",destroy,{once:true});
  return {
    backend,
    nativeWall: triedGL && backend === "webgl2",
    get software() { return surface?.software; },
    stage:surface.stage,
    render(source, origin) {
      if (disposed) return false;
      const [width,height] = dimensions(source);
      if (!width || !height) return false;
      try { return surface!.draw(source,width,height,origin); }
      catch { fail(); return false; }
    },
    destroy,
  };
}

/** WebGPU 可用性快速探测（页面加载时显示渲染后端标签用）。 */
export async function gpuAvailable(): Promise<boolean> {
  if (!navigator.gpu) return false;
  try {
    return !!(await navigator.gpu.requestAdapter());
  } catch {
    return false;
  }
}
