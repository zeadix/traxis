// 从 apps/web 启动 Vite 预览后运行本脚本。只测仓库公开样例，使用 Chromium。
// APP_URL=http://127.0.0.1:5297 node scripts/replay-probe.mjs > /tmp/replay.json
import { nineMixedLayout } from "../e2e/lib/nine-layout.mjs";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { seekBurst } from "../e2e/lib/seek-burst.mjs";
import { seekDrive } from "../e2e/lib/seek.mjs";
import { angleRenderer, gpuLaunchOptions, recordAdapters } from "../e2e/lib/native-gpu.mjs";
import { startShaper } from "../e2e/lib/net-shaper.mjs";

const web = new URL("../", import.meta.url);
const { chromium } = createRequire(new URL("package.json", web))("playwright");
const upstream = process.env.APP_URL ?? "http://127.0.0.1:5297";
const read = (p) => readFileSync(new URL(p, web), "utf8");
const pack = JSON.parse(read("public/samples/drive/layout.json"));
const videos = Object.entries(pack.inner.windows).filter(([, w]) => w.type === "video");
const cameraRow = {
  type: "split",
  direction: "row",
  children: videos.map(([id]) => id),
  splitPercentages: [25, 25, 25, 25],
};
function layout(name) {
  if (name === "nine-mixed") return nineMixedLayout(process.env.XV_ORIGINAL === "1");
  if (name === "nine") {
    const ids = Array.from({ length: 9 }, (_, i) => "video-" + i);
    const mediaRenderer = process.env.XV_MEDIA_RENDERER;
    const windows = Object.fromEntries(ids.map((id, bindId) => [id, {
      id, bindId, type: "video", ...(mediaRenderer && {settings:{mediaRenderer}}),
    }]));
    const grid = (direction, children) => ({ type: "split", direction, children, splitPercentages: [33, 34, 33] });
    const tree = grid(
      "column",
      [0, 3, 6].map((i) => grid("row", ids.slice(i, i + 3))),
    );
    return Buffer.from(JSON.stringify({ ...pack, inner: { version: 1, windows, tree } })).toString("base64url");
  }
  if (name === "wall") {
    const config=JSON.parse(read("e2e/fixtures/layout-drive-all.json"));
    config.inner.windows.wall={id:"wall",type:"wall",bindId:null};
    for(const [id,w] of Object.entries(config.inner.windows))if(w.type==="video")delete config.inner.windows[id];
    config.inner.tree.children[0]="wall";
    return Buffer.from(JSON.stringify(config)).toString("base64url");
  }
  if (name === "pack") return "";
  if (name === "auto") return "default";
  if (name.startsWith("without-")) {
    const config = JSON.parse(read("e2e/fixtures/layout-drive-all.json"));
    const type = name.slice(8);
    const remove = (node) => {
      if (typeof node === "string") {
        if (config.inner.windows[node]?.type !== type && type !== "ancillary") return node;
        return type === "ancillary" && ["video", "scene3d"].includes(config.inner.windows[node]?.type) ? node : null;
      }
      const children = node.children.map(remove).filter(Boolean);
      if (children.length < 2) return children[0];
      return {
        ...node,
        children,
        splitPercentages: children.length === node.children.length ? node.splitPercentages : undefined,
      };
    };
    if (type === "sidebar") config.outerTree.children[0] = "workspace";
    else config.inner.tree = remove(config.inner.tree);
    return Buffer.from(JSON.stringify(config)).toString("base64url");
  }
  if (name === "all") return Buffer.from(read("e2e/fixtures/layout-drive-all.json")).toString("base64url");
  const windows = Object.fromEntries(videos);
  let tree = cameraRow;
  if (name !== "video") {
    if (!pack.inner.windows[name]) throw new Error(name);
    windows[name] = pack.inner.windows[name];
    tree = { type: "split", direction: "column", children: [cameraRow, name], splitPercentages: [40, 60] };
  }
  return Buffer.from(JSON.stringify({ ...pack, inner: { version: 1, windows, tree } })).toString("base64url");
}

// 画布接收帧与每次 rAF 读到的末次 PTS 分开记录。同一刷新周期连画多帧只记末帧。
// 不把解码器输出、浏览器刷新或 Canvas 提交解释成屏幕物理显示。
// Short Chromium diagnostic only. Only export allowlisted names and counters,
// never trace arguments (URLs or payloads). Durations nest, do not sum them.
// Thread CPU time, when available, distinguishes work from scheduler/GPU waits.
async function traceCompositor(ctx, page) {
  const client = await ctx.newCDPSession(page);
  const threads = new Map();
  const names = new Set(["CrRendererMain", "Compositor", "CrGpuMain", "Media"]);
  const events = new Set(["ProxyMain::BeginMainFrame", "Commit", "GLES2::ReadPixels",
    "RasterImplementation::ReadbackImagePixels", "RasterImplementation::WritePixelsYUV",
    "Layerize", "LocalFrameView::RunPaintLifecyclePhase", "ProxyImpl::ScheduledActionDraw",
    "CommandBuffer::Flush", "WebGL", "RunTask"]);
  client.on("Tracing.dataCollected", ({ value }) => {
    for (const e of value) {
      if (e.name !== "thread_name" && (!e.dur || !events.has(e.name))) continue;
      const key = e.pid + "/" + e.tid;
      if (!threads.has(key)) threads.set(key, { sums: {} });
      const thread = threads.get(key);
      if (e.name === "thread_name") {
        if (names.has(e.args?.name)) thread.name = e.args.name;
        continue;
      }
      const stats = thread.sums[e.name] ??= { count: 0, totalUs: 0, maxUs: 0 };
      stats.count++;
      if (Number.isFinite(e.tdur)) stats.cpuUs = (stats.cpuUs ?? 0) + e.tdur;
      stats.totalUs += e.dur;
      stats.maxUs = Math.max(stats.maxUs, e.dur);
    }
  });
  await client.send("Tracing.start", {
    categories: "-*,devtools.timeline,disabled-by-default-devtools.timeline,toplevel,blink,cc,gpu",
  });
  return async () => {
    const complete = new Promise(resolve => client.once("Tracing.tracingComplete", resolve));
    await client.send("Tracing.end");
    await complete;
    await client.detach();
    return [...threads.values()].filter(t => t.name && Object.keys(t.sums).length)
      .map(t => ({thread:t.name, ...t.sums}));
  };
}

