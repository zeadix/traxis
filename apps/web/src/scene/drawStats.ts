import { contentCounter } from "../gpu/contentFrames.ts";

type Queue = { onSubmittedWorkDone?(): Promise<void> };
/** Separate draw calls from new data and completion. A completed WebGPU
 * queue is not a claim about the physical display's scanout. */
export function sceneDrawStats(canvas: HTMLCanvasElement) {
  const host = canvas.hasAttribute("data-model-preview") ? null : canvas.closest<HTMLElement>(".xv-scene");
  const data = host?.dataset;
  const content = data && contentCounter(data);
  if (data) {
    delete data.mediaGpuMs;
    delete data.mediaSubmitMs;
    delete data.mediaQueueMs;
    data.mediaFrames = data.mediaSubmissions = "0";
  }
  let frames = 0, submits = 0, retired = false;
  let pending: string | undefined;
  function presented(key = pending) {
    if (!data || retired) return;
    data.mediaFrames = String(++frames);
    content?.(key);
  }
  return {
    presented,
    submitted(start: number, key?: string, queue?: Queue) {
      if (!data || retired) return;
      data.mediaSubmissions = String(++submits);
      const sent = performance.now();
      data.mediaSubmitMs = (sent - start).toFixed(3);
      pending = key;
      if (!queue) return;
      if (!queue.onSubmittedWorkDone) return presented();
      // Observe completion asynchronously. Hold only the immutable input key,
      // never the frame's geometry, point data or GPU buffers.
      void queue.onSubmittedWorkDone().then(() => {
        if (retired || !canvas.isConnected) return;
        data.mediaQueueMs = (performance.now() - sent).toFixed(3);
        presented(key);
      }, () => { /* Device loss is handled by the renderer. */ });
    },
    gpu(ms: number) {
      if (data && !retired && canvas.isConnected) data.mediaGpuMs = ms.toFixed(3);
    },
    dispose() { retired = true; },
  };
}
