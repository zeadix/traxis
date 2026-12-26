import {samplingEnabled} from "./media.ts";

interface TimerBuffer {
  mapAsync(mode: number): Promise<void>;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}
export interface TimerDevice {
  features?: {has(feature: string): boolean};
  createQuerySet(desc: unknown): {destroy(): void};
  createBuffer(desc: {size: number; usage: number}): TimerBuffer;
}
export interface TimerEncoder {
  resolveQuerySet(set: unknown, first: number, count: number, target: unknown, offset: number): void;
  copyBufferToBuffer(src: unknown, start: number, dst: unknown, offset: number, bytes: number): void;
}

/** An optional WebGPU timestamp pair. Only one readback can be in flight.
 * The measurement is the render pass itself, excluding queue latency and uploads. */
export function gpuTimer(device: TimerDevice, report?: (ms: number) => void) {
  if (!report || !device.features?.has("timestamp-query")) return;
  let query: ReturnType<TimerDevice["createQuerySet"]> | undefined;
  let resolve: TimerBuffer | undefined;
  let read: TimerBuffer | undefined;
  let busy = false;
  let disposed = false;
  let next = 0;
  function dispose() {
    if (disposed) return;
    disposed = true;
    query?.destroy();
    resolve?.destroy();
    read?.destroy();
  }
  return {
    begin() {
      if (busy || disposed || !samplingEnabled()) return;
      const now = performance.now();
      if (now < next) return;
      next = now + 500;
      try {
        query ??= device.createQuerySet({type:"timestamp",count:2});
        resolve ??= device.createBuffer({size:16, usage:0x200 | 0x04}); // QUERY_RESOLVE | COPY_SRC
        read ??= device.createBuffer({size:16, usage:0x08 | 0x01}); // COPY_DST | MAP_READ
        return {querySet:query, beginningOfPassWriteIndex:0, endOfPassWriteIndex:1};
      } catch { dispose(); }
    },
    encode(encoder: TimerEncoder) {
      encoder.resolveQuerySet(query,0,2,resolve,0);
      encoder.copyBufferToBuffer(resolve,0,read,0,16);
    },
    async readback() {
      if (!read || disposed) return;
      busy = true;
      try {
        await read.mapAsync(1);
        if (disposed) return;
        const pair = new BigUint64Array(read.getMappedRange());
        const ns = Number(pair[1] - pair[0]);
        read.unmap();
        if (ns > 0 && samplingEnabled()) report(ns / 1e6);
      } catch {
        // Device loss or a driver that rejects optional queries is not a media failure.
        dispose();
      } finally { busy = false; }
    },
    dispose,
  };
}

/** Read asynchronously even when the displayed image is paused and no new
 * draw comes along. A disjoint clock invalidates its query, never report it. */
export function glTimer(gl: WebGL2RenderingContext, report?: (ms: number) => void) {
  if (!report) return;
  // Query the driver only when the monitor first requests a sample.
  let ext: {TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number} | null | undefined;
  let pending: WebGLQuery | null = null;
  let poll: ReturnType<typeof setTimeout> | undefined;
  let next = 0;
  let disposed = false;
  function release() {
    if (pending) gl.deleteQuery(pending);
    pending = null;
  }
  const read = () => {
    if (!pending || !ext) return;
    if (!samplingEnabled() || gl.isContextLost()) return release();
    if (!gl.getQueryParameter(pending, gl.QUERY_RESULT_AVAILABLE)) {
      if (performance.now() >= next) return release();
      poll = setTimeout(read, 32);
      return;
    }
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
    const ns = disjoint ? 0 : gl.getQueryParameter(pending, gl.QUERY_RESULT);
    release();
    if (Number.isFinite(ns) && ns > 0) report(ns / 1e6);
  };
  return {
    start() {
      if (pending || disposed || !samplingEnabled()) return false;
      if (ext === undefined) ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
      if (!ext) return false;
      const now = performance.now();
      if (now < next) return false;
      next = now + 500;
      pending = gl.createQuery();
      if (!pending) return false;
      gl.beginQuery(ext.TIME_ELAPSED_EXT, pending);
      return true;
    },
    stop() {
      if (!pending || !ext) return;
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      poll = setTimeout(read, 32);
    },
    dispose() {
      disposed = true;
      clearTimeout(poll);
      release();
    },
  };
}
