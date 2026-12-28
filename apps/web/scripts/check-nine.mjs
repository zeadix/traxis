// Recheck saved synthetic recordings offline, or collect into a new directory.
// Run from apps/web with the samples and preview server in docs/dev-plan.md.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import { retainedWallGL } from "../e2e/lib/stability.mjs";

// Independent pressure captures have no preview or switch phases. Evaluate
// them against the very same dense thresholds, outside the full matrix.
const [, , action, dir] = process.argv;
const loops = action === "--check-loop" || action === "--check-latency";
if (["--check-dense", "--check-video", "--check-loop", "--check-latency"].includes(action) && dir) {
  const mode = action === "--check-video" ? "video" : "dense";
  const files = process.argv.slice(3).filter(arg => arg !== "--require-wall-gl");
  if (!files.length) throw Error("No captures specified");
  const captures = files.map(file => {
    const data = JSON.parse(readFileSync(file, "utf8"));
    const r = data.results[0];
    const kind = !loops ? mode : r.name === "nine" ? "video" :
      r.play?.scenePoints === 100000 ? "dense" : "original";
    return {...check(file.split(/[\\/]/).at(-1), kind, data), hostCpuPercent:data.hostCpuPercent};
  });
  console.table(captures);
  process.exit(process.exitCode ?? 0);
}
if (!dir || !["--run", "--check"].includes(action))
  throw Error("Usage: node scripts/check-nine.mjs (--run NEW_DIR | --check DIR | --check-dense FILE... | --check-video FILE... | --check-loop FILE... | --check-latency FILE...)");
// Long GPU batches can outlive hosted sessions. Each round retains the
// canonical order and its own filenames. Full offline checks still require 12.
const single = process.argv.find(arg => arg.startsWith("--mode="))?.slice(7);
const selected = process.argv.find(arg => arg.startsWith("--round="))?.slice(8);
if (selected !== undefined && (action !== "--run" || !["1","2","3"].includes(selected)))
  throw Error("Use --round=1, --round=2 or --round=3 with --run");
if (single !== undefined && (!selected || !["original","dense","preview","switch"].includes(single)))
  throw Error("Use --mode=original, dense, preview or switch with --round");
if (action === "--run") mkdirSync(dir, {recursive:selected !== undefined});

function cpuTotals() {
  // System-wide, including unrelated activity. This is not browser CPU time.
  return cpus().reduce(([all,idle], {times}) =>
    [all + Object.values(times).reduce((a,b) => a+b,0), idle + times.idle], [0,0]);
}

function collect(mode, file) {
  const [total, idle] = cpuTotals();
  const load = loadavg();
  const start = Date.now();
  const monotonic = performance.now();
  const args = ["scripts/replay-probe.mjs", "--minute", "--stages"];
  if (mode === "switch") args.push("--switch");
  if (mode === "switch" || process.argv.includes("--clock-events")) args.push("--clock-events");
  if (process.argv.includes("--gpu")) args.push("--gpu");
  const raw = execFileSync(process.execPath, args, {
    encoding:"utf8", stdio:["ignore","pipe","inherit"], timeout:120000,
    env: {
      ...process.env, APP_URL:process.env.APP_URL ?? "http://127.0.0.1:5297",
      XV_LAYOUT:"nine-mixed", XV_NINE:mode === "dense" ? "/xv18dense" : "/xv18",
      XV_STATE_TRACK:mode === "dense" ? "011" : "010",
      XV_ORIGINAL:["preview","switch"].includes(mode) ? "0" : "1",
    },
  });
  // Retain both clocks so a host suspend or a clock adjustment is visible
  // even when the in-page measurement still reports a normal 60 s sample.
  const timing = {
    startedAt: new Date(start).toISOString(),
    wallMs: Date.now() - start,
    elapsedMs: Math.round(performance.now() - monotonic),
  };
  const [after, idleAfter] = cpuTotals();
  const hostCpuPercent = after > total ? +(100*(1-(idleAfter-idle)/(after-total))).toFixed(2) : undefined;
  writeFileSync(file, JSON.stringify({load, timing, hostCpuPercent, ...JSON.parse(raw)}) + "\n", {flag:"wx"});
}