// Browser-only instrumentation. Durations include time until JavaScript receives
// the worker/decoder callback. Submission timings exclude GPU execution.
function instrumentStages(watchClock) {
  const clock = watchClock ? window.clockProbe = {
    events:[], decoders:new Set(), workers:new Set(), turns:[],
    outputs:0, uploads:0, uploadMs:0, decodeMaxMs:0,
  } : undefined;
  const times = window.stageSamples = {};
  function record(name, ms) {
    if (!window.samples || !Number.isFinite(ms)) return;
    (times[name] ??= []).push(ms);
    if (clock && name === "decode") {
      clock.outputs++;
      clock.decodeMaxMs = Math.max(clock.decodeMaxMs, ms);
    }
    if (clock && (name === "video.texImage2D" || name === "video.texSubImage2D")) {
      clock.uploads++;
      clock.uploadMs += ms;
    }
    if (clock && name === "gate") {
      const now = performance.now();
      const pending = queues => Array.from(queues).flatMap(m => [...m.values()].map(t => Math.round(now-t)));
      const video = pending(clock.decoders);
      const packets = pending(clock.workers);
      clock.events.push({
        at:performance.timeOrigin+now, holdMs:+ms.toFixed(3), cycle:window.loops,
        headS:parseFloat(document.querySelector(".xv-player__time").textContent),
        decodeOutstanding:video.length, oldestDecodeMs:Math.max(0,...video),
        rpcOutstanding:packets.length, oldestRpcMs:Math.max(0,...packets),
      });
    }
    const change = window.switches?.at(-1);
    if (change && change.allMs == null) {
      const stage = change.stages[name] ??= {n:0, total:0, max:0};
      stage.n++;
      stage.total += ms;
      stage.max = Math.max(ms, stage.max);
    }
  }
  window.__xvReplayTiming = record;
  if (watchClock) {
    // CPU time inside the WebGL entry points, not GPU execution time.
    // Only measure video canvases, never the scene or image overlays.
    const gl = window.WebGL2RenderingContext?.prototype;
    for (const name of ["texImage2D","texSubImage2D","drawArrays"]) {
      const op = gl?.[name];
      if (op) gl[name] = function(...args) {
        if (this.canvas.dataset?.mediaKind !== "video") return op.apply(this, args);
        const start = performance.now();
        try { return op.apply(this, args); }
        finally { record("video." + name, performance.now() - start); }
      };
    }
    for (const [proto, name] of [
      [window.GPUDevice?.prototype, "importExternalTexture"],
      [window.GPUCanvasContext?.prototype, "getCurrentTexture"],
      [window.GPUQueue?.prototype, "submit"],
    ]) {
      const op = proto?.[name];
      if (op) proto[name] = function(...args) {
        const t = performance.now();
        try { return op.apply(this, args); }
        finally { record("gpu." + name, performance.now() - t); }
      };
    }
  }
  // GPU video does not call drawImage. The surface reports the elapsed
  // command-submission time synchronously after a successful render.
  new MutationObserver(records => {
    for (const {target} of records) {
      const {mediaBackend, mediaKind, mediaSubmitMs} = target.dataset;
      if (mediaKind === "video" && (mediaBackend === "webgpu" || mediaBackend === "webgl2"))
        record("submit", Number(mediaSubmitMs));
    }
  }).observe(document, {subtree:true, attributes:true, attributeFilter:["data-media-submit-ms"]});
  const Decoder = window.VideoDecoder;
  window.VideoDecoder = class extends Decoder {
    constructor(init) {
      const submitted = new Map();
      super({ ...init, output(frame) {
        if (watchClock) clock.frameFormat ??= frame.format;
        const start = submitted.get(frame.timestamp);
        submitted.delete(frame.timestamp);
        if (start !== undefined) record("decode", performance.now() - start);
        init.output(frame);
      }});
      this.submitted = submitted;
      clock?.decoders.add(submitted);
    }
    close() {
      clock?.decoders.delete(this.submitted);
      return super.close();
    }
    decode(chunk) {
      this.submitted.set(chunk.timestamp, performance.now());
      return super.decode(chunk);
    }
    reset() {
      this.submitted.clear();
      return super.reset();
    }
  };
  const Base = window.Worker;
  window.Worker = class extends Base {
    constructor(url, options) {
      super(url, options);
      const pending = new Map();
      this.addEventListener("message", ({data}) => {
        const start = pending.get(data?.id);
        if (start === undefined) return;
        pending.delete(data.id);
        record("packetRpc", performance.now() - start);
        const row = this.startup?.get(data.id);
        if (row) {
          row.ms = +(performance.now()-start).toFixed(1);
          this.startup.delete(data.id);
        }
        if (data.ok) {
          const extra = data.packet?.deltas?.length ?? 0;
          record("packetsPerRpc", data.packets?.length ?? ("packet" in data && !data.packet ? 0 : 1 + extra));
          if (extra) record("residentDeltas", extra);
        }
      });
      this.pending = pending;
      clock?.workers.add(pending);
    }
    terminate() {
      clock?.workers.delete(this.pending);
      return super.terminate();
    }
    postMessage(data, ...rest) {
      if (["video_frame_packet", "video_frame_batch", "video_keyframe_packet", "video_resident_key"].includes(data?.op))
        {
          const now = performance.now();
          this.pending.set(data.id, now);
          if (clock?.initial && clock.initial.length < 96 && now - clock.begin < 600) {
            const row = {at:+(now-clock.begin).toFixed(1), track:data.trackId,
              op:data.op, frame:data.frameIndex, count:data.count, through:data.through};
            (this.startup ??= new Map()).set(data.id,row);
            clock.initial.push(row);
          }
        }
      return super.postMessage(data, ...rest);
    }
  };
  for (const [proto, key] of [
    [CanvasRenderingContext2D.prototype, "drawImage"],
    [CanvasRenderingContext2D.prototype, "putImageData"],
    [ImageBitmapRenderingContext.prototype, "transferFromImageBitmap"],
  ]) {
    const impl = proto[key];
    proto[key] = function (...args) {
      if (key === "putImageData" && !this.canvas.closest("[data-camera]")) return impl.apply(this, args);
      if (key === "drawImage" && !(args[0] instanceof VideoFrame) &&
          !(args[0] instanceof ImageBitmap && this.canvas.closest("[data-camera]"))) return impl.apply(this, args);
      const start = performance.now();
      try { return impl.apply(this, args); }
      finally { record("submit", performance.now() - start); }
    };
  }
}

