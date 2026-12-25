/** Count displayed frames separately from work submitted to a deferred surface. */
export function sceneDrawStats(canvas: HTMLCanvasElement) {
  // Model picker canvases are not frames presented by the playback surface.
  const host = canvas.hasAttribute("data-model-preview") ? null : canvas.closest<HTMLElement>(".xv-scene");
  const data = host?.dataset;
  if (data) {
    delete data.mediaGpuMs;
    delete data.mediaSubmitMs;
    data.mediaFrames = "0";
  }
  let frames = 0;
  return {
    presented() { if (data) data.mediaFrames = String(++frames); },
    submitted(start: number) {
      if (data) data.mediaSubmitMs = (performance.now() - start).toFixed(3);
    },
    gpu(ms: number) {
      if (data && canvas.isConnected) data.mediaGpuMs = ms.toFixed(3);
    },
  };
}
