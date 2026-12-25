// 从 apps/web 启动 Vite 预览后运行本脚本。只测仓库公开样例，使用 Chromium。
// APP_URL=http://127.0.0.1:5297 node scripts/replay-probe.mjs > /tmp/replay.json
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { seekDrive } from "../e2e/lib/seek.mjs";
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
  if (name === "nine-mixed") {
    const config = JSON.parse(read("e2e/fixtures/layout-drive-all.json"));
    const { windows, tree } = config.inner;
    // gen_drive places five extra cameras ahead of the state channels.
    for (const [id, win] of Object.entries(windows)) {
      if (win.type === "video") delete windows[id];
      else if (win.bindId != null) win.bindId += 5;
    }
    windows["scene3d-1"].settings.sceneChannels = Array.from({ length: 44 }, (_, i) => i + 1);
    windows["plot-2"].settings = {series:[{channelId:17,path:"speed_kph",filter:""}]};
    windows.wall = {id:"wall", type:"wall", bindId:null, settings:{hidden:["i43","i44"],originalQuality:process.env.XV_ORIGINAL==="1"}};
    tree.children[0] = "wall";
    return Buffer.from(JSON.stringify(config)).toString("base64url");
  }
  if (name === "nine") {
    const ids = Array.from({ length: 9 }, (_, i) => "video-" + i);
    const windows = Object.fromEntries(ids.map((id, bindId) => [id, { id, bindId, type: "video" }]));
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
// Short Chromium diagnostic only. Sum complete events on the renderer main
// thread, never persist trace arguments (URLs or payloads). Events nest, so
// the three totals must not be added together.
async function traceCompositor(ctx, page) {
  const client = await ctx.newCDPSession(page);
  const threads = new Map();
  const events = ["ProxyMain::BeginMainFrame", "Commit", "GLES2::ReadPixels"];
  client.on("Tracing.dataCollected", ({ value }) => {
    for (const e of value) {
      const key = e.pid + "/" + e.tid;
      if (!threads.has(key)) threads.set(key, { main: false, sums: {} });
      const thread = threads.get(key);
      if (e.name === "thread_name") thread.main = e.args?.name === "CrRendererMain";
      if (!events.includes(e.name) || !e.dur) continue;
      const stats = thread.sums[e.name] ??= { count: 0, totalUs: 0, maxUs: 0 };
      stats.count++;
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
    return [...threads.values()].filter(t => t.main && t.sums.Commit).map(t => t.sums);
  };
}

// Browser-only instrumentation. Durations include time until JavaScript receives
// the worker/decoder callback. Submission timings exclude GPU execution.
function instrumentStages() {
  const times = window.stageSamples = {};
  function record(name, ms) {
    if (!window.samples || !Number.isFinite(ms)) return;
    (times[name] ??= []).push(ms);
    const change = window.switches?.at(-1);
    if (change && change.allMs == null) {
      const stage = change.stages[name] ??= {n:0, total:0, max:0};
      stage.n++;
      stage.total += ms;
      stage.max = Math.max(ms, stage.max);
    }
  }
  window.__xvReplayTiming = record;
  const Decoder = window.VideoDecoder;
  window.VideoDecoder = class extends Decoder {
    constructor(init) {
      const submitted = new Map();
      super({ ...init, output(frame) {
        const start = submitted.get(frame.timestamp);
        submitted.delete(frame.timestamp);
        if (start !== undefined) record("decode", performance.now() - start);
        init.output(frame);
      }});
      this.submitted = submitted;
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
        if (data.ok) record("packetsPerRpc", data.packets?.length ?? 1);
      });
      this.pending = pending;
    }
    postMessage(data, ...rest) {
      if (["video_frame_packet", "video_frame_batch", "video_keyframe_packet"].includes(data?.op))
        this.pending.set(data.id, performance.now());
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
        const change = {width, firstMs:null, allMs:null, stages:{}};
        window.switches.push(change);
        const start = performance.now();
        change.startMs = performance.timeOrigin + start;
        document.querySelector("[data-camera-preview]").click();
        function check() {
          const tiles = [...document.querySelectorAll("[data-camera] canvas[data-pts-us]")];
          const shown = tiles.filter(c => c.width === width && c.height === width * 9 / 16);
          const elapsed = Math.round(performance.now() - start);
          if (shown.length) change.firstMs ??= elapsed;
          if (shown.length === 9) change.allMs = elapsed;
          else if (performance.now() - start < 10000) requestAnimationFrame(check);
        }
        requestAnimationFrame(check);
      }, seconds * 1000 * (i + 1) / 3));
    }
    const sample = (window.samples = []);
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
    window.duration = duration;
    const tick = (t) => {
      const current = parseFloat(document.querySelector(".xv-player__time").textContent);
      if(document.querySelector(".xv-statusbar__buffer"))window.holds++;
      const offset=current-(Math.min(...Object.values(frames).map(f=>f.at(-1)[1]))-origin)/1e6;
      offsets.push((offset < -duration/2 ? offset+duration : offset)*1000);
      if (current < last - duration / 2) window.loops++;
      heads.push((current + window.loops * duration) * 1000 + origin / 1000);
      last = current;
      sample.push([t, ...Object.values(frames).map((f) => f.at(-1)[1])]);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    document.querySelector('button[aria-label="播放"],button[aria-label="Play"]').click();
  };
}