function capture({comparePixels, switchQuality}) {
  const frames = (window.draws = {});
  const heap = window.heapSamples = [];
  const stats = window.rasterStats = {sent:0, received:0, peak:0, latencies:[]};
  const buffers = new Map();
  const checks = window.pixelChecks = [];
  function pixels(source) {
    const canvas = new OffscreenCanvas(1920,1080);
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(source,0,0);
    return ctx.getImageData(0,0,1920,1080).data;
  }
  const WorkerImpl = window.Worker;
  window.Worker = class extends WorkerImpl {
    constructor(url,options) {
      super(url,options);
      if (!String(url).includes("wallRaster.worker")) return;
      const stop=this.terminate.bind(this);
      this.terminate=()=>{ buffers.delete(this);stop(); };
      const starts = new Map();
      const send = this.postMessage.bind(this);
      this.postMessage = (message,...args) => {
        if(comparePixels) starts.set("pixels"+message.id, pixels(message.frame));
        starts.set(message.id,performance.now());
        stats.sent++;
        stats.peak=Math.max(stats.peak, stats.sent-stats.received);
        return send(message,...args);
      };
      this.addEventListener("message",({data}) => {
        stats.received++;
        buffers.set(this,data.scratchBytes??0);
        stats.peakBufferBytes=Math.max(stats.peakBufferBytes??0,[...buffers.values()].reduce((sum,n)=>sum+n,0));
        if(comparePixels && data.bitmap){
          const base=starts.get("pixels"+data.id);
          const result=pixels(data.bitmap);
          let sum=0,max=0,changed=0;
          for(let i=0;i<base.length;i++){
            const diff=Math.abs(base[i]-result[i]);
            sum+=diff;
            max=Math.max(max,diff);
            if(diff>4)changed++;
          }
          checks.push({id:data.id,mean:sum/base.length,max,over4:changed/base.length,bytes:data.scratchBytes});
          starts.delete("pixels"+data.id);
        }
        const start=starts.get(data.id);
        if(start!==undefined)stats.latencies.push(performance.now()-start);
        starts.delete(data.id);
      });
    }
  };
  // The player sets ptsUs only after the output canvas accepts a frame.
  // Observe the same boundary for Canvas 2D, WebGPU and transferred bitmaps.
  new MutationObserver(records => {
    for (const {target} of records) {
      // Preview and original tracks differ. Count updates per physical tile
      // across the switch, including the gap until its replacement arrives.
      const id = switchQuality ? target.closest("[data-camera]")?.dataset.camera
        : target.closest("[data-xv-video]")?.dataset.xvVideo;
      const pts = Number(target.dataset.ptsUs);
      if (id != null && Number.isFinite(pts)) (frames[id] ??= []).push([performance.now(), pts]);
    }
  }).observe(document, {subtree:true, attributes:true, attributeFilter:["data-pts-us"]});
  window.begin = (seconds) => {
    if (switchQuality) {
      window.switches = [];
      [1920, 640].forEach((width, i) => setTimeout(() => {
        const change = {width, firstMs:null, allMs:null, stages:{}, warmMs:0, previewInterrupted:false};
        window.switches.push(change);
        const start = performance.now();
        change.startMs = performance.timeOrigin + start;
        document.querySelector("[data-camera-preview]").click();
        function check() {
          const tiles = [...document.querySelectorAll("[data-camera] canvas[data-pts-us]")];
          const shown = tiles.filter(c => c.width === width && c.height === width * 9 / 16);
          const elapsed = Math.round(performance.now() - start);
          if (document.querySelector('[data-camera-preview][aria-busy="true"]')) {
            change.warmMs = elapsed;
            if (tiles.length !== 9 || tiles.some(c => c.width !== 640)) change.previewInterrupted = true;
          }
          if (shown.length) change.firstMs ??= elapsed;
          if (shown.length === 9) change.allMs = elapsed;
          else if (performance.now() - start < 10000) requestAnimationFrame(check);
        }
        requestAnimationFrame(check);
      }, seconds * 1000 * (i + 1) / 3));
    }
    const sample = (window.samples = []);
    if (window.clockProbe) {
      window.clockProbe.begin = performance.now();
      window.clockProbe.initial = [];
    }
    const offsets=window.offsets=[];
    const heads = window.sampleHeads = [];
    window.holds=0;
    const origin=Math.min(...Object.values(frames).map(f=>f[0][1]));
    if (performance.memory) {
      const collect = () => heap.push(performance.memory.usedJSHeapSize);
      collect();
      setInterval(collect,1000);
    }
    const duration = parseFloat(document.querySelector(".xv-player__dur").textContent.replace("/", "").trim());
    let last = 0;
    window.loops = 0;
    window.wrapClock = [];
    window.duration = duration;
    const tick = (t) => {
      // The app can tick again between this rAF and summarize(). Snapshot
      // the label and its lap counter together, including on the last frame.
      window.sampleLabel = document.querySelector(".xv-player__time").textContent;
      const current = parseFloat(window.sampleLabel);
      if(document.querySelector(".xv-statusbar__buffer"))window.holds++;
      const offset=current-(Math.min(...Object.values(frames).map(f=>f.at(-1)[1]))-origin)/1e6;
      offsets.push((offset < -duration/2 ? offset+duration : offset)*1000);
      if (current < last - duration / 2) {
        window.loops++;
        window.wrapClock.push(performance.timeOrigin + t);
      }
      heads.push((current + window.loops * duration) * 1000 + origin / 1000);
      last = current;
      sample.push([t, ...Object.values(frames).map((f) => f.at(-1)[1])]);
      const probe = window.clockProbe;
      if (probe) {
        let pending = 0, oldest = Infinity;
        for (const lane of probe.decoders) {
          pending += lane.size;
          if (lane.size) oldest = Math.min(oldest, lane.values().next().value);
        }
        probe.turns.push({
          pending, oldestMs: Math.max(0, Math.round(performance.now()-oldest)),
          outputs:probe.outputs, decodeMaxMs:Math.round(probe.decodeMaxMs),
          uploads:probe.uploads, uploadMs:+probe.uploadMs.toFixed(2),
        });
        probe.outputs = probe.uploads = probe.uploadMs = probe.decodeMaxMs = 0;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    document.querySelector('button[aria-label="播放"],button[aria-label="Play"]').click();
  };
}

function summarize() {
  const rows = window.samples.slice(1);
  const spanS = (rows.at(-1)[0] - rows[0][0]) / 1000;
  const p95 = (xs) => xs.toSorted((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1] ?? null;
  const gaps = (ts) => ts.slice(1).map((v, i) => v - ts[i]);
  const tracks = Object.keys(window.draws).map((id, i) => {
    const pts = rows.map((r) => r[i + 1]);
    const changes = rows.filter((_, j) => j === 0 || pts[j] !== pts[j - 1]).map((r) => r[0]);
    return {
      id,
      updatesHz: +((changes.length - 1) / spanS).toFixed(2),
      mediaS: +(
        (pts.at(-1) - pts[0]) / 1e6 +
        pts.slice(1).filter((v, k) => pts[k] - v > window.duration * 5e5).length * window.duration
      ).toFixed(3),
      observedUpdates:changes.length - 1,
      // Measure the actual rAF-to-rAF presentation gap, including the initial
      // transition from pause. Keep startup, steady state and loop gaps visible.
      longestGaps:changes.slice(1).map((time,j) => ({
        atMs:Math.round(changes[j]-rows[0][0]), ms:time-changes[j],
      })).sort((a,b) => b.ms-a.ms).slice(0,3),
      maxGapMs:Math.max(...gaps(changes)),
      gapP95ms: p95(gaps(changes)),
    };
  });
  // Align renderer activity to the same rAF observations as the worst
  // presentation gap. Include a short lead-in for the onset of a backlog.
  let worstGap;
  if (window.clockProbe && tracks.length) {
    const gap = tracks.flatMap(t => t.longestGaps).sort((a,b) => b.ms-a.ms)[0];
    if (gap) {
      const start = rows[0][0] + gap.atMs;
      const turns = rows.flatMap(([t],i) => {
        if (t < start - 200 || t > start + gap.ms + 1) return [];
        return [{offsetMs:Math.round(t-start), ...window.clockProbe.turns[i+1]}];
      });
      worstGap = {...gap, turns:turns.slice(-90)};
    }
  }
  // Raw presentation timestamps, including samples spanning a loop boundary.
  const spread = rows.map(([, ...pts]) => (Math.max(...pts) - Math.min(...pts)) / 1000);
  // In this forward-only probe count each tile's wraps independently. A late
  // tile stays on its previous lap until it actually submits the new frame.
  const laps = tracks.map(() => 0);
  let unwrappedMaxSpreadMs = 0, unwrappedMaxLagMs = 0;
  const wrapTimes = tracks.map(() => []);
  const unwrappedLag = [];
  let mixedLapSamples = 0;
  rows.forEach((row, j) => {
    const ptsMs = laps.map((_, i) => {
      const pts = row[i + 1];
      if (window.samples[j][i + 1] - pts > window.duration * 5e5) {
        laps[i]++;
        wrapTimes[i].push(row[0]);
      }
      return pts / 1000 + laps[i] * window.duration * 1000;
    });
    if (Math.max(...laps) !== Math.min(...laps)) mixedLapSamples++;
    const oldest = Math.min(...ptsMs);
    unwrappedLag.push(window.sampleHeads[j + 1] - oldest);
    unwrappedMaxSpreadMs = Math.max(unwrappedMaxSpreadMs, Math.max(...ptsMs) - oldest);
    unwrappedMaxLagMs = Math.max(unwrappedMaxLagMs, window.sampleHeads[j + 1] - oldest);
  });
  const stages = window.stageSamples && Object.fromEntries(
    Object.entries(window.stageSamples).map(([name, values]) => {
      const sorted = values.toSorted((a, b) => a - b);
      const total = values.reduce((a,b) => a+b, 0);
      const percentile = p => +sorted[Math.ceil(sorted.length * p) - 1].toFixed(3);
      return [name, { n:values.length, total:+total.toFixed(2), p50:percentile(.5), p95:percentile(.95), max:percentile(1) }];
    }),
  );
  return {
    stages,
    worstGap,
    switches: window.switches,
    maxSpreadMs: Math.max(...spread),
    maxFrameLagMs: Math.max(...window.offsets),
    unwrappedMaxSpreadMs, unwrappedMaxLagMs, unwrappedLagP95ms:p95(unwrappedLag),
    // A whole-loop raw PTS jump can be just one refresh apart. Report
    // actual screen-sampled transitions too, including incomplete wraps.
    mixedLapSamples, wrapsByTrack:laps,
    wrapSkewMs: Array.from({length: Math.max(window.loops,...laps)}, (_, n) => {
      const times = wrapTimes.map(track => track[n]);
      return times.every(Number.isFinite) ? +(Math.max(...times)-Math.min(...times)).toFixed(2) : null;
    }),
    holdSamples:window.holds,oldestFrameLagP95ms:p95(window.offsets),
    mainHeapBytes:window.heapSamples,
    raster:{peakBufferBytes:window.rasterStats.peakBufferBytes,sent:window.rasterStats.sent,received:window.rasterStats.received,peak:window.rasterStats.peak,
      roundTripP95ms:window.rasterStats.received?p95(window.rasterStats.latencies):null},
    syncSamples: spread.length,
    spreadP95ms: p95(spread),
    spreadAbove100ms: spread.filter(ms => ms > 100).length,
    spanS: +spanS.toFixed(3),
    rafHz: +((rows.length - 1) / spanS).toFixed(2),
    rafGapP95ms: p95(gaps(rows.map((r) => r[0]))),
    tracks,
    loops: window.loops,
    advanceS: window.duration * window.loops + parseFloat(window.sampleLabel),
    playheadLabel: window.sampleLabel,
    wrapClock: window.wrapClock.slice(),
    initialRpc: window.clockProbe?.initial,
  };
}

async function run(browser, name, mbps, latencyMs, seconds, delayHistory = false, frame) {
  const proxy = await startShaper({ upstream, mbps, latencyMs });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 }, locale: "zh-CN" });
  let timer;
  let released = false;
  if (delayHistory) {
    // 只拦一条 4 MB 的历史读取。仍允许 512 KiB 当下状态和其余请求正常入队。
    proxy.hold((r) => /track-005-/.test(r.path) && r.bytes > 4e6);
    timer = setTimeout(() => {
      released = true;
      proxy.release();
    }, 3500);
  }
  try {
    const page = await ctx.newPage();
    if (nativeGpu) await page.addInitScript(recordAdapters);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    const watchClock = process.argv.includes("--clock-events");
    if (watchClock || process.argv.includes("--stages")) await page.addInitScript(instrumentStages,watchClock);
    await page.addInitScript(capture, {
      comparePixels:process.argv.includes("--check-pixels"),
      switchQuality:process.argv.includes("--switch"),
    });
    if (process.argv.includes("--check-worker-fallback")) {
      await page.addInitScript(() => {
        window.Worker = class extends window.Worker {
          constructor(url, options) {
            if (String(url).includes("wallRaster.worker")) {
              window.failedWorkers = (window.failedWorkers ?? 0) + 1;
              throw new Error("raster worker unavailable");
            }
            super(url,options);
          }
        };
      });
    }
    if (process.argv.includes("--check-raster-fallback")) {
      await page.addInitScript(() => {
        const get = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
          if (kind === "bitmaprenderer" && this.closest("[data-camera]")) {
            window.failedTransfers = (window.failedTransfers ?? 0) + 1;
            return null;
          }
          return get.call(this, kind, ...args);
        };
      });
    }
    if (process.argv.includes("--check-hevc-fallback")) {
      await page.addInitScript(() => {
        const check = VideoDecoder.isConfigSupported.bind(VideoDecoder);
        VideoDecoder.isConfigSupported = config => {
          if (!/^(hvc1|hev1)/.test(config.codec)) return check(config);
          window.hevcChecks = (window.hevcChecks ?? 0) + 1;
          return Promise.resolve({supported:false, config});
        };
      });
    }
    const url = new URL(upstream);
    url.searchParams.set(
      "pkg",
      "http://127.0.0.1:" + proxy.port + (name.startsWith("nine") ? (process.env.XV_NINE ?? "/xv-nine") : "/samples/drive"),
    );
    url.searchParams.set("theme", "dark");
    if (process.env.XV_MSAA) url.searchParams.set("msaa", process.env.XV_MSAA);
    if (layout(name)) url.searchParams.set("layout", layout(name));
    await page.goto(url.href, { waitUntil: "domcontentloaded" });
    await page.waitForFunction((n) => Object.keys(window.draws).length === n, name.startsWith("nine") ? 9 : 4, {
      timeout: 20000,
    }).catch(async error => {
      console.error(await page.evaluate(() => ({
        drawn: Object.keys(window.draws), cameras: document.querySelectorAll("[data-camera]").length,
        errors: [...document.querySelectorAll('[role="alert"]')].map(e => e.textContent?.slice(0, 140)),
      })), proxy.log.slice(-8).map(r => [r.path.split("/").pop(), r.status, r.sent]));
      throw error;
    });
    const requests = proxy.log.map((r) => [r.path.split("/").pop(), r.method, r.range, r.status, r.sent]);
    const heldAtObservation = !released && proxy.log.some((r) => r.held && !r.done);
    const timings = await page.evaluate(() => {
      const dcl = performance.getEntriesByType("navigation")[0].domContentLoadedEventEnd;
      const first = Object.values(window.draws).map((f) => Math.round(f[0][0] - dcl));
      return { origin:performance.timeOrigin, dclMs: Math.round(dcl), firstMs: Math.min(...first), allMs: Math.max(...first) };
    });
    const {origin, ...relative} = timings;
    const stateTrack = process.env.XV_STATE_TRACK ?? (name.startsWith("nine") ? "010" : "005");
    const record = {
      name,
      mbps,
      latencyMs,
      ...relative,
      navigationAllMs: relative.dclMs + relative.allMs,
      requestAllMs: Math.round(origin + relative.dclMs + relative.allMs - proxy.log.find(r => r.method === "GET")?.tReq),
      ...(delayHistory ? { delayHistory, heldAtObservation } : {}),
      bytesAtObservation: requests.reduce((sum, r) => sum + r[4], 0),
      stateBytes: requests.filter((r) => r[0].startsWith("track-"+stateTrack+"-")).reduce((sum, r) => sum + r[4], 0),
      errors,
    };
    if (process.argv.includes("--ready")) {
      record.ready = await page.evaluate(async () => {
        const dcl = performance.getEntriesByType("navigation")[0].domContentLoadedEventEnd;
        const result = {};
        do {
          const elapsed = Math.round(performance.now() - dcl);
          const legend = document.querySelector(".xv-plot-legend")?.textContent ?? "";
          if (legend.includes("speed_kph")) result.legendMs ??= elapsed;
          if (legend.includes("count ")) result.seriesMs ??= elapsed;
          if (window.__xvScene?.points?.vertexCount >= 1440) result.cloudMs ??= elapsed;
          if (result.cloudMs && result.legendMs && result.seriesMs) break;
          await new Promise(requestAnimationFrame);
        } while (performance.now() - dcl < 10000);
        return result;
      });
      if (Object.keys(record.ready).length !== 3) errors.push("Timed out waiting for mixed panels");
    }
    async function graphics() {
      record.backend = await page.evaluate(
        () => document.querySelector("[data-scene-backend]")?.dataset.sceneBackend ?? null,
      );
      if (nativeGpu) record.graphics = await page.evaluate(() => ({
        adapters: window.graphicsAdapters,
        sceneSoftware: document.querySelector("canvas[data-software-gpu]")?.dataset.softwareGpu,
        videos: [...document.querySelectorAll("[data-xv-video] canvas")].map(c => ({
          id:c.closest("[data-xv-video]").dataset.xvVideo,
          backend:c.dataset.mediaBackend, software:c.dataset.mediaSoftware,
        })),
      }));
    }
    async function verifySurfaces() {
      // Read actual pixels after timing; metadata alone cannot detect an empty surface.
      // A presented GPU swapchain can no longer be read via drawImage(canvas).
      // Sample the composited image inside the content rectangle instead,
      // avoiding tile headings, buttons, and object-fit letterboxing.
      const composited = await page.locator("[data-xv-video] canvas:is([data-media-backend=webgl2],[data-media-backend=webgpu])").count()
        ? (await page.screenshot({path:process.env.XV_CAPTURE_FILE})).toString("base64") : null;
      record.surfaces = await page.evaluate(async screenshot => {
        const image = new Image();
        if (screenshot) {
          image.src = "data:image/png;base64," + screenshot;
          await image.decode();
        }
        const target = document.createElement("canvas");
        target.width = 32;
        target.height = 18;
        const ctx = target.getContext("2d", {willReadFrequently:true});
        return [...document.querySelectorAll("[data-xv-video] canvas")].map(c => {
          ctx.clearRect(0,0,32,18);
          if (screenshot && ["webgl2","webgpu"].includes(c.dataset.mediaBackend)) {
            const rect = c.getBoundingClientRect();
            const scale = Math.min(rect.width / c.width, rect.height / c.height);
            const w = scale * c.width * 0.7, h = scale * c.height * 0.45;
            const x = rect.x + (rect.width - w) / 2, y = rect.y + (rect.height - h) / 2;
            if (!(w > 0 && h > 0 && x >= 0 && y >= 0 && x+w <= image.width && y+h <= image.height))
              throw Error("Offscreen camera surface");
            ctx.drawImage(image,x,y,w,h,0,0,32,18);
          } else ctx.drawImage(c,0,0,32,18);
          const data = ctx.getImageData(0,0,32,18).data;
          // Distinct dark pixels in an overlaid counter or label are not
          // evidence that an actual test pattern reached the compositor.
          let saturated = 0;
          for (let i = 0; i < data.length; i += 4) {
            const r = data[i], g = data[i+1], b = data[i+2];
            if (Math.max(r,g,b) - Math.min(r,g,b) > 64 && data[i+3] === 255) saturated++;
          }
          return {width:c.width,height:c.height,saturated,backend:c.dataset.mediaBackend,worker:c.dataset.raster?.startsWith("worker") ?? false,
            raster:c.dataset.raster ?? "direct",
            colors:new Set(new Uint32Array(data.buffer)).size};
        });
      }, composited);
      if (record.surfaces.length !== 9 || record.surfaces.some(s => s.colors < 2 || s.saturated < 32))
        throw Error("Missing test pattern " + JSON.stringify(record.surfaces));
    }
    if (process.argv.includes("--burst")) {
      const expected = process.env.XV_ORIGINAL==="1" ? 1920 : 640;
      await page.waitForFunction(w => {
        const cameras = [...document.querySelectorAll("[data-camera] [data-xv-video] canvas[data-pts-us]")];
        return cameras.length===9 && cameras.every(c=>c.width===w && c.height===w*9/16)
          && Number(document.querySelector("[data-scene-points]")?.dataset.scenePoints)>0;
      }, expected, {timeout:15000});
      await graphics();
      const bytes = () => proxy.log.reduce((sum,r)=>sum+r.sent,0);
      const deadline = Date.now()+10000;
      do {
        await page.waitForTimeout(125);
        if (proxy.log.every(r => r.done)) break;
      } while (Date.now()<deadline);
      if (proxy.log.some(r=>!r.done)) throw Error("Cold reads did not settle before seeking");
      record.cold = {width:expected, bytes:bytes(), requests:proxy.log.length};
      record.seek = await page.evaluate(seekBurst);
      record.seek.bytes = bytes()-record.cold.bytes;
      record.seek.requests = proxy.log.length-record.cold.requests;
      // useRobot can probe a sibling robot.urdf. Include its traffic in
      // both totals, but only the XVP itself requires a 206 response.
      const gets = proxy.log.filter(r=>r.method==="GET");
      record.sidecar = gets.filter(r=>r.path.endsWith("/robot.urdf"))
        .map(r=>({status:r.status,bytes:r.sent}));
      const invalid = gets.filter(r=>!r.path.endsWith("/robot.urdf") &&
        (r.path!==process.env.XV_NINE || !r.range || r.status!==206));
      if (errors.length || (process.env.XV_NINE?.endsWith(".xvp") && invalid.length)) {
        console.error("Unexpected requests",errors,invalid.map(r=>[
          r.path.split("/").at(-1),r.range,r.status,r.sent,r.aborted,
        ]));
        throw Error("Expected error-free range playback");
      }
      await verifySurfaces();
      return {...record,requests};
    }
    if (frame) {
      const before = proxy.log.length;
      const clicked = Date.now();
      record.seek = await page.evaluate(seekDrive, frame);
      record.seek.network = proxy.log
        .filter((r) => !r.tEnd || r.tEnd >= clicked)
        .map((r) => [
          r.path.split("/").pop(),
          r.range,
          Math.round(r.tReq - clicked),
          Math.round(r.tFirst - clicked),
          r.done ? Math.round(r.tEnd - clicked) : null,
          r.sent,
        ]);
      record.seek.bytes = proxy.log.slice(before).reduce((sum, r) => sum + r.sent, 0);
    }
    if (!seconds && name === "nine") {
      // Check composited pixels after the startup stopwatch has stopped.
      await page.evaluate(() => new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await graphics();
      await verifySurfaces();
      if (errors.length) throw Error(errors.join());
    }
    if (seconds) {
      await page.waitForTimeout(1000);
      await graphics();
      record.gl = await page.evaluate(() => {
        const c = document.querySelector("canvas[data-msaa]");
        return c ? { msaa: c.dataset.msaa, software: c.dataset.softwareGl } : null;
      });
      if (name === "nine-mixed" && process.argv.includes("--check-hevc-fallback")) {
        await page.locator("[data-camera] header").first().dblclick();
        await page.waitForFunction(() => window.hevcChecks &&
          document.querySelector("[data-camera-preview]")?.textContent.includes("AVC") &&
          document.querySelectorAll("[data-camera] canvas[data-pts-us]").length === 9, null, {timeout:10000});
        if (errors.length) throw Error(errors.join());
        return {...record, hevcFallback:true};
      }
      if (name === "nine-mixed") {
        await page.waitForFunction(() =>
          Number(document.querySelector("[data-scene-points]")?.dataset.scenePoints) > 0 &&
          document.querySelectorAll("[data-camera]").length === 9 &&
          document.querySelector("[data-plot]") && document.querySelector("[data-panel-type=image] img")?.naturalWidth > 0 &&
          document.querySelector("[data-panel-type=raw]")?.innerText.includes("speed_kph"), null, {timeout:10000});
        record.frameSizes = await page.evaluate(() => [...document.querySelectorAll("[data-xv-video] canvas")].map(c => [c.width,c.height]));
      }
      if (name === "nine-mixed" && process.argv.includes("--check-pixels")) {
        const comparisons=await page.evaluate(()=>window.pixelChecks);
        if (new Set(comparisons.map(c=>c.id)).size!==9 || errors.length) throw Error("Expected nine worker outputs");
        return {...record,comparisons};
      }
      if (name === "nine-mixed" && process.argv.includes("--check-preview")) {
        const check = async (originals) => {
          await page.waitForFunction(n => {
            const views = [...document.querySelectorAll("[data-camera] canvas[data-pts-us]")];
            return views.length === 9 && views.filter(c => c.width === 1920).length === n &&
              views.filter(c => c.width === 640).length === 9 - n &&
              new Set(views.map(c => c.dataset.ptsUs)).size === 1;
          }, originals, {timeout: 15000});
        };
        await check(0);
        const camera = page.locator("[data-camera] header").first();
        await camera.dblclick();
        await check(1);
        await camera.dblclick();
        await check(0);
        const toggle = page.locator("[data-camera-preview]");
        await toggle.click();
        await check(9);
        await toggle.click();
        await check(0);
        if (errors.length) throw Error(errors.join());
        if (!process.argv.includes("--check-resources")) return {...record, originalCounts: [0,1,0,9,0]};
        const client = await ctx.newCDPSession(page);
        const snapshots = [];
        for (let i=0; i<4; i++) {
          await toggle.click();
          await check(9);
          const active=page.workers().filter(w=>w.url().includes("wallRaster.worker")).length;
          if(!active || active>9) throw Error("Unexpected raster worker count "+active);
          await toggle.click();
          await check(0);
          const deadline=Date.now()+4000;
          while (page.workers().some(w=>w.url().includes("wallRaster.worker")) && Date.now()<deadline)
            await page.waitForTimeout(50);
          const live=page.workers().filter(w=>w.url().includes("wallRaster.worker")).length;
          if(live) throw Error("Unreleased raster workers "+live);
          await client.send("HeapProfiler.collectGarbage");
          const {usedSize, backingStorageSize}=await client.send("Runtime.getHeapUsage");
          snapshots.push({active,live,usedSize,backingStorageSize});
        }
        if(errors.length)throw Error(errors.join());
        return {...record,originalCounts:[0,1,0,9,0],snapshots};
      }
      const endTrace = process.argv.includes("--trace") ? await traceCompositor(ctx, page) : null;
      await page.evaluate(seconds => window.begin(seconds), seconds);
      await page.waitForTimeout(seconds * 1000);
      record.play = await page.evaluate(summarize);
      record.bytesTotal = proxy.bytesSince(0);
      const bodies = proxy.log.filter(r => r.method === "GET");
      const wraps = record.play.wrapClock;
      delete record.play.wrapClock;
      record.transfer = {
        // Classify by request start. Bodies straddling the wrap are counted
        // in the preceding lap. Do not poll the page while playback runs.
        bytesByLap:Array.from({length:wraps.length+1}, (_, i) =>
          bodies.reduce((n, r) => n + (r.tReq >= (wraps[i-1] ?? 0) &&
            r.tReq < (wraps[i] ?? Infinity) ? r.sent : 0), 0)),
        gets:bodies.length, partial:bodies.filter(r => r.status === 206).length,
        aborted:bodies.filter(r => r.aborted).length,
        abortedBytes:bodies.filter(r => r.aborted).reduce((n,r) => n+r.sent,0),
        fullBundleGets:bodies.filter(r => r.path.endsWith(".xvp") && r.status === 200).length,
      };
      if (watchClock) {
        record.frameFormat = await page.evaluate(()=>window.clockProbe.frameFormat);
        const samples = await page.evaluate(()=>window.clockProbe.events);
        record.play.clockHolds = samples.map(({at,...sample})=>({
          ...sample,
          activeRequests:proxy.log.filter(r=>r.method==="GET" && r.tReq<=at && (!r.tEnd || r.tEnd>=at)).length,
          responsesLast250ms:proxy.log.filter(r=>r.method==="GET" && r.tEnd>=at-250 && r.tEnd<=at).length,
        }));
      }
      for (const change of record.play.switches ?? []) {
        const from = change.startMs;
        delete change.startMs;
        const requests = proxy.log.filter(r => r.tReq >= from && r.tReq < from + change.allMs);
        change.network = requests.map(r => [
          r.method, r.path.split("/").pop(), r.range, r.status, r.sent,
          Math.round(r.tReq - from), r.done ? Math.round(r.tEnd - from) : null,
        ]);
      }
      if (endTrace) record.compositor = await endTrace();
      if (name === "nine-mixed" || name === "nine") {
        await verifySurfaces();
        if (process.argv.includes("--check-raster-fallback")) {
          record.failedTransfers = await page.evaluate(() => window.failedTransfers);
          if (record.failedTransfers !== 9 || record.surfaces.some(s => s.raster !== "worker-2d"))
            throw Error("Expected all nine surfaces to recover with a 2D bitmap copy");
        }
        if (process.argv.includes("--check-worker-fallback")) {
          record.failedWorkers = await page.evaluate(() => window.failedWorkers);
          if (record.failedWorkers !== 9 || record.surfaces.some(s => s.worker || s.raster !== "direct-rgba"))
            throw Error("Expected all nine surfaces to recover without worker support");
        }
      }
      if (name === "nine-mixed" && (record.frameSizes.length !== 9 || record.play.tracks.length !== 9 ||
          record.play.tracks.some(track => !(track.updatesHz > 0)) || errors.length)) {
        throw new Error("Incomplete nine-camera playback " + JSON.stringify({ errors, tracks: record.play.tracks }));
      }
      if (name === "nine" && (record.surfaces.length !== 9 ||
          record.surfaces.some(s=>!s.width || !s.height || s.colors < 2) ||
          record.play.tracks.length !== 9 || record.play.tracks.some(t=>!(t.updatesHz > 0)) || errors.length))
        throw Error("Missing camera output " + JSON.stringify({errors, surfaces: record.surfaces}));
      record.profile = await page.evaluate(() => {
        const groups = {};
        for (const { name, ms } of window.__xvProfRing?.() ?? []) (groups[name] ??= []).push(ms);
        return Object.fromEntries(
          Object.entries(groups).map(([k, v]) => [
            k,
            { n: v.length, mean: +(v.reduce((a, b) => a + b) / v.length).toFixed(2), max: Math.max(...v) },
          ]),
        );
      });
      record.play.scenePoints = await page.evaluate(() =>
        Number(document.querySelector("[data-scene-points]")?.dataset.scenePoints ?? 0),
      );
    }
    return { ...record, requests };
  } finally {
    clearTimeout(timer);
    if (delayHistory) proxy.release();
    await ctx.close();
    await proxy.close();
  }
}

