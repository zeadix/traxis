// Run with Vite on localhost:5183, a release xvdata CLI and Python's mcap package.
// node apps/web/scripts/bench-gps.mjs > /tmp/gps-hour.json
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { cpus, loadavg, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { chromium } from "playwright";

const samples = resolve(import.meta.dirname,"../.dev-samples");
const cli = process.env.XVDATA_BIN ?? resolve(import.meta.dirname,"../../../target/release/xvdata");
const viewport = {width:1440,height:900};
const origin = "http://localhost:5183";

// The strictly increasing latitude identifies the exact zero-based sample,
// independently of the XVP clock, indexing and drawing implementations.
function generate(input,output) {
  const version = execFileSync("python3",["-c",`
import json, math, mcap, sys
from mcap.writer import Writer, CompressionType
with open(sys.argv[1],"xb") as f:
    w = Writer(f,compression=CompressionType.NONE)
    w.start()
    schema = w.register_schema("DemoFix","jsonschema",b"{}")
    ch = w.register_channel("/gps/fix","json",schema)
    for i in range(36001):
        ns = 1700000000000000000 + i * 100000000
        data = {"latitude":31+i*.00001, "longitude":121+.01*math.sin(i/1500), "altitude":11, "speed":11}
        w.add_message(ch,ns,json.dumps(data).encode(),ns,sequence=i)
    w.finish()
print(mcap.__version__)
`,input],{encoding:"utf8"}).trim();
  execFileSync(cli,["convert",input,"-o",output],{stdio:["ignore","ignore","pipe"]});
  const raw = readFileSync(join(output,"manifest.json"));
  const manifest = JSON.parse(raw);
  assert.equal(Number(manifest.message_count),36001);
  return {
    synthetic:true, mcap:version, converter:manifest.generator_version, hz:10, seconds:3600,
    samples:Number(manifest.message_count), xvpBytes:Number(manifest.package_bytes),
    manifestSha256:createHash("sha256").update(raw).digest("hex"),
  };
}

function systemValue(path) {
  try { return readFileSync(path,"utf8").trim(); }
  catch { return "unknown"; }
}

async function measure(browser,pkg) {
  const page = await browser.newPage({viewport,locale:"zh-CN",serviceWorkers:"block"});
  const errors = [];
  page.on("pageerror",error=>errors.push(error.name));
  await page.route(/^https?:/,route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
  const session = await page.context().newCDPSession(page);
  const environment = {
    browser:browser.version(), headless:true, viewport, skin:"studio", theme:"dark",
    cpu:cpus()[0]?.model, loadAverage:loadavg(),
    acOnline:systemValue("/sys/class/power_supply/ACAD/online"),
    governor:systemValue("/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor"),
    network:"localhost Vite, unthrottled", cache:"new context, HTTP cache disabled by routing, OS cache uncontrolled",
  };
  const runs = [];
  // Elapsed time includes the Playwright action and polling until both the
  // timeline and GPS readout agree. This does not measure physical presentation.
  async function probe(action,targets,points) {
    const start = performance.now();
    if (action==="open") await page.goto(origin+"/?pkg="+pkg+"&lang=zh&theme=dark&skin=studio");
    else if (action==="fit") await page.locator("[data-map-fit]").click();
    else await page.evaluate(seconds=>{
      const timeline = document.querySelector(".xv-timeline");
      const rect = timeline.getBoundingClientRect();
      // One burst in a single task. Click halfway between adjacent fixes.
      for (const s of seconds) timeline.dispatchEvent(new PointerEvent("pointerdown",{
        bubbles:true,buttons:0,clientX:rect.left+rect.width*(s+.05)/3600,clientY:rect.top+22,
      }));
    },targets);
    const sample = targets.at(-1)*10;
    const result = await page.waitForFunction(({sample,points})=>{
      const map = document.querySelector(".xv-map");
      const time = Number(document.querySelector(".xv-timeline")?.getAttribute("aria-valuenow"));
      const lat = Number(document.querySelector("[data-map-readout]")?.dataset.lat);
      if (map?.dataset.mapState!=="ready" || Number(map.dataset.mapCount)!==points) return;
      if (Math.abs(time-sample/10) < .1 && Math.abs(lat-(31+sample*.00001)) < 1e-8) {
        return {playheadSeconds:time,fixIndex:Math.round((lat-31)*1e5),points};
      }
    },{sample,points});
    const elapsedMs = Math.round(performance.now()-start);
    const heap = await session.send("Runtime.getHeapUsage");
    runs.push({action,targetsSeconds:targets,...await result.jsonValue(),elapsedMs,pageJsHeapUsedBytes:heap.usedSize});
    await result.dispose();
  }
  await probe("open",[0],3001);
  await probe("seek",[900],3001);
  await probe("seek",[2500],3001);
  await probe("seek",[3200,710,2800,630,1710],3001);
  await probe("seek",[3200,20,3100,410,2550],3001);
  await probe("fit",[2550],36001);
  await probe("seek",[100,3210,250,3450],36001);
  const details = await page.evaluate(pkg=>{
    const gl = document.createElement("canvas").getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    const resources = performance.getEntriesByType("resource").filter(r=>new URL(r.name).pathname.startsWith(pkg+"/"));
    return {
      renderer:ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "unknown",
      panels:[...document.querySelectorAll("[data-panel-type]")].map(el=>el.dataset.panelType),
      packageTransferBytes:resources.reduce((sum,r)=>sum+r.transferSize,0),
    };
  },pkg);
  assert.deepEqual(errors,[]);
  return {environment:{...environment,...details},runs};
}

// Use fresh directories even if two probes run concurrently. The report goes
// only to stdout, so running the script never replaces an earlier measurement.
const rootCreated = mkdirSync(samples,{recursive:true});
let tmp,dev,browser;
try {
  tmp = mkdtempSync(join(tmpdir(),"xv-gps-hour-"));
  dev = mkdtempSync(join(samples,"gps-hour-"));
  const fixture = generate(join(tmp,"hour.mcap"),join(dev,"hour"));
  browser = await chromium.launch();
  const result = await measure(browser,"/"+basename(dev)+"/hour");
  console.log(JSON.stringify({fixture,...result},null,2));
} finally {
  try { await browser?.close(); }
  finally {
    if (tmp) rmSync(tmp,{recursive:true,force:true});
    if (dev) rmSync(dev,{recursive:true,force:true});
    if (rootCreated) {
      try { rmdirSync(samples); }
      catch (error) { if (error.code!=="ENOTEMPTY") throw error; }
    }
  }
}