function check(name, mode, data) {
  const [r] = data.results;
  const p = r.play;
  const width = ["preview","switch"].includes(mode) ? 640 : 1920;
  const nine = list => list?.length === 9;
  const size = (w,h) => w === width && h === width * 9 / 16;
  const hz = Math.min(...p.tracks.map(t => t.updatesHz ?? NaN));
  const gap = Math.max(...p.tracks.map(t => t.gapP95ms ?? NaN));
  const video = mode === "video";
  const metrics = ["packetRpc", "decode", "submit"];
  if (!video) metrics.push("3D render");
  const stages = metrics.map(k => p.stages?.[k]?.p95);
  const ok = {
    input: data.results.length === 1 && r.mbps === 100 && r.latencyMs === 20 && r.errors.length === 0 &&
      (video ? r.name === "nine" && nine(r.graphics?.videos) &&
        r.graphics.videos.every(v => v.backend === "webgl2" && v.software === "false") :
        r.name === "nine-mixed" && p.scenePoints === (mode === "dense" ? 100000 : 1440)),
    cameras: nine(p.tracks) && p.tracks.every(t => t.id != null && t.mediaS > 0) &&
      new Set(p.tracks.map(t => t.id)).size === 9 &&
      (video ? nine(r.surfaces) && r.surfaces.every(s => s.backend === "webgl2") :
        nine(r.frameSizes) && r.frameSizes.every(([w,h]) => size(w,h))) &&
      nine(r.surfaces) && r.surfaces.every(s => size(s.width,s.height) && s.colors >= 2 && s.saturated >= 32),
    switches: mode === "switch" ? p.switches?.length === 2 &&
      p.switches.every((s,i) => s.width === [1920,640][i] && !s.previewInterrupted && Number.isFinite(s.allMs) && s.allMs >= 0) : !p.switches,
    timings: stages.every(Number.isFinite) && p.mainHeapBytes.length > 0 &&
      [r.firstMs, r.allMs, r.bytesAtObservation, p.oldestFrameLagP95ms, p.maxFrameLagMs, p.maxSpreadMs].every(Number.isFinite),
    duration: Math.abs(p.spanS - 60) < 1,
    clock: Math.abs(p.advanceS-60) <= 0.3,
    hz: Number.isFinite(hz) && hz >= 14.25,
    gap: gap > 0 && gap <= 100,
    spread: Number.isFinite(p.spreadP95ms) && p.spreadP95ms <= 1000/15,
  };
  if (process.argv.includes("--require-wall-gl")) ok.wallGL = retainedWallGL(r);
  const peak = Math.max(...p.tracks.map(t => t.maxGapMs ?? NaN));
  if (action === "--check-latency") {
    ok.peak = nine(p.tracks) && p.tracks.every(t => t.maxGapMs > 0 &&
      t.maxGapMs < 233 && t.longestGaps?.[0]?.ms === t.maxGapMs &&
      Number.isFinite(t.longestGaps[0].atMs));
  }
  if (loops) {
    ok.wraps = Number.isInteger(p.loops) && p.loops > 0 && nine(p.wrapsByTrack) &&
      p.wrapsByTrack.every(n => n === p.loops) &&
      p.wrapSkewMs?.length === p.loops && p.wrapSkewMs.every(ms => ms === 0) && p.mixedLapSamples === 0;
    const bytes = r.transfer?.bytesByLap;
    ok.range = r.transfer?.partial > 0 && r.transfer.fullBundleGets === 0 &&
      Array.isArray(bytes) && bytes.length === p.loops + 1 && bytes.every(n => Number.isSafeInteger(n) && n >= 0) &&
      bytes.reduce((a,b) => a+b, 0) === r.bytesTotal &&
      Number.isFinite(r.bytesTotal) && r.bytesTotal >= r.bytesAtObservation && r.bytesAtObservation > 0;
  }
  const failed = Object.keys(ok).filter(k => !ok[k]);
  if (failed.length) process.exitCode = 1;
  const mib = bytes => +(bytes / 1048576).toFixed(1);
  const gate = p.stages?.gate?.total ?? 0;
  const switching = p.switches?.every(s => s.stages)
    ? p.switches.reduce((ms,s) => ms + (s.stages.gate?.total ?? 0), 0) : undefined;
  return {
    name, load:data.load?.[0] ?? "-", first:r.firstMs, all:r.allMs, seconds:+p.advanceS.toFixed(2),
    hz, gap, peak, spread:p.spreadP95ms, rawMaxSpread:Math.round(p.maxSpreadMs),
    maxSpread:p.unwrappedMaxSpreadMs == null ? "-" : Math.round(p.unwrappedMaxSpreadMs),
    lag:p.oldestFrameLagP95ms, maxLag:Math.round(p.unwrappedMaxLagMs ?? p.maxFrameLagMs),
    initialMiB:mib(r.bytesAtObservation), totalMiB:r.bytesTotal == null ? "-" : mib(r.bytesTotal),
    heapMiB:mib(Math.max(...p.mainHeapBytes)), [video ? "rpc/decode/submit" : "rpc/decode/submit/3D"]:stages.map(x=>x?.toFixed(2)).join("/"),
    switches:p.switches?.map(s=>s.allMs).join("/") ?? "-",
    ...(p.wrapSkewMs ? {loops:p.loops, mixed:p.mixedLapSamples,
      worstWrap:p.wrapSkewMs.every(Number.isFinite) ? Math.max(0,...p.wrapSkewMs) : "incomplete"} : {}),
    gateMs:Math.round(gate),
    "gateIn/Out":switching == null ? "-" : Math.round(switching)+"/"+Math.round(gate-switching),
    failed:failed.join(","),
  };
}

const modes = ["original","preview","dense"];
const rows = [];
for (let round = 1; round <= 3; round++) {
  for (const mode of [...modes, "switch"]) {
    if (selected !== undefined && Number(selected) !== round || single && mode !== single) continue;
    const name = "round" + round + "-" + mode;
    const file = join(dir, name + ".json");
    try {
      if (action === "--run") {
        if (existsSync(file)) throw Error("Measurement already exists");
        collect(mode, file);
      }
      const data = JSON.parse(readFileSync(file,"utf8"));
      if (data.timing && Math.abs(data.timing.wallMs - data.timing.elapsedMs) > 1000)
        console.warn(name, "wall / monotonic elapsed ms", data.timing.wallMs, data.timing.elapsedMs);
      rows.push(check(name, mode, data));
    } catch (error) {
      console.error(name, error.message);
      process.exitCode = 1;
    }
  }
  modes.push(modes.shift());
}
console.table(rows);
