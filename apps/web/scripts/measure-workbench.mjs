// Short playback probe on the public recording. Start the Vite server on port 5183 first.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {loadavg} from "node:os";
import {chromium} from "playwright";

const browser = await chromium.launch();
const viewport = {width:1440, height:900};
const source = "http://localhost:5183/?pkg=/samples/drive&lang=zh&theme=dark&skin=studio";
const manifest = readFileSync(new URL("../public/samples/drive/manifest.json",import.meta.url));
const environment = {
  browser:browser.version(), viewport, headless:true, source,
  manifestSha256:createHash("sha256").update(manifest).digest("hex"),
  network:"loopback, no throttling, Vite", cache:"new browser context per run, OS cache uncontrolled",
  load1m:loadavg()[0], governor:"unknown", concurrentWork:"uncontrolled",
};
try { environment.governor = readFileSync("/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor","utf8").trim(); }
catch { /* not available on all platforms */ }

async function measure(desk) {
  const page = await browser.newPage({viewport, locale:"zh-CN"});
  try {
    const errors = [];
    page.on("pageerror",e=>errors.push(e.message));
    const session = await page.context().newCDPSession(page);
    await session.send("Network.enable");
    let encodedBytes = 0;
    session.on("Network.loadingFinished",e=>encodedBytes+=e.encodedDataLength);
    // Observe from navigation start. Timing indicates PTS publication, not physical display latency.
    await page.addInitScript(()=>{
      window.wallTimes={};
      function sample(){
        const times=window.wallTimes;
        const cells=document.querySelectorAll(".xv-wall [data-camera] [data-pts-us]");
        if(cells.length) times.firstMs ??= Math.round(performance.now());
        if(cells.length===6) times.allMs=Math.round(performance.now());
        else if(performance.now()<30000) requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    });
    await page.goto(source+"&desk="+desk);
    await page.waitForFunction(()=>window.wallTimes.allMs);
    const result=await page.evaluate(async()=>{
      const getFrames=()=>Array.from(document.querySelectorAll(".xv-wall [data-camera]"),cell=>({
        id:cell.dataset.camera, pts:Number(cell.querySelector("[data-pts-us]")?.dataset.ptsUs)
      }));
      const initial=getFrames();
      const baseUs=initial[0].pts;
      const state=new Map(initial.map(({id,pts})=>[id,{pts,count:0,backward:0,gap:0,at:0}]));
      const offsets=[], spreads=[];
      const time=()=>parseFloat(document.querySelector(".xv-player__time").textContent);
      const toggle=()=>document.querySelector(".xv-player__btn--primary").click();
      const scene=document.querySelector("[data-scene-backend]");
      const start=performance.now();
      let missing=0, ticks=0, sceneMissing=0;
      toggle();
      while(performance.now()-start<12000){
        await new Promise(requestAnimationFrame);
        ++ticks;
        const elapsed=performance.now()-start, head=time(), frames=getFrames();
        if(!scene?.isConnected) ++sceneMissing;
        if(frames.length!==6||frames.some(f=>!Number.isFinite(f.pts))){ ++missing; continue; }
        const video=[];
        for(const {id,pts} of frames){
          const item=state.get(id);
          if(pts!==item.pts){
            if(pts<item.pts) ++item.backward;
            item.count++;
            item.gap=Math.max(item.gap,elapsed-item.at);
            item.at=elapsed;
            item.pts=pts;
          }
          if(id.startsWith("v")) video.push((pts-baseUs)/1000-head*1000);
        }
        if(head>0.5 && video.length===4){
          offsets.push(Math.max(...video.map(Math.abs)));
          spreads.push(Math.max(...video)-Math.min(...video));
        }
      }
      const ms=performance.now()-start, playheadS=time();
      toggle();
      const p95=xs=>xs.length ? Math.round(xs.sort((a,b)=>a-b)[Math.ceil(xs.length*0.95)-1]) : null;
      return {
        ...window.wallTimes, renderer:scene?.dataset.sceneBackend,
        wallMs:Math.round(ms), playheadS, ticks, missing, sceneMissing,
        videoWorstAbsoluteOffsetP95Ms:p95(offsets), videoSpreadP95Ms:p95(spreads),
        feeds:[...state].map(([id,x])=>({
          id,hz:Number((1000*x.count/ms).toFixed(2)),backward:x.backward,maxGapMs:Math.round(Math.max(x.gap,ms-x.at))
        })),
      };
    });
    const heap=await session.send("Runtime.getHeapUsage");
    return {desk,...result,encodedBytes,jsHeapEndBytes:heap.usedSize,errors};
  } finally { await page.close(); }
}
try {
  const runs=[];
  for(const desk of ["engineering","focus"]) runs.push(await measure(desk));
  console.log(JSON.stringify({environment,runs},null,2));
  for(const run of runs){
    assert.deepEqual(run.errors,[]);
    assert.equal(run.feeds.length,6);
    assert.ok(run.feeds.every(f=>f.hz>0 && !f.backward));
    assert.equal(run.missing,0);
    assert.equal(run.sceneMissing,0);
    assert.ok(run.playheadS>0 && run.videoSpreadP95Ms!==null);
  }
} finally { await browser.close(); }
