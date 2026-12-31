// Run against a local build with the smooth fixture. Observe canvas timestamps
// once per display callback, not the number of decoder callbacks.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {chromium} from "playwright";
import {angleRenderer} from "../lib/native-gpu.mjs";
import digests from "../../src/showcase/streamDigests.json" with {type:"json"};
import reference from "../../../../docs/perf/2026-12-31/dual-30/reference.json" with {type:"json"};

const base = new URL(process.env.APP_URL ?? "http://127.0.0.1:5183/");
const seconds = Number(process.env.SECONDS_TO_PLAY ?? 14);
const level = process.env.STREAM_LEVEL ?? "smooth";
assert.ok(seconds>=2 && seconds<=120 && Object.hasOwn(digests,level) && level!=="light");
assert.ok(["127.0.0.1","localhost","[::1]"].includes(base.hostname),"use the local sample server");
const file=new URL("../../.dev-samples/showcase/stream-"+level+".xvp",import.meta.url);
const recording=readFileSync(file);
const sha256=createHash("sha256").update(recording).digest("hex");
// The current CLI records a new converter version in the bundle metadata.
// Pin both reviewed packages. Compare captures with identical SHA-256 only.
const reviewed=level==="smooth" ? [digests.smooth,reference.playback] : [digests[level]];
assert.ok(reviewed.some(d=>d.bytes===recording.length && d.sha256===sha256),
  "the benchmark requires the reviewed local recording");
