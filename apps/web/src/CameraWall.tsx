import {noteMediaContent, updateReadout} from "./gpu/contentFrames";
import StreamTiming from "./showcase/StreamTiming";
import {PluginSurface} from "./extensions/PluginSurface";
import {contributions, extVersion, subscribeExt} from "./extensions/manager";
import {prepareMediaCapture} from "./gpu/video-pipeline";
import {mediaPreference} from "./gpu/useMediaSurface";
import {trackCapture} from "./updateTasks";
import { ensurePacksForChannels } from "./loader";
import { readImage, ImageSwap } from "./imageFetch";
import type { DataSource } from "./datasource";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { VideoPanel } from "./VideoPanel";
import { ImagePanel } from "./ImagePanel";
import { createFrameSource, type FrameSource } from "./frame-source";
import { cameraPreviews } from "./loader";
import { isSparseEnabled, isolateRanges } from "./sparsePack";
import type { XvpPackage } from "./wasm";
import type { VideoEntry } from "./Workspace";
import { cameraName, cameraTopic, CameraPicker, matchingCameras } from "./panels/WallSettings";
import { WallProjection } from "./ProjectionLayer";
import { cameraLayers, toggleWallLayers, changeRow, pixelScale, readWall, sourceOf, swapRows, visibleWall, wallGrid, wallQuality,
  type CameraCatalog, type WallPlan } from "./panels/wallPlan";
