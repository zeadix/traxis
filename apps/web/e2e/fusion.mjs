/** Local multi-camera replay, including calibrated overlays, lookahead and shutdown. */
import { showSidebar } from "./lib/sidebar.mjs";
import assert from "node:assert/strict";
import {chromium} from "playwright";

const base=process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser=await chromium.launch({args:["--enable-unsafe-swiftshader"]});
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[],requests=[],workers=[];
  page.setDefaultTimeout(15000);
  page.on("pageerror",error=>errors.push(error.message));
  page.on("request",r=>{if(new URL(r.url()).pathname.startsWith("/samples/")) requests.push(r.url());});
  page.on("worker",w=>{if(/(cityCamera|lidar)\.worker/.test(w.url())) workers.push(w);});
  const at=s=>page.locator(s);
  const url=new URL("/?sample=fusion&lang=zh&theme=dark",base).href;
  const moment=i=>at('[data-moment="'+i+'"]');
  const wheel=stopped=>at('.pr-road[data-steering-focus=true] canvas[aria-label*="'+
    (stopped?"32.0°":"0.0°")+'"][aria-label*="'+(stopped?"0.0":"17.3")+' km/h"]').waitFor();
  const layout=i=>at('[data-demo-layout="demo:fusion:'+i+'"]');
  const exposure=ns=>page.waitForFunction(ns=>{
    const cells=[...document.querySelectorAll("[data-camera]")];
    return window.__xvSceneRef?.points?.vertexCount>200000 && cells.length===4 && cells.every(cell=>{
      const img=cell.querySelector("[data-media-kind]");
      return img?.naturalWidth===800 && img.naturalHeight===450 && img.dataset.logNs===String(ns) &&
        cell.querySelector("[data-projection-ns]")?.dataset.projectionNs===String(ns) &&
        cell.querySelector(".xv-wireframes")?.dataset.calibration===cell.dataset.topic.replace(/\/image$/,"/camera_info");
    });
  },ns);
  await page.goto(url);
  await exposure(3e9);
  await wheel(false);
  assert.equal(workers.length,2);
  const count=()=>page.evaluate(()=>window.__xvSceneRef.points.vertexCount);
  const camera=()=>page.evaluate(()=>window.__xvCamera.target);
  assert.deepEqual(await camera(),[9,1.45,1.3]);
  const first=await count();
  const actors=()=>at("[data-camera]").evaluateAll(cells=>cells.map(c=>
    Array.from(c.querySelectorAll("rect[data-entity]"),r=>r.dataset.entity)));
  const initial=await actors();
  assert.ok(["express","following","walker-left","adjacent"].every((id,i)=>initial[i].includes(id)));
  await at('[data-panel-type="plot"] [data-plot-count]').first().waitFor();
  const sample=()=>page.evaluate(()=>Array.from(window.__xvSceneRef.points.vertexData.slice(0,3)));
  const xyz=await sample();
  const select=at("select[data-fixed-frame]");
  await select.selectOption("front_optical");
  await page.waitForFunction(a=>window.__xvSceneRef?.points?.vertexCount>200000 &&
    window.__xvSceneRef.points.vertexData[0]!==a[0],xyz);
  assert.equal(await count(),first);
  await select.selectOption("base_link");
  await page.waitForFunction(a=>a.every((x,i)=>window.__xvSceneRef?.points?.vertexData[i]===x),xyz);
  for (const [i,seconds] of [[2,24],[1,14],[0,3]]) {
    await moment(i).click();
    await exposure(seconds*1e9);
    await wheel(i===1);
    assert.deepEqual(await camera(),[9,1.45,1.3]);
    if(i===2) assert.ok((await actors())[2].includes("sedan"));
    if(i===1) assert.ok((await actors())[0].includes("crosswalk"));
    if(i!==0) assert.notEqual(await count(),first);
  }
  assert.deepEqual(await actors(),initial);
  assert.equal(await count(),first);
  const play=at(".xv-player__center button[aria-keyshortcuts=Space]").first();
  const loop=process.env.XV_FUSION_LOOP==="1";
  if (loop) {
    await page.goto(url+"&t=0");
    await exposure(0);
  }
  await page.evaluate(loop=>{
    const r=window.fusionReport={frames:[],empty:0,mismatch:0,stop:false,maxGap:0,cloudChanges:0};
    let last, previous, start;
    function observe(now){
      if (r.stop) return;
      const cells=[...document.querySelectorAll("[data-camera]")];
      const times=cells.map(c=>c.querySelector("[data-media-kind]")?.dataset.logNs);
      const data=window.__xvSceneRef?.points?.vertexData;
      if (data && data!==previous) r.cloudChanges++;
      previous=data;
      if (!window.__xvSceneRef?.points?.vertexCount || cells.length!==4 ||
          cells.some(c=>!c.querySelector("img")?.naturalWidth)) r.empty++;
      if (cells.some((c,i)=>times[i]!==times[0] ||
          c.querySelector("[data-projection-ns]")?.dataset.projectionNs!==times[i])) r.mismatch++;
      const index=Number(times[0])/1e8;
      if (index!==r.frames.at(-1)) {
        if (loop && index<r.frames.at(-1)) {r.stop=true;r.durationMs=now-start;return;}
        start??=now;
        if (last) r.maxGap=Math.max(r.maxGap,now-last);
        last=now;
        r.frames.push(index);
      }
      requestAnimationFrame(observe);
    }
    requestAnimationFrame(observe);
  },loop);
  await play.click();
  await page.waitForFunction(loop=>loop ? window.fusionReport.stop : window.fusionReport.frames.length>=10,loop,{timeout:loop?55000:15000});
  await play.click();
  const stats=await page.evaluate(()=>{window.fusionReport.stop=true;return window.fusionReport;});
  assert.equal(stats.empty,0);
  assert.equal(stats.mismatch,0);
  assert.ok(stats.cloudChanges>=10);
  assert.ok(stats.frames.every((f,i)=>Number.isInteger(f) && (!i || f>stats.frames[i-1])));
  if (loop) {
    console.log("1× fusion loop",browser.version(),await at(".xv-scene").getAttribute("data-scene-backend"),
      {...stats,frames:stats.frames.length});
    assert.deepEqual(stats.frames,Array.from({length:300},(_,i)=>i));
  }
  await page.evaluate(()=>{for (const i of [2,0,2,1]) document.querySelector('[data-moment="'+i+'"]').click();});
  await exposure(14e9);
  const person=at('[data-camera] [data-entity=crosswalk]').first();
  await person.press("Enter");
  await at('[data-camera] [data-entity=crosswalk][aria-pressed=true]').waitFor();
  await showSidebar(page, "layouts");
  await layout(1).click();
  await at('[data-panel-type=image] [data-log-ns="14000000000"]').waitFor();
  await at('[data-panel-type=image] [data-entity=crosswalk]').waitFor();
  await wheel(true);
  await layout(0).click();
  await exposure(14e9);
  assert.deepEqual(requests,[]);
  const active=workers.slice(-2);
  const closed=Promise.all(active.map(w=>new Promise(r=>w.once("close",r))));
  await at("[data-launch-home]").click();
  await at('[data-sample-id="aeb"]').click();
  await at('[data-demo-project="aeb"]').waitFor();
  await showSidebar(page, "layouts");
  await at('[data-demo-layout="demo:aeb:0"]').waitFor();
  await Promise.race([closed,page.waitForTimeout(3000).then(()=>{throw Error("workers leaked");})]);

  // A WebView without a worker JPEG encoder must still show the four views.
  await page.addInitScript(()=>{
    const Worker=window.Worker;
    window.Worker=class extends Worker {
      constructor(url,options){
        if(String(url).includes("cityCamera.worker")) throw Error("unsupported worker");
        super(url,options);
      }
    };
  });
  const previousWorkers=workers.length;
  await page.goto(url);
  await exposure(3e9);
  assert.deepEqual(workers.slice(previousWorkers).map(w=>w.url().includes("lidar.worker")),[true]);
  assert.deepEqual(await actors(),initial);
  assert.deepEqual(errors,[]);
  console.log("PASS fusion: calibration, TF, seeks, playback, layouts, release and fallback",{...stats,frames:stats.frames.length});
} finally {
  await browser.close();
}