const nativeGpu = process.argv.includes("--gpu");
const browser = await chromium.launch(gpuLaunchOptions(["--enable-precise-memory-info"]));
const angle = nativeGpu ? await angleRenderer(browser) : undefined;
const results = [];
try {
  const long = process.argv.includes("--minute");
  const mix = process.argv.includes("--mix");
  const seek = process.argv.includes("--seek");
  const cold = seek || process.argv.includes("--ready") || process.argv.includes("--cold");
  const suites = seek || (cold && process.argv.includes("--nine"))
    ? [[100, 20, [seek ? process.env.XV_LAYOUT ?? "pack" : "nine"]]]
    : cold
      ? [
          [20, 30, ["pack"]],
          [100, 20, ["pack"]],
        ]
      : mix
        ? [
            [
              100,
              20,
              [
                "all",
                "without-image",
                "without-raw",
                "without-scene3d",
                "without-plot",
                "without-sidebar",
                "without-ancillary",
              ],
            ],
          ]
        : process.argv.includes("--nine")
          ? [[100, 20, ["nine"]]]
          : long
            ? [[100, 20, [process.env.XV_LAYOUT ?? "all"]]]
            : process.argv.includes("--focus")
              ? [
                  [20, 30, ["pack"]],
                  [100, 20, ["pack", "all"]],
                ]
              : process.argv.includes("--isolate")
                ? [[20, 30, ["pack", "pack-hold"]]]
                : [
                    [20, 30, ["video", "plot-2", "scene3d-1", "log-3", "raw-4", "table-5", "image-6", "pack", "auto"]],
                    [100, 20, ["video", "auto", "pack", "all"]],
                  ];
  for (const [rate, delay, names] of suites) {
    for (
      let pass = 0;
      pass <
      (seek
        ? Number(process.env.XV_SEEK_RUNS ?? 60)
        : cold
          ? Number(process.env.XV_COLD_RUNS ?? 30)
          : long || mix
            ? 1
            : 3);
      pass++
    ) {
      // 轮换起点，减少先后顺序带来的偏差。
      for (const name of names.slice(pass).concat(names.slice(0, pass))) {
        const seconds = cold ? 0 : long ? (process.argv.includes('--quick') ? 10 : 60) : rate === 100 && name !== "video" ? 8 : 0;
        let result;
        try {
          result = await run(
            browser,
            name === "pack-hold" ? "pack" : name,
            rate,
            delay,
            seconds,
            name === "pack-hold",
            seek ? (pass % 2 ? 312 : 300) : undefined,
          );
        } catch (error) {
          if (!cold || process.argv.includes("--nine")) throw error;
          result = { name, mbps: rate, latencyMs: delay, errors: [String(error)] };
        }
        results.push(result);
        console.error(
          rate,
          name,
          result.allMs,
          result.bytesAtObservation,
          result.seek?.allMs ?? result.play?.playheadLabel ?? result.errors[0] ?? "",
        );
      }
    }
  }
} finally {
  console.log(JSON.stringify({ chromium: browser.version(), angle, results }));
  await browser.close();
}
