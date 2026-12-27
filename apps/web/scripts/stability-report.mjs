// Offline diagnostics for e2e/stability.mjs. Never changes the test's verdict.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { slopeMBPerMinute } from "../e2e/lib/stability.mjs";

const byteCount = n => Number.isSafeInteger(n) && n >= 0;
const mb = n => byteCount(n) ? +(n / 1e6).toFixed(3) : null;
const trend = rows => {
  const value = slopeMBPerMinute(rows);
  return value == null ? null : +value.toFixed(4);
};
function peak(rows, field) {
  const values = rows.map(s => s[field]);
  return values.every(byteCount) ? Math.max(...values) : null;
}

export function stabilityReport(log, cameras, gpu) {
  if (gpu != null && !(typeof gpu.scope === "string" && gpu.scope.trim() && Array.isArray(gpu.samples) &&
      gpu.samples.every(s => Number.isSafeInteger(s.t) && byteCount(s.bytes))))
    throw Error("Expected GPU scope and timestamped measurements");
  const lines = log.split(/\r?\n/);
  const rows = [], blocks = [], gaps = new Set(), breaches = new Set();
  const finals = lines.filter(l => /^(FAIL|OK) 长稳测试/.test(l));
  const failures = lines.filter(l => l.startsWith("FAIL "));
  let block = [];
  for (const line of lines) {
    if (line.startsWith("{")) {
      const sample = JSON.parse(line);
      rows.push(sample);
      block.push(sample);
    }
    const match = /^窗口 (\d+)\/(\d+):/.exec(line);
    if (!match || !block.length) continue;
    const index = blocks.length + 1;
    if (+match[1] !== index || +match[2] !== 12 || block.at(-1).t - block[0].t < 280000)
      gaps.add("12 sequential five-minute windows");
    const heaps = block.map(s => s.heap).sort((a,b) => a-b);
    const slope = slopeMBPerMinute(block);
    if (!Number.isFinite(slope)) gaps.add("valid heap regression");
    else if (index > 1 && Math.abs(slope) > 2) breaches.add(`heap slope window ${index}`);
    const resources = Object.fromEntries(
      ["decodedFrames","outstandingFrames","receivedBitmaps","outstandingBitmaps","gpuBytes"].map(k => [k, peak(block,k)])
    );
    // An external collector can observe a GPU process, while Chromium itself
    // cannot expose its VRAM usage. Never borrow samples from another window.
    if (gpu) {
      const measured = gpu.samples.filter(s => s.t >= block[0].t && s.t <= block.at(-1).t);
      resources.gpuBytes = measured.length ? peak(measured,"bytes") : null;
    }
    for (const [k,n] of Object.entries(resources)) if (n == null) gaps.add(k);
    if (peak(block,"workerResident") == null) gaps.add("workerResident");
    blocks.push({
      n:block.length, t:block[0].t, heap:heaps[Math.floor(heaps.length * 0.1)],
      medianMB:mb(heaps[Math.floor(heaps.length / 2)]), slopeMBPerMinute:trend(block),
      workerMB:mb(block.at(-1).workerResident), peakWorkerMB:mb(peak(block,"workerResident")),
      peakHeapMB:mb(heaps.at(-1)), peaks:resources,
    });
    block = [];
  }
  if (!rows.length) throw Error("No stability samples");
  const elapsedSeconds = (rows.at(-1).t - rows[0].t) / 1000;
  cameras ??= rows[0].pts?.length;
  if (finals.length !== 1 || !/^OK 长稳测试通过（60 分钟，12 窗口）$/.test(finals[0]) && !failures.length)
    gaps.add("original 60-minute verdict");
  if (failures.length) breaches.add("original test failed");
  if (blocks.length !== 12 || block.length || rows.length < 350 || !(elapsedSeconds >= 3590))
    gaps.add("complete one-hour sample set");
  for (const prefix of ["视频出画面", "Long frames", "Samples", "回放全程保持播放", "零页面错误"]) {
    if (!lines.some(l => l.startsWith("OK   " + prefix))) gaps.add(prefix);
  }
  const finalFrame = lines.find(line => line.startsWith("OK   Long frames  "));
  if (finalFrame) {
    const stats = JSON.parse(finalFrame.slice("OK   Long frames  ".length));
    if (!Number.isFinite(stats.gaps?.max) || stats.gaps.count !== 0 || stats.gaps.max > 150 || stats.longFrames !== 0)
      breaches.add("final long frame check");
  }
  for (const [i,s] of rows.entries()) {
    if (!(s.heap > 0) || !Number.isFinite(s.head) || !Number.isFinite(s.t) || i && s.t <= rows[i-1].t)
      gaps.add("heap, clock and monotonic timestamps");
    if (!Array.isArray(s.pts) || s.pts.length !== cameras || !s.pts.every(Number.isFinite))
      breaches.add("camera count or PTS");
    if (cameras === 9 && (new Set(s.ids).size !== 9 || s.sizes?.length !== 9 ||
        s.sizes.some(([w,h]) => w !== 1920 || h !== 1080))) gaps.add("nine original 1080p tracks");
    if (!Number.isFinite(s.gaps?.max) || !byteCount(s.gaps?.count)) gaps.add("frame gaps");
    else if (s.gaps.max > 150 || s.gaps.count > 0) breaches.add("frames over 150 ms");
  }
  return {
    gpuScope:gpu?.scope, verdict:finals[0] ?? "incomplete", failures, samples:rows.length, cameras, elapsedSeconds,
    heapSlopeMBPerMinute:trend(rows), p10TrendMBPerMinute:trend(blocks),
    maxWorkerMB:mb(peak(rows,"workerResident")), gapsAtLastSample:rows.at(-1).gaps,
    windows:blocks.map(({ t, heap, ...rest }) => ({ ...rest, p10MB:mb(heap) })),
    breaches:[...breaches], missing:[...gaps],
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify(stabilityReport(readFileSync(process.argv[2], "utf8")), null, 2));
}