base.search=new URLSearchParams({sample:"streaming",level,lang:"zh",t:"3"});
const browser=await chromium.launch({channel:"chrome",headless:false});
try {
  const viewport={width:1600,height:950};
  const page=await browser.newPage({viewport});
  const errors=[];
  let bytes=0,requests=0;
  page.context().on("response",response=>{
    if(response.url().endsWith("/stream-"+level+".xvp") && response.request().method()==="GET") {
      bytes+=Number(response.headers()["content-length"]??0);
      requests++;
    }
  });
  page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(()=>{
    window.initial=[];
    window.decodeTimes=[];
    window.keyTimes=[];
    // Observe decoder-owned outputs independently from transient clones.
    // A weak set keeps this probe from extending any VideoFrame lifetime.
    const outputs=new WeakSet();
    const handles=window.handles={live:0,peak:0,clones:0};
    const {clone,close}=VideoFrame.prototype;
    VideoFrame.prototype.clone=function(){
      const copy=clone.call(this);
      if(outputs.has(this))handles.clones++;
      return copy;
    };
    VideoFrame.prototype.close=function(){
      if(outputs.delete(this))handles.live--;
      close.call(this);
    };
    window.heldMs=window.repaidMs=0;
    window.__xvReplayTiming=(stage,ms)=>{
      if(stage==="gate") window.heldMs+=ms;
      if(stage==="decoderRecovery") window.repaidMs+=ms;
    };
    window.VideoDecoder=class extends VideoDecoder {
      constructor(init) {
        const pending=new Map(), keys=new Set();
        super({...init, output:frame=>{
          const start=pending.get(frame.timestamp);
          if(start!==undefined) {
            const delay=performance.now()-start;
            window.decodeTimes.push(delay);
            if(keys.delete(frame.timestamp))window.keyTimes.push(delay);
          }
          pending.delete(frame.timestamp);
          outputs.add(frame);
          handles.peak=Math.max(handles.peak,++handles.live);
          init.output(frame);
        }});
        this.sent=pending;
        this.keys=keys;
      }
      decode(chunk) {
        if(chunk.type==="key")this.keys.add(chunk.timestamp);
        this.sent.set(chunk.timestamp,performance.now());
        super.decode(chunk);
      }
      reset() { this.sent.clear(); this.keys.clear(); super.reset(); }
    };
    const seen=new Set();
    const observer=new MutationObserver(records=>{
      for(const {target} of records) {
        const id=target.closest("[data-camera]")?.dataset.camera;
        if(!id || seen.has(id) || !target.dataset.ptsUs)continue;
        seen.add(id);
        window.initial.push([performance.now(),Number(target.dataset.ptsUs)]);
      }
      if(seen.size===9) observer.disconnect();
    });
    observer.observe(document,{subtree:true,attributes:true,attributeFilter:["data-pts-us"]});
  });
  await page.goto(base.href);
  await page.waitForFunction(()=>window.initial.length===9 &&
    document.querySelectorAll("[data-camera] canvas[data-pts-us]").length===9 &&
    Number(document.querySelector("[data-scene-points]")?.dataset.scenePoints)>0);
  await page.waitForTimeout(500);
  const cdp=await page.context().newCDPSession(page);
  const usage=async()=>{
    const {usedSize,backingStorageSize}=await cdp.send("Runtime.getHeapUsage");
    return {jsMB:Math.round(usedSize/1e4)/100,backingMB:Math.round(backingStorageSize/1e4)/100};
  };
  const startHeap=await usage();
  const result=await page.evaluate(async ({seconds,level30})=>{
    const cameras=Array.from(document.querySelectorAll("[data-camera] canvas[data-pts-us]"));
    const scene=document.querySelector("[data-scene-points]");
    const clock=document.querySelector(".xv-player__time");
    const lapse=Number.parseFloat(document.querySelector(".xv-player__dur").textContent.replace("/","").trim());
    const head=()=>parseFloat(clock.textContent);
    const pts=()=>cameras.map(c=>(Number(c.dataset.ptsUs)-1700000000000000)/1000);
    let last=pts(), clockLast=head(), laps=0;
    const first=clockLast, content=Number(scene.dataset.mediaContentFrames);
    const laneGaps=cameras.map(()=>[]),gaps=[],skews=[],delays=[],submits=[],raf=[],updates=cameras.map(()=>0);
    const wraps=cameras.map(()=>0), terminal=cameras.map(()=>0), skewBins=Array(12).fill(0);
    let mixed=0;
    const heapSamples=[];
    const handles=window.handles;
    let handleSamples=0;
    let hiddenSamples=0;
    handles.peak=handles.live;
    handles.clones=0;
    window.decodeTimes.length=0;
    window.keyTimes.length=0;
    const start=performance.now(), at=cameras.map(()=>start);
    let end=start;
    document.querySelector('button[aria-label="播放"]').click();
    await new Promise(resolve=>{
      function tick(){
        const now=performance.now();
        handleSamples+=handles.live;
        if(document.hidden)hiddenSamples++;
        if(now-start>=1000*(heapSamples.length+1))heapSamples.push(performance.memory.usedJSHeapSize/1e6);
        raf.push(now-end); end=now;
        const current=head(),times=pts();
        if(clockLast-current>lapse/2)laps++;
        clockLast=current;
        const wrap=ms=>ms-Math.round(ms/(lapse*1000))*lapse*1000;
        const relative=times.map(time=>wrap(current*1000-time));
        skews.push(Math.max(...relative)-Math.min(...relative));
        if(skews.at(-1)>1) skewBins[Math.floor(current)]++;
        delays.push(...relative.map(Math.abs));
        times.forEach((time,i)=>{
          if(time===last[i])return;
          if(last[i]-time>lapse*500) {
            wraps[i]++;
            if(level30 && Math.round(last[i]*.03)===359) terminal[i]++;
          }
          updates[i]++;
          laneGaps[i].push(now-at[i]);
          gaps.push(now-at[i]);at[i]=now;
          submits.push(Number(cameras[i].dataset.mediaSubmitMs));
        });
        if(Math.max(...wraps)!==Math.min(...wraps)) mixed++;
        last=times;
        if(now-start<seconds*1000)requestAnimationFrame(tick);
        else resolve();
      }
      requestAnimationFrame(tick);
    });
    const round=n=>Math.round(n*100)/100;
    function stats(values){
      values.sort((a,b)=>a-b);
      return {p95:round(values[Math.ceil(values.length*.95)-1]),p99:round(values[Math.ceil(values.length*.99)-1]),max:round(values.at(-1))};
    }
    const elapsed=(end-start)/1000;
    return {initial:window.initial.map(([ms,pts])=>[Math.round(ms),pts]),elapsed:round(elapsed),
      progress:round(clockLast-first+laps*lapse),laps,updates,hz:updates.map(n=>round(n/elapsed)),
      wraps,terminal,mixed,skewBins,samples:skews.length,hiddenSamples,gateMs:round(window.heldMs),repaidMs:round(window.repaidMs),
      decodeMs:stats(window.decodeTimes),decoded:window.decodeTimes.length,
      keyDecodeMs:window.keyTimes.length ? stats(window.keyTimes) : null,decodedKeys:window.keyTimes.length,
      laneGapsMs:laneGaps.map(stats),gapMs:stats(gaps),over100ms:gaps.filter(n=>n>100).length,skewMs:stats(skews),headErrorMs:stats(delays),
      displayTickMs:stats(raf),submitMs:stats(submits),sceneHz:round((Number(scene.dataset.mediaContentFrames)-content)/elapsed),
      points:Number(scene.dataset.scenePoints),backends:[...new Set(cameras.map(c=>c.dataset.mediaBackend))],
      original:cameras.every(c=>c.width===1920&&c.height===1080&&c.isConnected),
      heapMB:round(performance.memory.usedJSHeapSize/1e6),heapSampleMB:stats(heapSamples),
      decoderHandles:{...handles,meanAtRefresh:round(handleSamples/raf.length)}};
  },{seconds,level30:level==="smooth"});
  const endHeap=await usage();
  // Keep forced GC outside the measured interval. Retained JS and backing
  // stores are separate from decoder/GPU surfaces and worker heaps.
  await cdp.send("HeapProfiler.collectGarbage");
  const retainedHeap=await usage();
  await cdp.detach();
  console.log(JSON.stringify({level,sha256,browser:browser.version(),renderer:await angleRenderer(browser),viewport,requests,bytes,...result,
    memory:{startHeap,endHeap,retainedHeap}}));
  assert.ok(requests>0 && bytes>0);
  assert.equal(result.points,level==="stress"?100000:10000);
  if(result.backends.includes("2d")) {
    // Check real pixels after timing, keeping readbacks out of playback.
    const rendered=await page.locator('[data-camera] canvas[data-media-backend="2d"]').evaluateAll(nodes=>
      nodes.every(canvas=>{
        const small=document.createElement("canvas");
        small.width=32; small.height=18;
        const ctx=small.getContext("2d");
        ctx.drawImage(canvas,0,0,32,18);
        const rgba=ctx.getImageData(0,0,32,18).data;
        return new Set(new Uint32Array(rgba.buffer)).size>16;
      }));
    assert.ok(rendered,"a camera has no visible image");
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(result.initial.map(r=>r[1]),Array(9).fill(1700000003000000));
  assert.ok(result.original && result.updates.every(n=>n>0) && result.progress>0 && result.sceneHz>0);
} finally { await browser.close(); }
