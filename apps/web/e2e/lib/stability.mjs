import { nineMixedLayout } from "./nine-layout.mjs";

// Renderer choice is sampled at startup, while a context loss can switch
// to raster workers during playback. Check both ends and in-run traffic.
export function retainedWallGL(result) {
  const videos = result.graphics?.videos;
  return videos?.length === 9 && videos.every(v => v.backend === "webgl2" && v.software === "false") &&
    result.surfaces?.length === 9 && result.surfaces.every(s => s.backend === "webgl2") &&
    result.play?.raster?.sent === 0;
}

export function stabilityTarget(app, cameras, pkg) {
  if (![4, 9].includes(cameras)) throw Error("Expected --cameras=4 or --cameras=9");
  const url = new URL(app);
  if (!url.searchParams.has("theme")) url.searchParams.set("theme", "dark");
  if (cameras === 9) {
    url.searchParams.set("pkg", pkg || "/xv18");
    url.searchParams.set("layout", nineMixedLayout(true));
  } else if (!url.searchParams.has("pkg")) url.searchParams.set("pkg", "/samples/drive");
  return url.href;
}

// Observe main-thread ownership only. WeakSet membership must never keep a
// native resource alive. Transfer releases ownership even without .close().
export function observeMedia() {
  const frames = new WeakSet(), bitmaps = new WeakSet();
  const stats = window.mediaStats = {
    decodedFrames: 0, outstandingFrames: 0, receivedBitmaps: 0, outstandingBitmaps: 0,
  };
  const release = (set, obj, name) => {
    if (set.delete(obj)) stats[name]--;
  };
  const decoder = window.VideoDecoder;
  if (!decoder) return;
  window.VideoDecoder = class extends decoder {
    constructor(init) {
      super({ ...init, output(frame) {
        frames.add(frame);
        stats.decodedFrames++;
        stats.outstandingFrames++;
        init.output(frame);
      }});
    }
  };
  const worker = window.Worker;
  window.Worker = class extends worker {
    constructor(url, options) {
      super(url, options);
      if (String(url).includes("wallRaster.worker")) {
        this.addEventListener("message", ({data}) => {
          if (data?.bitmap instanceof ImageBitmap) {
            bitmaps.add(data.bitmap);
            stats.receivedBitmaps++;
            stats.outstandingBitmaps++;
          }
        });
      }
    }
    postMessage(...args) {
      super.postMessage(...args);
      const transfer = Array.isArray(args[1]) ? args[1] : args[1]?.transfer;
      if (transfer?.includes(args[0]?.frame)) release(frames, args[0].frame, "outstandingFrames");
    }
  };
  for (const [type, set, name] of [
    [VideoFrame, frames, "outstandingFrames"], [ImageBitmap, bitmaps, "outstandingBitmaps"],
  ]) {
    const close = type.prototype.close;
    type.prototype.close = function () { close.call(this); release(set, this, name); };
  }
  const proto = window.ImageBitmapRenderingContext?.prototype;
  if (proto) {
    const transfer = proto.transferFromImageBitmap;
    proto.transferFromImageBitmap = function (bitmap) {
      transfer.call(this, bitmap);
      release(bitmaps, bitmap, "outstandingBitmaps");
    };
  }
}

// Ten seconds between samples can span multiple loops of the 6/14s
// synthetic recordings. Count actual wraps and PTS changes between probes.
export function observeProgress(duration) {
  const start = performance.now();
  const clock = document.querySelector(".xv-player__time");
  let last = start, head = parseFloat(clock?.textContent);
  window.gaps = { count: 0, max: 0 };
  window.laps = 0;
  window.updates = {};
  const changed = new MutationObserver(records => {
    for (const {target, oldValue} of records) {
      const id = target.closest("[data-xv-video]")?.dataset.xvVideo;
      if (id != null && target.dataset.ptsUs && oldValue !== target.dataset.ptsUs)
        window.updates[id] = (window.updates[id] ?? 0) + 1;
    }
  });
  changed.observe(document, {subtree:true, attributes:true, attributeOldValue:true, attributeFilter:["data-pts-us"]});
  function tick(now) {
    const dt = now - last;
    if (dt > 150) window.gaps.count++;
    window.gaps.max = Math.max(window.gaps.max, dt);
    last = now;
    const current = parseFloat(clock?.textContent);
    if (head - current > duration / 2) window.laps++;
    head = current;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

export function sampleProgress(sample, previous, cameras, duration) {
  const current = sample.pts.length === cameras && sample.pts.every(Number.isFinite) &&
    new Set(sample.ids).size === cameras && sample.ids.every(id => id != null);
  if (!previous) return {cameras:current, playback:Number.isFinite(sample.head)};
  const moving = sample.ids.every((id, i) => id === previous.ids[i] &&
    sample.updates[id] > (previous.updates[id] ?? 0) &&
    (duration <= 15 || sample.pts[i] !== previous.pts[i]));
  const advance = duration > 15 ? (sample.head - previous.head + duration) % duration :
    sample.head - previous.head + (sample.laps - previous.laps) * duration;
  return {cameras:current && moving, playback:advance > 0.9 * (sample.t - previous.t) / 1000};
}

export function slopeMBPerMinute(samples) {
  if (samples.length < 2) return null;
  const mean = samples.reduce((sum,s) => sum + s.t, 0) / samples.length;
  const denom = samples.reduce((sum,s) => sum + (s.t-mean)**2, 0);
  const heap = samples.reduce((sum,s) => sum + s.heap, 0) / samples.length;
  return denom > 0 ? samples.reduce((sum,s) => sum + (s.t-mean)*(s.heap-heap), 0) * 60000 / denom / 1e6 : null;
}