function summarize() {
  const rows = window.samples.slice(1);
  const spanS = (rows.at(-1)[0] - rows[0][0]) / 1000;
  const p95 = (xs) => Math.round(xs.toSorted((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1]);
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
      gapP95ms: p95(gaps(changes)),
    };
  });
  // Raw presentation timestamps, including samples spanning a loop boundary.
  const spread = rows.map(([, ...pts]) => (Math.max(...pts) - Math.min(...pts)) / 1000);
  // In this forward-only probe count each tile's wraps independently. A late
  // tile stays on its previous lap until it actually submits the new frame.
  const laps = tracks.map(() => 0);
  let unwrappedMaxSpreadMs = 0, unwrappedMaxLagMs = 0;
  rows.forEach((row, j) => {
    const ptsMs = laps.map((_, i) => {
      const pts = row[i + 1];
      if (window.samples[j][i + 1] - pts > window.duration * 5e5) laps[i]++;
      return pts / 1000 + laps[i] * window.duration * 1000;
    });
    const oldest = Math.min(...ptsMs);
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
    switches: window.switches,
    maxSpreadMs: Math.max(...spread),
    maxFrameLagMs: Math.max(...window.offsets),
    unwrappedMaxSpreadMs, unwrappedMaxLagMs,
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
    advanceS: window.duration * window.loops + parseFloat(document.querySelector(".xv-player__time").textContent),
    playheadLabel: document.querySelector(".xv-player__time")?.textContent,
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
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    if (process.argv.includes("--stages")) await page.addInitScript(instrumentStages);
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
      return { dclMs: Math.round(dcl), firstMs: Math.min(...first), allMs: Math.max(...first) };
    });
    const stateTrack = process.env.XV_STATE_TRACK ?? (name.startsWith("nine") ? "010" : "005");
    const record = {
      name,
      mbps,
      latencyMs,
      ...timings,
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
    if (seconds) {
      await page.waitForTimeout(1000);
      record.backend = await page.evaluate(
        () => document.querySelector("[data-scene-backend]")?.dataset.sceneBackend ?? null,
      );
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
      if (name === "nine-mixed") {
        // Read actual pixels after timing; metadata alone cannot detect an empty surface.
        record.surfaces = await page.evaluate(() => {
          const target = document.createElement("canvas");
          target.width = 32;
          target.height = 18;
          const ctx = target.getContext("2d", {willReadFrequently:true});
          return [...document.querySelectorAll("[data-camera] canvas")].map(c => {
            ctx.clearRect(0,0,32,18);
            ctx.drawImage(c,0,0,32,18);
            const data = ctx.getImageData(0,0,32,18).data;
            return {width:c.width,height:c.height,worker:c.dataset.raster?.startsWith("worker") ?? false,
              raster:c.dataset.raster ?? "direct",
              colors:new Set(new Uint32Array(data.buffer)).size};
          });
        });
        if (record.surfaces.length !== 9 || record.surfaces.some(s => s.colors < 2))
          throw Error("Missing test pattern " + JSON.stringify(record.surfaces));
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

const browser = await chromium.launch({args:["--enable-precise-memory-info"]});
const results = [];
try {
  const long = process.argv.includes("--minute");
  const mix = process.argv.includes("--mix");
  const seek = process.argv.includes("--seek");
  const cold = seek || process.argv.includes("--ready") || process.argv.includes("--cold");
  const suites = seek
    ? [[100, 20, [process.env.XV_LAYOUT ?? "pack"]]]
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
          if (!cold) throw error;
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
  console.log(JSON.stringify({ chromium: browser.version(), results }));
  await browser.close();
}
