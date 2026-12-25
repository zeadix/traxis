import assert from "node:assert/strict";
import { chromium } from "playwright";
import { rawWindows } from "./lib/indexed-mcap.mjs";
import { dismissLaunch } from "./lib/launch.mjs";

const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1400,height:930}});
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(()=>{
    const stats = window.jobs = {workers:0,active:0,peak:0,total:0,released:0};
    window.Worker = class extends Worker {
      constructor(url,options) {
        super(url,options);
        if (!String(url).includes("mcapConvert.worker")) return;
        stats.workers++;
        let timer;
        this.postMessage = (...args) => {
          stats.total++;
          stats.peak = Math.max(stats.peak,++stats.active);
          this.addEventListener("message",()=>{stats.active--;}, {once:true});
          // Make overlapping conversions deterministic on fast machines.
          timer = setTimeout(()=>super.postMessage(...args),60);
        };
        this.terminate = () => {
          clearTimeout(timer);
          stats.released++;
          super.terminate();
        };
      }
    };
  });
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183")+"/?lang=zh");
  await dismissLaunch(page);
  await page.waitForFunction(()=>window.__xvOpenConvertedFile);
  const count = 9;
  await page.locator(".xv-recording-tools input").setInputFiles({
    name:"windows.mcap", mimeType:"application/octet-stream", buffer:rawWindows(count)
  });
  const images = page.locator("[data-camera] img");
  await page.waitForFunction(()=>document.querySelectorAll("[data-camera] img[data-pts-us]").length===2);
  assert.equal(await page.locator("[data-camera]").count(),2);
  const pixels = () => images.evaluateAll(items => items.map(img => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img,0,0);
    const rgb = ctx.getImageData(0,0,2,1).data;
    return [img.naturalWidth,img.naturalHeight,rgb[0],rgb[4]];
  }));
  assert.deepEqual(await pixels(),[[2,1,0,255],[2,1,0,255]]);
  await page.locator(".xv-panel-kind--raw select").first().selectOption("4");
  await page.waitForFunction(()=>window.__xvScene?.meshes.cube.opaque.count===2 &&
    document.querySelector(".xv-panel-kind--raw pre"));
  await page.locator('button[aria-label="循环播放"][aria-pressed="true"]').click();
  const play = page.locator('button[aria-label="播放"]').first();
  await page.evaluate(()=>{
    const state = window.clock = {positions:[],times:[new Set(),new Set()],held:[],blank:0,seq:new Set(),expired:false};
    const start = performance.now();
    const observe = () => {
      const t = parseFloat(document.querySelector(".xv-player__time").textContent);
      if(t>0 && !state.begin)state.begin=performance.now();
      state.positions.push(t);
      const imgs = [...document.querySelectorAll("[data-camera] img")];
      imgs.forEach((el,i)=>state.times[i].add(Number(el.dataset.ptsUs)));
      const raw = document.querySelector(".xv-panel-kind--raw");
      const cubes = window.__xvScene?.meshes.cube.opaque.count;
      const seq = raw.querySelector("[data-raw-seq]")?.dataset.rawSeq;
      if (seq) state.seq.add(+seq);
      if (imgs.length!==2 || imgs.some(el=>!el.naturalWidth || !el.naturalHeight || !el.dataset.ptsUs) ||
          !raw?.querySelector("pre") || (t<1.90 && !cubes)) state.blank++;
      if (t>0.4 && t<0.78 && cubes===1) state.expired=true;
      if (t>=1 && t<1.19) state.held.push(document.querySelectorAll("[data-camera] img")[1]?.dataset.ptsUs);
      if(t<2.08 && performance.now()-start<10000) requestAnimationFrame(observe);
      else state.duration = performance.now()-state.begin;
    };
    observe();
  });
  await play.click();
  await page.waitForFunction(()=>window.clock.duration>0 && document.querySelector('button[aria-label="播放"]'),null,{timeout:12000});
  await page.waitForFunction(()=>[...document.querySelectorAll("[data-camera] img")].every(img=>img.dataset.ptsUs==="3080000"));
  assert.deepEqual(await page.evaluate(()=>({
    blank:window.clock.blank, seq:[...window.clock.seq], expired:window.clock.expired,
    remaining:window.__xvScene.meshes.cube.opaque.count
  })),{blank:0,seq:[0,10,19,24],expired:true,remaining:0});
  const result = await page.evaluate(()=>{
    const {positions,times,duration} = window.clock;
    return {duration,frames:times.map(s=>s.size),held:[...new Set(window.clock.held)],monotone:positions.every((n,i)=>!i||n>=positions[i-1]),...window.jobs};
  });
  assert.ok(result.monotone);
  assert.equal(result.total,count);
  assert.equal(result.workers,2);
  assert.equal(result.peak,2);
  assert.equal(result.active,0);
  assert.deepEqual(result.held,["1880000"]);
  assert.ok(result.frames.every(n=>n>=count*2));
  assert.ok(Math.abs(result.duration-2080)<200,JSON.stringify(result));
  await page.waitForFunction(()=>window.jobs.released===window.jobs.workers,null,{timeout:6000});
  // An explicit jump to the empty page cannot borrow the end of playback.
  const target = page.locator('.xv-mcap-nav input[type="number"]');
  await target.fill("1.04");
  await target.press("Enter");
  await page.waitForFunction(()=>window.__xvPkg.start_time_ns()===1960000000 &&
    !document.querySelector(".xv-panel-kind--raw pre") &&
    !document.querySelectorAll("[data-camera] img")[1]?.dataset.ptsUs);
  assert.equal(await page.evaluate(()=>window.__xvPkg.latest_log_time(4,2040000000)),-1);
  await target.fill("0");
  await target.press("Enter");
  await page.waitForFunction(()=>window.__xvScene?.meshes.cube.opaque.count===2 &&
    document.querySelector(".xv-panel-kind--raw pre") &&
    document.querySelectorAll("[data-camera] img[data-pts-us]").length===2);
  assert.deepEqual(errors,[]);
  console.log("OK bounded MCAP prefetch, continuous clock and two UYVY layouts",result.duration,result.frames);
} finally { await browser.close(); }
