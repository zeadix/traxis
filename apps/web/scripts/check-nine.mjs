// Recheck saved synthetic recordings offline, or collect into a new directory.
// Run from apps/web with the samples and preview server in docs/dev-plan.md.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";

const [, , action, dir] = process.argv;
if (!dir || !["--run", "--check"].includes(action))
  throw Error("Usage: node scripts/check-nine.mjs (--run NEW_DIR | --check DIR)");
if (action === "--run") mkdirSync(dir);

function collect(mode, file) {
  const load = loadavg();
  const start = Date.now();
  const monotonic = performance.now();
  const args = ["scripts/replay-probe.mjs", "--minute", "--stages"];
  if (mode === "switch") args.push("--switch");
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
  writeFileSync(file, JSON.stringify({load, timing, ...JSON.parse(raw)}) + "\n", {flag:"wx"});
}

function check(name, mode, data) {
  const [r] = data.results;
  const p = r.play;
  const width = ["preview","switch"].includes(mode) ? 640 : 1920;
  const nine = list => list?.length === 9;
  const size = (w,h) => w === width && h === width * 9 / 16;
  const hz = Math.min(...p.tracks.map(t => t.updatesHz ?? NaN));
  const gap = Math.max(...p.tracks.map(t => t.gapP95ms ?? NaN));
  const stages = ["packetRpc","decode","submit","3D render"].map(k => p.stages?.[k]?.p95);
  const ok = {
    input: data.results.length === 1 && r.name === "nine-mixed" && r.mbps === 100 &&
      r.latencyMs === 20 && r.errors.length === 0 && p.scenePoints === (mode === "dense" ? 100000 : 1440),
    cameras: nine(p.tracks) && p.tracks.every(t => t.id != null && t.mediaS > 0) &&
      new Set(p.tracks.map(t => t.id)).size === 9 &&
      nine(r.frameSizes) && r.frameSizes.every(([w,h]) => size(w,h)) &&
      nine(r.surfaces) && r.surfaces.every(s => size(s.width,s.height) && s.colors >= 2),
    switches: mode === "switch" ? p.switches?.length === 2 &&
      p.switches.every((s,i) => s.width === [1920,640][i] && Number.isFinite(s.allMs) && s.allMs >= 0) : !p.switches,
    timings: stages.every(Number.isFinite) && p.mainHeapBytes.length > 0 &&
      [r.firstMs, r.allMs, r.bytesAtObservation, p.oldestFrameLagP95ms, p.maxFrameLagMs, p.maxSpreadMs].every(Number.isFinite),
    duration: Math.abs(p.spanS - 60) < 1,
    clock: p.advanceS >= 58.8 && p.advanceS <= 61.2,
    hz: Number.isFinite(hz) && hz >= 14.25,
    gap: gap > 0 && gap <= 133.3,
    spread: Number.isFinite(p.spreadP95ms) && p.spreadP95ms <= 1000/15,
  };
  const failed = Object.keys(ok).filter(k => !ok[k]);
  if (failed.length) process.exitCode = 1;
  const mib = bytes => +(bytes / 1048576).toFixed(1);
  const gate = p.stages?.gate?.total ?? 0;
  const switching = p.switches?.every(s => s.stages)
    ? p.switches.reduce((ms,s) => ms + (s.stages.gate?.total ?? 0), 0) : undefined;
  return {
    name, load:data.load[0], first:r.firstMs, all:r.allMs, seconds:+p.advanceS.toFixed(2),
    hz, gap, spread:p.spreadP95ms, rawMaxSpread:Math.round(p.maxSpreadMs),
    maxSpread:p.unwrappedMaxSpreadMs == null ? "-" : Math.round(p.unwrappedMaxSpreadMs),
    lag:p.oldestFrameLagP95ms, maxLag:Math.round(p.unwrappedMaxLagMs ?? p.maxFrameLagMs),
    initialMiB:mib(r.bytesAtObservation),
    heapMiB:mib(Math.max(...p.mainHeapBytes)), "rpc/decode/submit/3D":stages.map(x=>x?.toFixed(2)).join("/"),
    switches:p.switches?.map(s=>s.allMs).join("/") ?? "-",
    gateMs:Math.round(gate),
    "gateIn/Out":switching == null ? "-" : Math.round(switching)+"/"+Math.round(gate-switching),
    failed:failed.join(","),
  };
}

const modes = ["original","preview","dense"];
const rows = [];
for (let round = 1; round <= 3; round++) {
  for (const mode of [...modes, "switch"]) {
    const name = "round" + round + "-" + mode;
    const file = join(dir, name + ".json");
    try {
      if (action === "--run") collect(mode, file);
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
