// Offline evidence review only. Does not launch Chromium, run a benchmark,
// access a recording or replace the original benchmark verdicts.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { stabilityReport } from "./stability-report.mjs";

const help = `node scripts/check-acceptance.mjs [--four LOG] [--nine LOG] [--matrix DIR]
  [--four-gpu FILE] [--nine-gpu FILE] [--pressure CAPTURE.json ...] [--large METRICS.json] [--verbose]
Use --pressure once for each additional loop/latency capture.
Reports JSON. Exits 1 for missing evidence or failed checks, 2 for invalid options.
No arguments checks the historical reports bundled in docs/perf (not a new run).
Hour logs: XV_STABILITY_MIN=1 APP_URL=http://127.0.0.1:5297 node e2e/stability.mjs --cameras=4
Repeat with --cameras=9 and XV_NINE=/xv18. Redirect stdout separately for each.
Optional --four-gpu/--nine-gpu JSON: {"scope":"viewer GPU process","samples":[{"t":<Unix ms>,"bytes":<VRAM>},...]}.
Each 5-minute block needs at least one matching external reading.
--matrix expects 12 files produced by scripts/check-nine.mjs --run.
--large accepts a local JSON measurement, never the recording:
  source "real-dense", recordingBytes, viewerPeakRssBytes, processScope (string),
  gpuPeakBytes, gpuScope (string), layoutChannels, measuredFrames,
  framesOver50ms, maxFrameMs. Use null for unavailable GPU readings.
GPU process RSS is not graphics memory. A sparse synthetic file is insufficient.`;

const read = file => readFileSync(file, "utf8");
const positive = n => Number.isSafeInteger(n) && n > 0;
const label = s => typeof s === "string" && s.trim().length > 0;
export function largeReport(data) {
  const { source, recordingBytes, viewerPeakRssBytes, processScope, gpuPeakBytes, gpuScope,
    layoutChannels, measuredFrames, framesOver50ms, maxFrameMs } = data;
  const missing = [], breaches = [];
  if (source !== "real-dense" || !positive(recordingBytes) || recordingBytes < 100e9)
    missing.push("real dense recording >= 100 GB");
  if (!positive(viewerPeakRssBytes) || !label(processScope)) missing.push("viewer RSS with process scope");
  if (viewerPeakRssBytes > 500e6) breaches.push("viewer RSS > 500 MB");
  if (!positive(gpuPeakBytes) || !label(gpuScope)) missing.push("separate GPU memory measurement");
  if (layoutChannels !== 58 || !positive(measuredFrames) || !Number.isSafeInteger(framesOver50ms) ||
      framesOver50ms < 0 || framesOver50ms > measuredFrames || !Number.isFinite(maxFrameMs) || maxFrameMs <= 0)
    missing.push("58-channel layout frame timings");
  if (framesOver50ms > 0 || maxFrameMs > 50) breaches.push("frames over 50 ms");
  return { recordingBytes, viewerPeakRssBytes, processScope, gpuPeakBytes, gpuScope,
    layoutChannels, measuredFrames, framesOver50ms, maxFrameMs, missing, breaches };
}

function nineReport(option, target, verbose) {
  const checker = fileURLToPath(new URL("check-nine.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [checker, option, target], {encoding:"utf8"});
  if (result.error) throw result.error;
  if (result.signal || result.status == null) throw Error("Interrupted evidence check");
  if (verbose) process.stderr.write(result.stdout + result.stderr);
  const files = option === "--check" ? [1,2,3].flatMap(i =>
    ["original","dense","preview","switch"].map(mode => join(target,`round${i}-${mode}.json`))) : [target];
  const missing = [], captures = [];
  for (const file of files) {
    try {
      const {play:p} = JSON.parse(read(file)).results[0];
      captures.push({ name:basename(file), advanceS:p.advanceS, slowestHz:Math.min(...p.tracks.map(t => t.updatesHz)),
        gapP95ms:Math.max(...p.tracks.map(t => t.gapP95ms)), maxGapMs:Math.max(...p.tracks.map(t => t.maxGapMs)),
        spreadP95ms:p.spreadP95ms, maxSpreadMs:p.maxSpreadMs, oldestFrameLagP95ms:p.oldestFrameLagP95ms,
        maxFrameLagMs:p.maxFrameLagMs, mixedLapSamples:p.mixedLapSamples });
    } catch {
      missing.push(basename(file));
    }
  }
  return { captures, missing, breaches:result.status === 0 || missing.length ? [] : [`check-nine.mjs ${option} failed (use --verbose)`] };
}

function section(target, evaluate) {
  if (!target) return {status:"incomplete", missing:["no evidence supplied"]};
  try {
    const details = evaluate(target);
    return {status:details.breaches.length ? "failed" : details.missing.length ? "incomplete" : "passed", ...details};
  } catch (e) {
    return {status:"incomplete", missing:[`${basename(target)}: ${e.code ?? e.name}`]};
  }
}

export function review(options) {
  const gpu = flag => options[flag] ? JSON.parse(read(options[flag])) : undefined;
  const checks = {
    fourHour:section(options.four, p => stabilityReport(read(p),4,gpu("four-gpu"))),
    nineHour:section(options.nine, p => stabilityReport(read(p),9,gpu("nine-gpu"))),
    nineMatrix:section(options.matrix, p => nineReport("--check",p,options.verbose)),
    largeRecording:section(options.large, p => largeReport(JSON.parse(read(p)))),
  };
  for (const [index,file] of (options.pressure ?? []).entries()) {
    checks[`pressure${index+1}`] = section(file, p => nineReport("--check-latency",p,options.verbose));
  }
  return {passed:Object.values(checks).every(item => item.status === "passed"), checks};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const {values} = parseArgs({options:{
      "four-gpu":{type:"string"}, "nine-gpu":{type:"string"},
      four:{type:"string"}, nine:{type:"string"}, matrix:{type:"string"}, large:{type:"string"},
      pressure:{type:"string",multiple:true}, help:{type:"boolean"}, verbose:{type:"boolean"},
    }});
    if (values.help) console.log(help);
    else {
      const historical = Object.keys(values).every(key => key === "verbose");
      if (historical) {
        const perf = fileURLToPath(new URL("../../../docs/perf/", import.meta.url));
        values.four = join(perf,"2026-12-15/stability-hour.txt");
        values.matrix = join(perf,"2026-12-18/nine-retest");
        values.pressure = ["cloud","cloud2","cloud3","mix","single","single-replay"].map(name =>
          join(perf,`2026-12-28/${name}.json`));
      }
      const report = review(values);
      console.log(JSON.stringify({historical,...report}, null, 2));
      if (!report.passed) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
