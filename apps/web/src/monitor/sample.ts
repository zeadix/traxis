export type Reading = {
  kind: "scene3d" | "video" | "image" | "wall";
  panel: string;
  name?: string;
  camera?: string;
  source?: string;
  topic?: string;
  backend: string;
  fallback?: string;
  software: boolean;
  overlays: string[];
  waiting: boolean;
  decoder?: string;
  codec?: string;
  fps?: number;
  contentHz?: number;
  submitMs?: number;
  gpuMs?: number;
};

function metric(value?: string) {
  if (!value?.trim()) return;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

const surface = ".xv-scene, canvas[data-media-backend], img[data-media-backend]";
const placeholder = '[data-panel-type="scene3d"], [data-panel-type="video"], [data-panel-type="image"], [data-camera]';

// Keep rates local to the open monitor. A new source, backend or reset counter
// requires a new baseline, even when React reuses the same canvas.
export function createSampler() {
  let previous = new WeakMap<HTMLElement, { count: number; content?: number; time: number; key: string }>();
  return () => {
    const now = performance.now();
    const next: typeof previous = new WeakMap();
    const rows: Reading[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(surface + ", " + placeholder)) {
      if (!el.getClientRects().length) continue;
      if (!el.matches(surface) && [...el.querySelectorAll(surface)].some(node => node.getClientRects().length)) continue;
      const panel = el.closest<HTMLElement>("[data-panel-id]");
      const camera = el.closest<HTMLElement>("[data-camera]");
      const d = el.dataset;
      const scene = el.matches(".xv-scene") || panel?.dataset.panelType === "scene3d";
      const kind = scene ? "scene3d" : d.mediaKind === "video" || panel?.dataset.panelType === "video"
        ? "video" : camera && !d.mediaKind ? "wall" : "image";
      const track = el.closest<HTMLElement>("[data-xv-video]")?.dataset.xvVideo;
      const name = panel?.closest(".xv-mosaic-window")?.querySelector(".xv-panel-name")?.textContent?.trim();
      const topic = camera?.dataset.label || camera?.dataset.topic || panel?.dataset.panelTopic ||
        el.querySelector<HTMLSelectElement>("select[data-scene-channel]")?.selectedOptions[0]?.dataset.topic ||
        (el instanceof HTMLImageElement && el.alt) || (track && "#" + track) || undefined;
      const source = el.closest<HTMLElement>("[data-source-label]")?.dataset.sourceLabel;
      const backend = d.sceneBackend || d.mediaBackend || "pending";
      const count = metric(d.mediaFrames);
      const old = previous.get(el);
      const key = [source, topic, track, backend, d.mediaCodec].join("\n");
      const content = metric(d.mediaContentFrames);
      let fps: number | undefined, contentHz: number | undefined;
      if (count !== undefined && backend !== "pending") {
        if (old && key === old.key && count > 0 && count >= old.count && now > old.time) {
          fps = (count - old.count) * 1000 / (now - old.time);
          if (content !== undefined && old.content !== undefined && content >= old.content)
            contentHz = (content - old.content) * 1000 / (now - old.time);
        }
        next.set(el, { count, content, time: now, key });
      }
      const host = camera ?? el.closest(".xv-image-panel") ?? panel;
      const overlays = new Set<string>();
      for (const layer of host?.querySelectorAll<HTMLElement>("[data-overlay-backend]") ?? []) {
        if (layer.dataset.overlayBackend && layer.getClientRects().length) overlays.add(layer.dataset.overlayBackend);
      }
      const waiting = !scene && (!count || el instanceof HTMLImageElement && !el.getAttribute("src"));
      rows.push({
        kind, name, topic, source, backend, waiting, fps: waiting ? undefined : fps,
        contentHz: waiting ? undefined : contentHz,
        panel: panel?.dataset.panelId ?? "",
        camera: camera?.dataset.camera,
        overlays: [...overlays],
        fallback: d.mediaFallback,
        software: d.mediaSoftware === "true",
        decoder: d.mediaDecoder,
        codec: d.mediaCodec,
        submitMs: backend === "pending" || waiting ? undefined : metric(d.mediaSubmitMs),
        gpuMs: !waiting && (backend === "webgpu" || backend === "webgl2") ? metric(d.mediaGpuMs) : undefined,
      });
    }
    previous = next;
    return rows;
  };
}
