/** Fully generated street survey. No XVP/MCAP, external site or recording required. */
import { showSidebar } from "./lib/sidebar.mjs";
import assert from "node:assert/strict";
import {chromium} from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch({args:["--enable-unsafe-swiftshader"]});
try {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(15000);
  const errors=[], requests=[], workers=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(new URL(r.url()).pathname.startsWith("/samples/"))requests.push(r.url());});
  page.on("worker",worker=>{if(worker.url().includes("lidar.worker"))workers.push(worker);});
  const at = s=>page.locator(s);
  const moment = i=>at('[data-moment="'+i+'"]');
  const wheel = stopped=>at('.pr-road[data-steering-focus=true] canvas[aria-label*="'+
    (stopped?"32.0°":"0.0°")+'"][aria-label*="'+(stopped?"0.0":"17.3")+' km/h"]').waitFor();
  const points = ()=>page.evaluate(()=>window.__xvSceneRef.points.vertexCount);
  const waitScan = (previous=0)=>page.waitForFunction(n=>{
    const count = window.__xvSceneRef?.points?.vertexCount;
    return count>200000 && count!==n;
  },previous);

  await page.goto(new URL("/?sample=lidar&lang=zh",base).href);
  await waitScan();
  await wheel(false);
  assert.equal(workers.length,1);
  const closed = new Promise(resolve=>workers[0].once("close",resolve));
  assert.equal(await at('[data-panel-type="scene3d"]').count(),1);
  assert.equal(await moment(0).getAttribute("aria-pressed"),"true");
  assert.ok(await at("[data-cloud-legend=intensity]").isVisible());
  const initial=await points();
  const view=()=>page.evaluate(()=>window.__xvCamera.target);
  const camera=await view();
  assert.deepEqual(camera,[9,1.45,1.3]);
  for (const i of [1,2,0]) {
    const count=await points();
    await moment(i).click();
    await waitScan(count);
    await wheel(i===1);
    assert.equal(await moment(i).getAttribute("aria-pressed"),"true");
    assert.deepEqual(await view(),camera);
  }
  assert.equal(await points(),initial);
  await showSidebar(page, "layouts");
  await at('[data-demo-layout="demo:lidar:1"]').click();
  await at("[data-cloud-legend=z]").waitFor();
  await wheel(false);
  await at('[data-panel-type="plot"] [data-plot-count]').first().waitFor();
  assert.equal(await points(),initial);

  const play = at(".xv-player__center button[aria-keyshortcuts=Space]").first();
  await page.evaluate(()=>{
    const samples = window.cloudObservations={unique:0,empty:0,stop:false};
    let previous;
    function tick(){
      if (samples.stop) return;
      const data = window.__xvSceneRef?.points;
      if(!data?.vertexCount) samples.empty++;
      else if (previous!==data.vertexData) samples.unique++;
      previous=data?.vertexData;
      requestAnimationFrame(tick);
    }
    tick();
  });
  await play.click();
  await page.waitForFunction(()=>window.cloudObservations.unique>=6);
  await play.click();
  const playback=await page.evaluate(()=>{
    window.cloudObservations.stop=true;
    return window.cloudObservations;
  });
  assert.equal(playback.empty,0);
  assert.deepEqual(await view(),camera);
  await page.setViewportSize({width:420,height:800});
  await at("canvas.xv-scene-canvas").waitFor();
  assert.ok((await at("canvas.xv-scene-canvas").boundingBox()).height>100);
  await page.setViewportSize({width:1440,height:900});
  assert.deepEqual(requests,[]);
  await at("[data-launch-home]").click();
  await at('[data-sample-id="aeb"]').click();
  await at('[data-demo-project="aeb"]').waitFor();
  await showSidebar(page, "layouts");
  await at('[data-demo-layout="demo:aeb:0"]').waitFor();
  await Promise.race([closed,page.waitForTimeout(3000).then(()=>{throw Error("worker still active after close");})]);
  if (process.env.XV_LIDAR_LOOP === "1") {
    // Optional 1× render check. Do not infer visible scans just from a moving playhead.
    await page.goto(new URL("/?sample=lidar&t=0&lang=zh&theme=dark",base).href);
    await waitScan();
    await page.evaluate(()=>{
      const ds=window.__xvPkg;
      const read=ds.preparedCloud.bind(ds);
      const result=window.loopReport={frames:[0],empty:0,done:false,maxGap:0};
      let current=0, lastTime=0, previous=window.__xvSceneRef.points.vertexData;
      ds.preparedCloud=(id,ns)=>{
        const sample=read(id,ns);
        if (sample) current=Math.floor(ns/ds.samplePeriodNs);
        return sample;
      };
      function observe(now){
        const points=window.__xvSceneRef?.points;
        if (!points?.vertexCount) result.empty++;
        else if (previous!==points.vertexData) {
          previous=points.vertexData;
          if (current<result.frames.at(-1)) {result.done=true;return;}
          if (current!==result.frames.at(-1)) {
            if (lastTime) result.maxGap=Math.max(result.maxGap,now-lastTime);
            result.frames.push(current);
            lastTime=now;
          }
        }
        requestAnimationFrame(observe);
      }
      requestAnimationFrame(observe);
    });
    await play.click();
    await page.waitForFunction(()=>window.loopReport.done,null,{timeout:44000});
    const stats=await page.evaluate(()=>window.loopReport);
    console.log("1× loop",browser.version(),await at(".xv-scene").getAttribute("data-scene-backend"),
      {frames:stats.frames.length,empty:stats.empty,maxGapMs:stats.maxGap});
    assert.equal(stats.empty,0);
    assert.deepEqual(stats.frames,Array.from({length:300},(_,i)=>i));
  }
  assert.deepEqual(errors,[]);
  console.log("PASS LiDAR, both layouts, seek, playback, compact size and worker release",initial,playback);
} finally {
  await browser.close();
}