import { download, downloadCsv, type ReviewProps } from "./review";
import { Button } from "./ui/Button";
import { toast } from "./ui/Toast";
import { getLocale, subscribeLang, t } from "./i18n";
import { getPlayheadValue, subscribePlayhead, seekGeneration } from "./playheadStore";
type PixelSource = HTMLCanvasElement | HTMLImageElement;
const width = (el: PixelSource) => (el instanceof HTMLImageElement ? el.naturalWidth : el.width);
const height = (el: PixelSource) => (el instanceof HTMLImageElement ? el.naturalHeight : el.height);
function mediaScale(el: PixelSource, rect: DOMRect) {
  const zoom = el.clientWidth ? rect.width / el.clientWidth : 1;
  return pixelScale(getComputedStyle(el).objectFit,rect.width/zoom,rect.height/zoom,width(el),height(el))*zoom;
}
function paint(root: HTMLElement, canvas: HTMLCanvasElement) {
  const frame = root.getBoundingClientRect(),
    ctx = canvas.getContext("2d");
  if (!ctx || !frame.width || !frame.height) return;
  const fullHeight = Math.max(frame.height,root.scrollHeight);
  const scale = Math.min(canvas.width / frame.width, canvas.height / fullHeight);
  ctx.resetTransform();
  ctx.fillStyle = getComputedStyle(root).backgroundColor;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(
    scale,
    0,
    0,
    scale,
    (canvas.width - frame.width * scale) / 2,
    (canvas.height - fullHeight * scale) / 2 + root.scrollTop * scale,
  );
  for (const cell of root.querySelectorAll<HTMLElement>("[data-camera]")) {
    const source = cell.querySelector<PixelSource>("[data-media-kind]");
    if (!source?.dataset.ptsUs || source.hidden || !width(source) || !height(source)) continue;
    const r = cell.getBoundingClientRect(),
      v = source.getBoundingClientRect(),
      s = mediaScale(source,v);
    const x = r.x - frame.x,
      y = r.y - frame.y,
      w = width(source) * s,
      h = height(source) * s;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, r.width, r.height);
    ctx.clip();
    const left=v.x-frame.x+(v.width-w)/2, top=v.y-frame.y+(v.height-h)/2;
    prepareMediaCapture(source);
    ctx.drawImage(source,left,top,w,h);
    const layer = cell.querySelector<HTMLCanvasElement>("canvas.xv-wireframes");
    if (layer?.width && layer.height) ctx.drawImage(layer,left,top,w,h);
    const overlay=cell.querySelector<SVGSVGElement>("svg.xv-wireframes");
    const view=overlay?.viewBox.baseVal;
    if (overlay && view?.width && view.height) {
      ctx.save();
      ctx.translate(left,top);
      ctx.scale(w/view.width,h/view.height);
      ctx.beginPath(); ctx.rect(0,0,view.width,view.height); ctx.clip();
      ctx.lineWidth=2;
      for (const line of overlay.querySelectorAll("line")) {
        ctx.beginPath();
        ctx.moveTo(line.x1.baseVal.value,line.y1.baseVal.value);
        ctx.lineTo(line.x2.baseVal.value,line.y2.baseVal.value);
        ctx.strokeStyle=line.getAttribute("stroke")!;
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.fillStyle = getComputedStyle(root).backgroundColor;
    ctx.fillRect(x, y, r.width, 20);
    ctx.fillStyle = getComputedStyle(root).color;
    ctx.font = "12px monospace";
    const title = cell.querySelector<HTMLElement>(".xv-camera-title")?.innerText.replaceAll("\n"," · ") ?? "";
    ctx.fillText(title, x + 4, y + 14, r.width - 8);
    ctx.restore();
  }
}
// Thumbnails avoid creating an ImagePanel, ResizeObserver and annotation tree
// per source. Focused views and live transport retain the full media pipeline.
const Preview = memo(
  function Preview({ ds, id, timeNs, playing }: { ds: DataSource; id: number; timeNs?: number; playing:boolean }) {
    useSyncExternalStore(subscribeLang, getLocale);
    const img = useRef<HTMLImageElement>(null);
    const stampRef = useRef(-1);
    const generationRef = useRef(-1);
    const [swap] = useState(() => new ImageSwap());
    const [ready, retry] = useState(0);
    useEffect(() => {
      let disposed = false;
      if (!ds.block_lazy)
        void ensurePacksForChannels(ds, ds.baseUrl, [id]).then(({ loadedPacks }) => {
          if (!disposed && loadedPacks.length) retry((n) => n + 1);
        });
      return () => {
        disposed = true;
        swap.clear();
        stampRef.current = -1;
      };
    }, [id, ds.baseUrl, swap]);
    useEffect(() => {
      const element = img.current;
      if (!element) return;
      const clear = () => {
        swap.clear();
        stampRef.current = -1;
        element.removeAttribute("src");
        delete element.dataset.ptsUs;
        delete element.dataset.logNs;
        delete element.dataset.frameId;
      };
      const draw = (target: number) => {
        try {
          const stamp = ds.latest_log_time?.(id, target) ?? target;
          const epoch = seekGeneration();
          if (stamp >= 0 && stamp === stampRef.current && generationRef.current === epoch) return;
          // The shared index clamps early queries to the first frame. Keep
          // the previous image until the new window's first frame is due.
          if (stamp < 0 || stamp > target) {
            const previous = stampRef.current;
            if (ds.continuousWindow && previous >= 0 && previous <= target) return;
            return clear();
          }
          swap.show(readImage(ds, id, target), (url, info) => {
            element.src = url;
            element.dataset.mediaCodec = info.format;
            element.dataset.logNs = String(info.t);
            element.dataset.frameId = info.frameId || "";
            element.dataset.ptsUs = String(info.t / 1000);
          }, clear, playing ? {source:ds, tick:target} : undefined);
          generationRef.current = epoch;
          stampRef.current = stamp;
        } catch {
          if (!ds.block_lazy || ds.latest_log_time?.(id, target) === -1) clear();
        }
      };
      // Indexed recordings are already resident. Read their cheap timestamp
      // index on the display clock, decoding only when the sample changes.
      draw(timeNs ?? getPlayheadValue());
      if (timeNs === undefined) return subscribePlayhead(draw);
    }, [timeNs, id, ds, ready, swap, playing]);
    return <img ref={img} data-media-kind="image" data-media-backend="native" data-media-decoder="native"
      onLoad={({currentTarget: el}) => { el.dataset.mediaFrames = String(Number(el.dataset.mediaFrames ?? 0) + 1); noteMediaContent(el); }}
      alt={t("panel.waitFirstFrame")} draggable={false} />;
  },
  (old, next) => old.id === next.id && old.ds === next.ds && old.timeNs === next.timeNs && old.playing === next.playing,
);
import {frameTimeUs,offsetMs,spreadMs} from "./frameTiming";
function CameraSync({ root, running }: { root: { current: HTMLDivElement | null }; running:{current:boolean} }) {
  const status = useRef<HTMLOutputElement>(null);
  const history = useRef<{ at: number; rows: (string | number | null)[][] }[]>([]);
  useEffect(() => {
    const start = performance.now();
    function sample() {
      if (!root.current || !status.current) return;
      const time = performance.now(),
        at = Math.round(time - start),
        head = getPlayheadValue();
      const rows: (string | number | null)[][] = [];
      let earliest = Infinity,
        latest = -Infinity,
        slow = "",
        valid = 0;
      for (const cell of root.current.querySelectorAll<HTMLElement>("[data-camera]")) {
        const el = cell.querySelector<PixelSource>("[data-media-kind]");
        const label = cell.dataset.label ?? "";
        const us = frameTimeUs(el);
        const ready = Number.isFinite(us);
        if (ready) {
          valid++;
          if (us < earliest) {
            earliest = us;
            slow = label;
          }
          latest = Math.max(latest, us);
        }
        rows.push([
          at,
          cell.dataset.camera ?? "",
          label,
          head,
          ready ? us : null,
          ready ? +offsetMs(us,head).toFixed(3) : null,
          ready && running.current ? (cell.querySelector("small")?.dataset.rate ?? null) : null,
        ]);
      }
      const spread = spreadMs(earliest,latest,valid);
      status.current.textContent =
        t(running.current?"ux.playing":"ux.paused")+" · "+valid +
        "/" +
        rows.length +
        " · Δ " +
        (spread === null ? "—" : spread.toFixed(1) + " ms") +
        (spread ? " · " + slow : "");
      const buffer = history.current;
      while (buffer.length && buffer[0].at < at - 30000) buffer.shift();
      buffer.push({ at, rows });
    }
    sample();
    const timer = setInterval(sample, 250);
    return () => clearInterval(timer);
  }, [root,running]);
  return (
    <div className="xv-lab-bar" data-camera-sync>
      <output ref={status} title={t("lab.syncHint")} />
      <Button
        size="sm"
        onClick={() =>
          downloadCsv("camera-sync", [
            ["elapsed_ms", "id", "camera", "playhead_ns", "frame_us", "offset_ms", "updates_hz"],
            ...history.current.flatMap((b) => b.rows),
          ])
        }
      >
        {t("lab.syncCsv")}
      </Button>
    </div>
  );
}
type WallProps = ReviewProps & {
  pkg: XvpPackage;
  source: FrameSource | null;
  entries: VideoEntry[];
  wallCatalog: CameraCatalog;
  playing: boolean;
  deferHistory: boolean;
};

export function CameraWall(props: WallProps) {
  const {win,wallCatalog,playing,source} = props;
  const plan = useMemo(()=>readWall(win,wallCatalog),[win,wallCatalog]);
  const change = useRef(props.set);
  useLayoutEffect(() => { change.current = props.set; }, [props.set]);
  const set = useCallback<ReviewProps["set"]>((key,value) => change.current(key,value), []);
  useSyncExternalStore(subscribeExt,extVersion);
  const clockDriven = playing && !!source && wallQuality(win) === "original" &&
    !contributions("imageOverlays").length && plan.rows.every(row => sourceOf(row,wallCatalog)?.track != null);
  return <WallView {...props} plan={plan} set={set} clockDriven={clockDriven}/>;
}

type ViewProps = WallProps & {plan: WallPlan; clockDriven: boolean};
// Original video producers already subscribe to the exact playhead. Keep
// their controls mounted without reconciling every cell on sensor updates.
// Paused seeks, preview switches, images and timed plugins need exact props.
const WallView = memo(CameraWallView, (a:ViewProps,b:ViewProps) =>
  a.clockDriven && b.clockDriven && a.plan === b.plan && a.win === b.win &&
  a.wallCatalog === b.wallCatalog && a.channels === b.channels && a.ds === b.ds &&
  a.pkg === b.pkg && a.source === b.source && a.deferHistory === b.deferHistory &&
  a.linkedObject === b.linkedObject && a.onLinkObject === b.onLinkObject && a.set === b.set &&
  a.entries.length === b.entries.length && a.entries.every((entry,i) =>
    entry.trackId === b.entries[i].trackId && (entry.frameIndex >= 0) === (b.entries[i].frameIndex >= 0)));

function CameraWallView({
  plan,
  pkg,
  source,
  entries,
  wallCatalog,
  deferHistory,
  playing,
  channels,
  ds,
  timeNs,
  win,
  set,
  linkedObject,
  onLinkObject,
}: ViewProps) {
  useSyncExternalStore(subscribeLang, getLocale);
  const root = useRef<HTMLDivElement>(null),
    probe = useRef<HTMLOutputElement>(null);
  const [zoom, setZoom] = useState(1),
    [recording, record] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const pixel = useRef<CanvasRenderingContext2D | null>(null);
  const running = useRef(playing);
  running.current = playing;
  const [available, setAvailable] = useState(false);
  const [choose, toggle] = useState(false);
  const [cameraQuery, searchCameras] = useState("");
  const [sync, showSync] = useState(false);
  const save = (next: WallPlan) => set("wallPlan",next);
  const {primary,solo,rows:all} = plan;
  const {list,focus} = visibleWall(plan);
  const projected = all.length>0 && all.every(row=>cameraLayers(plan,row).enabled);
  const matches = choose ? matchingCameras(all,cameraQuery) : [];
  const display = win.settings ?? {};
  const fit = display.fit === "none" || display.fit === "cover" ? display.fit : "contain";
  const quality = wallQuality(win);
  const denseVideo = list.length >= 6 && list.filter(row => sourceOf(row,wallCatalog)?.track != null).length >= 6;
  const openPreview = cameraPreviews.get(pkg);
  const [warming, setWarming] = useState<FrameSource | null>(null);
  const keepPreview = warming !== null && warming === source && playing && quality === "original";
  const auto = !!openPreview && isSparseEnabled() && (quality !== "original" || keepPreview) &&
    list.some(row=>sourceOf(row,wallCatalog)?.track != null);
  const useGrid = auto && list.length > 1;
  const [layer, setLayer] = useState<{ parent: XvpPackage; pkg: XvpPackage; source: FrameSource } | null>(null);
  const [failed, fail] = useState(false);
  const [avcOnly, setAvcOnly] = useState(false);
  const previewError = useCallback(() => fail(true), []);
  const originalError = useCallback((reason: string) => {
    if (/HEVC/i.test(reason)) setAvcOnly(true);
  }, []);
  useEffect(() => {
    setLayer(null);
    fail(false);
    setAvcOnly(false);
    if (!auto || !openPreview) return;
    let dead = false;
    let release: (() => void) | undefined;
    let fs: FrameSource | undefined;
    const timeout = setTimeout(() => {
      dead = true;
      release?.();
      fail(true);
    }, 12000);
    void openPreview()
      .then(async (preview) => {
        if (dead) return;
        release = isolateRanges(preview.pkg, preview.info.url);
        fs = await createFrameSource(preview.pkg, preview.info.url, preview.info, preview, true);
        if (dead) fs.dispose?.();
        else setLayer({ parent: pkg, pkg: preview.pkg, source: fs });
      })
      .catch(() => {
        if (!dead) fail(true);
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      dead = true;
      clearTimeout(timeout);
      fs?.dispose?.();
      release?.();
    };
  }, [auto, openPreview, pkg]);
  const preview = auto && layer?.parent === pkg && !failed ? layer : null;
  // Keep the preview clock running while the explicitly requested original
  // reads its first GOP. The actual switch always uses the latest playhead.
  // Never warm hidden tracks, seek the worker, or wait indefinitely on I/O.
  const warmIds = keepPreview ? [...new Set(list.map(row => sourceOf(row,wallCatalog)?.track)
    .filter((id): id is number => id != null))].join(",") : "";
  useEffect(() => {
    if (!warming) return;
    if (!keepPreview || !preview || !warmIds || !warming.warmVideo) {
      setWarming(null);
      return;
    }
    let current = true;
    const done = () => { if (current) setWarming(null); };
    const timeout = setTimeout(done, 1500);
    const frames = JSON.parse(pkg.seek_video(getPlayheadValue())) as Record<number, number>;
    const targets = warmIds.split(",").map(id => frames[Number(id)]).filter(i => i >= 0);
    void Promise.allSettled(targets.map(i => warming.warmVideo!(i))).then(done);
    return () => { current = false; clearTimeout(timeout); };
  }, [warming, keepPreview, preview, warmIds, pkg]);
  const {cols,rows,filmstrip,overflow} = wallGrid({...display,grid:plan.grid},list.length,!!focus && list.length>1,primary);
  useEffect(() => {
    const state = new WeakMap<PixelSource, { at: number; n: number; pts: number }>();
    const checkAvailable = () => setAvailable(!!root.current?.querySelector("[data-media-kind][data-pts-us]:not([hidden])"));
    checkAvailable();
    const watcher = new MutationObserver((records) => {
      let changed=false;
      for (const record of records) {
        if (record.type==="childList") {
          if (record.target instanceof SVGElement) continue;
          if ([...record.addedNodes,...record.removedNodes].some(node=>node instanceof HTMLElement &&
              (node.matches("[data-media-kind]") || node.querySelector("[data-media-kind]")))) changed=true;
          continue;
        }
        if (record.oldValue==null || record.attributeName==="hidden" || !(record.target as Element).hasAttribute("data-pts-us")) changed=true;
        const el = record.target as PixelSource,
          pts = Number(el.dataset.ptsUs);
        if (!Number.isFinite(pts)) continue;
        const v = state.get(el) ?? { at: performance.now(), n: 0, pts: NaN };
        if (pts !== v.pts) {
          v.pts = pts;
          v.n++;
        }
        state.set(el, v);
      }
      if (changed) checkAvailable();
    });
    if (root.current)
      watcher.observe(root.current, { subtree:true, childList:true, attributes:true, attributeOldValue:true, attributeFilter:["data-pts-us","hidden"] });
    const timer = setInterval(() => {
      for (const cell of root.current?.querySelectorAll("[data-camera]") ?? []) {
        const el = cell.querySelector<PixelSource>("[data-media-kind]"),
          text = cell.querySelector("small");
        if (!text) continue;
        if (!el) {
          for (const field of text.children) updateReadout(field,"");
          delete text.dataset.rate; delete text.dataset.late; if (text.title) text.title=""; continue;
        }
        const pts = frameTimeUs(el);
        if (!Number.isFinite(pts)) {
          updateReadout(text.children[0],""); updateReadout(text.children[1],""); updateReadout(text.children[2],"—");
          delete text.dataset.rate; delete text.dataset.late; if (text.title) text.title=""; state.delete(el); continue;
        }
        const now = performance.now(),
          v = state.get(el) ?? { at: now, n: 0, pts: NaN };
        if (now - v.at >= 1000) {
          text.dataset.rate = ((v.n * 1000) / (now - v.at)).toFixed(1);
          v.at = now;
          v.n = 0;
        }
        state.set(el, v);
        const delta = offsetMs(pts, getPlayheadValue());
        const size = el instanceof HTMLImageElement ? [el.naturalWidth,el.naturalHeight] : [el.width,el.height];
        const rate = running.current ? (text.dataset.rate ?? "–")+" fps" : t("ux.paused");
        const title = pts+" µs · "+rate+" · "+size.join("×")+" · "+t("lab.fpsHint");
        if (text.title !== title) text.title = title;
        const late = Math.abs(delta)>100;
        updateReadout(text.children[2], (late?"! Δ ":"Δ ")+delta.toFixed(0)+" ms");
        if (text.dataset.late !== String(late)) text.dataset.late = String(late);
        updateReadout(text.children[0],pts+" µs");
        updateReadout(text.children[1],rate);
      }
    }, 220);
    return () => {
      clearInterval(timer);
      watcher.disconnect();
      if (recorder.current?.state === "recording") recorder.current.stop();
    };
  }, []);
  function capture(video: boolean) {
    if (video && recorder.current) {
      if (recorder.current.state === "recording") recorder.current.stop();
      return;
    }
    const grid = root.current!;
    if (!grid.clientWidth || !grid.clientHeight) return;
    const capturedAt = playing ? getPlayheadValue() : timeNs;
    const canvas = document.createElement("canvas"),
      scale = Math.min(1920 / grid.clientWidth, 1080 / grid.scrollHeight);
    canvas.width = Math.ceil((grid.clientWidth * scale) / 2) * 2;
    canvas.height = Math.ceil((grid.scrollHeight * scale) / 2) * 2;
    paint(grid, canvas);
    if (!video) {
      canvas.toBlob((b) => {
        if (b) download("cameras-" + capturedAt + ".png", b);
      });
      return;
    }
    let stream: MediaStream | undefined;
    let rec: MediaRecorder;
    try {
      stream = canvas.captureStream(20);
      rec = new MediaRecorder(stream);
      rec.start(1000);
      trackCapture(rec);
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      toast(t("lab.captureBlocked"), "danger");
      return;
    }
    recorder.current = rec;
    const chunks: Blob[] = [];
    rec.onerror = () => toast(t("lab.captureBlocked"), "danger");
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    const timer = setInterval(() => paint(grid, canvas), 50);
    rec.onstop = () => {
      clearInterval(timer);
      stream?.getTracks().forEach((track) => track.stop());
      record(false);
      recorder.current = null;
      if (chunks.length)
        download(
          "cameras-" + capturedAt + (rec.mimeType.includes("mp4") ? ".mp4" : ".webm"),
          new Blob(chunks, { type: rec.mimeType }),
        );
    };
    record(true);
  }
  const tileAll = () => save({...plan, primary:false, solo:undefined, focus:undefined});
  const toggleFocus = (id: string) => {
    if (primary && !solo) save({...plan,lead:id});
    else if (focus?.id === id || solo) tileAll();
    else save({...plan,focus:id});
  };
  return (
    <div className="xv-lab">
      <div className="xv-lab-bar xv-wall-actions">
        <Button size="sm" icon="table" title={t("lab.grid")} active={!focus && !solo} onClick={tileAll}>
          {t("lab.grid")}
        </Button>
        <Button size="sm" icon="video" active={primary} disabled={!!solo} title={t("desk.wallTitle")}
          onClick={() => save({...plan,primary:true})}>{t("desk.mainCamera")}</Button>
        {openPreview && isSparseEnabled() && (
          <Button
            size="sm"
            active={auto && !failed}
            data-camera-preview=""
            aria-busy={keepPreview}
            onClick={() => {
              setWarming(!keepPreview && preview && playing && source?.warmVideo ? source : null);
              set("quality", auto && !keepPreview ? "original" : "auto");
            }}
          >
            {t(failed ? "lab.previewFailed" : "lab.preview")}
            {keepPreview ? " · " + t("app.loading") : avcOnly && !failed ? " · AVC" : ""}
          </Button>
        )}
        <Button size="sm" icon="cube" active={projected} aria-pressed={projected} title={t("wall.allProjection")}
          aria-label={t("wall.allProjection")} disabled={!all.length} data-wall-toggle=""
          onClick={()=>save(toggleWallLayers(plan,!projected))}>3D</Button>
        <Button size="sm" iconAfter="chevron-down" aria-expanded={choose} title={t("wall.change")} active={choose} onClick={() => {searchCameras(""); toggle(!choose);}}>
          {t("lab.hidden")} {list.length}/{all.length}
        </Button>
        {overflow && <span className="xv-wall-more">{t("wall.more")}</span>}
        {(focus || solo != null) && (
          <Button
            size="sm"
            active={!!solo}
            onClick={() => save({...plan,solo:solo ? undefined : focus?.id})}
          >
            {t("lab.isolate")}
          </Button>
        )}
        <div className="xv-wall-zoomset">{[1, 2, 4].map((n) => (
          <Button key={n} size="sm" title={t("wall.zoom", {level:n})} aria-pressed={zoom === n} active={zoom === n} onClick={() => setZoom(n)}>
            {n}×
          </Button>
        ))}</div>
        <Button size="sm" icon="download" title={t("wall.png")} disabled={!available} onClick={() => capture(false)}>
          PNG
        </Button>
        {typeof MediaRecorder !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function" && (
          <Button size="sm" className="xv-record-toggle" disabled={!available && !recording} aria-pressed={recording} active={recording} onClick={() => capture(true)}>
            {recording ? t("lab.stop") : t("lab.record")}
          </Button>
        )}
        <Button size="sm" active={sync} onClick={() => showSync(!sync)}>
          {t("lab.syncCheck")}
        </Button>
        <output ref={probe} title={t("lab.wallHint")} />
      </div>
      {display.streamReadout===true && <StreamTiming key={ds?.baseUrl} pkg={pkg} source={source}/>}
      {sync && <CameraSync key={ds?.baseUrl} root={root} running={running} />}
      {choose && (
        <div className="xv-lab-bar xv-camera-choices">
          <input type="search" className="xv-input" value={cameraQuery} onChange={e=>searchCameras(e.target.value)}
            aria-label={t("topics.searchAria")} placeholder={t("topics.type")}/>
          {!matches.length && <span role="status">{t("topics.none")}</span>}
          {matches.map(row => (
            <label key={row.id}>
              <input type="checkbox" checked={!row.hidden} disabled={!!solo}
                onChange={e => save(changeRow(plan,row,{hidden:!e.target.checked}))}/>
              {row.alias?.trim() && row.alias.trim()+" · "}{cameraTopic(row)}
            </label>
          ))}
        </div>
      )}
      {!list.length && <div className="xv-panel-placeholder xv-wall-empty" role="status">
        {t(wallCatalog.sources.some(s=>s.detected) || all.length ? "wall.empty" : "lab.noCamera")}
        <CameraPicker catalog={wallCatalog} plan={plan} save={save} includeOther/>
      </div>}
      <div
        ref={root}
        className="xv-wall" data-filmstrip={filmstrip} data-fit={fit}
        data-force-rate={display.showRate === true} data-show-rate={display.showRate !== false} data-show-delta={display.showDelta !== false}
        data-show-time={!!display.showTimestamp} data-scroll={overflow}
        style={{
          display:list.length ? undefined : "none",
          gridTemplateColumns: "repeat(" + cols + ",minmax(0,1fr))",
          gridTemplateRows: overflow ? "none" : filmstrip ? "minmax(0, 3fr) minmax(0, 1fr)" : "repeat(" + rows + ",minmax(0,1fr))",
          gridAutoRows: overflow ? "calc((100% - "+(rows-1)*2+"px) / "+rows+")" : undefined,
        }}
      >
        {list.map((row, index) => {
          const camera = sourceOf(row,wallCatalog);
          const key = row.id;
          const video = camera?.track != null ? entries.find(v=>v.trackId === camera.track) : undefined;
          const image = camera?.image;
          const topic = cameraTopic(row);
          const name = cameraName(row);
          const layers = cameraLayers(plan,row);
          const label = row.alias?.trim() ? name+" · "+topic : topic;
          const low = auto && !failed && (quality === "preview" || avcOnly || (useGrid && key !== focus?.id));
          return (
            <section
              key={camera?.key ?? "missing:"+key}
              data-camera={camera?.key ?? key}
              data-topic={topic}
              data-label={label}
              tabIndex={0}
              aria-label={label+" · "+t("ux.focus")}
              onKeyDown={e=>{
                if (e.target!==e.currentTarget) return;
                if(e.key==="Enter"){
                  e.preventDefault();
                  toggleFocus(key);
                } else if(e.altKey && ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)){
                  e.preventDefault(); e.stopPropagation();
                  const j=index+({ArrowLeft:-1,ArrowRight:1,ArrowUp:-cols,ArrowDown:cols}[e.key]??0);
                  if (list[j]) save(swapRows(plan,row,list[j]));
                }
              }}
              className={focus?.id === key && list.length > 1 ? "is-main" : ""}
              onClick={() => { if (primary && focus?.id !== key) save({...plan,lead:key}); }}
              onDoubleClick={() => { if (!primary) toggleFocus(key); }}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes("application/x-camera")) {
                  e.preventDefault();
                  e.stopPropagation();
                }
              }}
              onDrop={(e) => {
                const dragged = list.find(r=>r.id === e.dataTransfer.getData("application/x-camera"));
                if (!dragged) return;
                e.preventDefault();
                e.stopPropagation();
                save(swapRows(plan,row,dragged));
              }}
              onPointerMove={(e) => {
                if (e.buttons || !probe.current) return;
                const el = e.currentTarget.querySelector<PixelSource>("[data-media-kind]");
                if (!el || !width(el)) return;
                const r = el.getBoundingClientRect(),
                  scale = mediaScale(el,r);
                const x = Math.floor((e.clientX - r.x - r.width / 2) / scale + width(el) / 2),
                  y = Math.floor((e.clientY - r.y - r.height / 2) / scale + height(el) / 2);
                if (x < 0 || y < 0 || x >= width(el) || y >= height(el)) return;
                if (!pixel.current) {
                  const px = document.createElement("canvas");
                  px.width = px.height = 1;
                  pixel.current = px.getContext("2d", { willReadFrequently: true });
                }
                const ctx = pixel.current!;
                prepareMediaCapture(el);
                ctx.drawImage(el, x, y, 1, 1, 0, 0, 1, 1);
                probe.current.textContent =
                  x + ", " + y + " · RGB " + ctx.getImageData(0, 0, 1, 1).data.slice(0, 3).join(" ");
              }}
            >
              <header
                draggable
                onDragStart={(e) => {
                  e.stopPropagation();
                  e.dataTransfer.setData("application/x-camera", key);
                }}
              >
                <span className="xv-camera-title" title={label+" · "+t("ux.focus")}>
                  {display.showName !== false && <strong>{camera?.key ?? key} · {name}</strong>}
                  {!!display.showTopic && <span><bdi dir="ltr">{topic}</bdi></span>}
                </span>
                <Button size="sm" className="xv-wall-project" data-wall-project={key} disabled={!camera}
                  aria-label={t("wall.projection")+" · "+label} title={t("wall.projection")+" · "+label}
                  active={!!layers.enabled} aria-pressed={!!layers.enabled}
                  onDoubleClick={e=>e.stopPropagation()} onClick={e=>{
                    e.stopPropagation();
                    save(changeRow(plan,row,{projection:{...row.projection,enabled:!layers.enabled}}));
                  }}>3D</Button>
                <CameraPicker compact catalog={wallCatalog} plan={plan} save={save} row={row}/>
                {video && openPreview && <b title={failed?t("ux.fallback"):undefined}>{low?t("ux.preview"):t("ux.original")}</b>}
                <small title={t("lab.fpsHint")}>
                  <time/><span className="xv-wall-rate"/><span className="xv-wall-delta"/>
                </small>
              </header>
              <div className="xv-wall-zoom" style={{ transform: zoom === 1 ? undefined : "scale(" + zoom + ")" }}>
                {!camera ? <div className="xv-wall-error" role="status">{t("wall.missing")} · {topic}</div>
                : video && source && video.frameIndex >= 0 ? (
                  low && !preview ? null : (
                    <VideoPanel
                      mediaRenderer={display.mediaRenderer}
                      denseWall={denseVideo && !low}
                      wallSource={source}
                      onPlaybackError={low ? previewError : originalError}
                      key={preview && low ? "preview" : "original"}
                      pkg={preview && low ? preview.pkg : pkg}
                      source={preview && low ? preview.source : source}
                      trackId={video.trackId}
                      frameIndex={video.frameIndex}
                      playing={playing}
                    />
                  )
                ) : image && !deferHistory ? (
                  mediaPreference(display.mediaRenderer) === "auto" && camera.detected && ds && ds.kind === "xvp" && key !== focus?.id && !/CompressedVideo$/.test(image.schemaName ?? "") ? (
                    <Preview ds={ds} playing={playing} id={image.id} timeNs={playing && ds.baseUrl.startsWith("mem:conv/window-") ? undefined : timeNs} />
                  ) : (
                    <ImagePanel
                      playing={playing}
                      wallFit={fit}
                      settings={{mediaRenderer:display.mediaRenderer}}
                      channels={channels}
                      ds={ds}
                      pkgUrl={ds?.baseUrl}
                      channelId={image.id}
                      timeNs={timeNs}
                      linkedObject={linkedObject}
                      onLinkObject={onLinkObject}
                    />
                  )
                ) : (
                  t("panel.waitFirstFrame")
                )}
                {camera&&ds&&<PluginSurface kind="imageOverlays" panel="wall" topic={row.topic} source={ds.baseUrl} timeNs={timeNs}/>}
                {camera && ds && layers.enabled && <WallProjection ds={ds} channels={channels} topic={row.topic}
                  prepared={image && mediaPreference(display.mediaRenderer)==="auto" ? ds.preparedImage?.(image.id,timeNs) : undefined}
                  layers={layers} fit={fit} linkedObject={linkedObject} onLinkObject={onLinkObject}/>}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
