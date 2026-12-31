import { displayedPixels } from "./helpers/canvas.mjs";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { packets } from "./lib/annexb.mjs";
import { cameraRecording } from "./lib/indexed-mcap.mjs";

const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1400,height:930}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183")+"/?lang=zh");
  await page.waitForFunction(()=>window.__xvOpenConvertedFile);
  const payload = cameraRecording(packets);
  await page.evaluate(raw=>{
    const transfer=new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(raw)], "cameras.mcap"));
    window.dispatchEvent(new DragEvent("drop",{dataTransfer:transfer,cancelable:true}));
  }, Array.from(payload));
  const cameras = page.locator("[data-camera] canvas[data-pts-us]");
  try {
    await page.waitForFunction(()=>document.querySelectorAll("[data-camera] canvas[data-pts-us]").length===2 &&
      document.querySelector("[data-scene-points]")?.dataset.scenePoints==="3",null,{timeout:12000});
  } catch (e) {
    console.log(errors, await page.evaluate(()=>[document.body.innerText.slice(-600),window.__xvPkg?.channels_json()?.slice(0,850)]));
    throw e;
  }
  // The lazy recommendation bar resizes both cameras after their first PTS.
  // Wait for the timeline and camera resize observers before either capture.
  await page.locator("[data-device-suggestion]").waitFor({timeout:12000});
  await page.evaluate(() => document.fonts.ready);
  const pixels = async () => {
    await page.waitForFunction(async () => {
      const bounds = () => [...document.querySelectorAll("[data-camera] canvas[data-pts-us]")]
        .map(c => c.getBoundingClientRect());
      const first = bounds();
      if (first.length !== 2 || first.some(b => !b.width || !b.height)) return false;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return JSON.stringify(first) === JSON.stringify(bounds());
    }, null, {timeout:5000});
    const frames = [];
    for (const canvas of await cameras.all()) {
      const {width,height,pts,colors,sha256} = await displayedPixels(canvas, {digest:true});
      assert.match(sha256,/^[0-9a-f]{64}$/);
      frames.push([width,height,pts,colors,sha256,await canvas.boundingBox()]);
    }
    assert.equal(frames.length,2);
    return frames;
  };
  const start=await pixels();
  assert.ok(start.every(([w,h,t,n])=>w===64 && h===48 && t==="1000000" && n>4));
  await page.locator('button[aria-label="播放"]').click();
  await page.waitForFunction(()=>[...document.querySelectorAll("[data-camera] canvas")].filter(c=>+c.dataset.ptsUs>=1400000).length===2,null,{timeout:5000});
  await page.locator('button[aria-label="暂停"]').click();
  await page.keyboard.press("Home");
  await page.waitForFunction(()=>[...document.querySelectorAll("[data-camera] canvas")].filter(c=>+c.dataset.ptsUs===1000000).length===2,null,{timeout:5000});
  assert.deepEqual(await pixels(),start);
  // Dense one-sample chunks. The first 64 cover < 1 s, so the first
  // window extends to chunk 100. Chunk 101 is a delta frame, so the
  // second window needs the decoder and reference frames from the first.
  const sequence = Array.from({ length: 202 }, (_,i) => packets[i % packets.length]);
  await page.locator(".xv-recording-tools input").setInputFiles({
    name: "dense.mcap", mimeType: "application/octet-stream",
    buffer: cameraRecording(sequence, { perMessage: true, transforms: true, stepNs: 10000000n }),
  });
  await page.waitForFunction(() => window.__xvPkg?.message_count() === 306 &&
    document.querySelectorAll("[data-camera] canvas[data-pts-us]").length === 2 &&
    document.querySelector("[data-scene-points]")?.dataset.scenePoints === "3");
  assert.equal(await page.locator(".xv-mcap-nav input[type=range]").count(),0);
  const timeline = page.locator("canvas.xv-timeline");
  assert.equal(await timeline.getAttribute("aria-valuemax"), "2.01");
  await page.locator(".xv-panel-kind--scene3d .xv-panel-settings-btn").first().click();
  await page.locator(".xv-layer-tree").waitFor();
  await page.locator(".xv-scene-style [data-scene-backdrop]").waitFor({state:"attached"});
  const choices = () => page.evaluate(() => [...document.querySelectorAll(
    ".xv-layer-tree label, .xv-settings-drawer select option, [data-scene-channel] option"
  )].map(el=>[el.title,el.textContent]));
  const initialChoices = await choices();
  assert.ok(initialChoices.some(([title])=>title?.includes("/pose") && title.includes("FrameTransform")));
  await page.evaluate(() => {
    const nav = document.querySelector(".xv-mcap-nav");
    const scene = document.querySelector("[data-scene-backend] > canvas");
    const videos = [...document.querySelectorAll("[data-camera] canvas[data-pts-us]")];
    window.checkStable = () => [nav, scene, ...videos].every(el => el.isConnected);
    window.videoClears = 0;
    for (const canvas of videos) {
      new MutationObserver(changes => {
        if (changes.some(change => !change.oldValue) || !canvas.dataset.ptsUs) window.videoClears++;
      }).observe(canvas, {attributes:true, attributeFilter:["data-pts-us"], attributeOldValue:true});
    }
    window.loadScreens = 0;
    new MutationObserver(records => {
      for (const r of records) for (const el of r.addedNodes) {
        if (el.nodeType === 1 && el.matches(".xv-file-progress,.xv-blank-workspace")) window.loadScreens++;
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.locator('button[aria-label="播放"]').click();
  await page.waitForFunction(() => window.__xvPkg?.start_time_ns() === 2010000000 &&
    [...document.querySelectorAll("[data-camera] canvas")].filter(c => +c.dataset.ptsUs >= 2010000).length === 2,
    null, {timeout: 8000});
  await page.locator('button[aria-label="暂停"]').click();
  assert.ok(await page.evaluate(() => window.checkStable() && !window.loadScreens));
  assert.equal(await page.evaluate(()=>window.videoClears),0);
  assert.equal(await timeline.getAttribute("aria-valuemax"),"2.01");
  assert.ok(parseFloat(await page.locator(".xv-player__time").textContent())>=1.01);
  assert.deepEqual(await choices(),initialChoices);
  const tf = () => page.evaluate(() => {
    const pkg=window.__xvPkg;
    const at=t=>JSON.parse(pkg.tf_snapshot_multi(Uint16Array.from([4,5]),t,"map",4)).frames;
    return [at(2010000000).base.mat4[12],at(2010000000).laser.mat4[12],at(2950000000).base.mat4[12]];
  });
  assert.deepEqual(await tf(),[100,112,190]);
  await page.locator(".xv-mcap-nav button").first().click();
  await page.waitForFunction(() => window.__xvPkg?.start_time_ns() === 1000000000);
  assert.ok(await page.evaluate(() => window.checkStable() && !window.loadScreens));
  await timeline.focus();
  await page.keyboard.press("End");
  await page.waitForFunction(()=>document.querySelector(".xv-player__time").textContent==="2.01s");
  assert.equal(await page.evaluate(()=>JSON.parse(window.__xvPkg.tf_snapshot_multi(
    Uint16Array.from([4,5]),3010000000,"map",4)).frames.laser.mat4[12]),202);
  await page.keyboard.press("Home");
  await page.waitForFunction(()=>window.__xvPkg.start_time_ns()===1000000000 &&
    document.querySelector(".xv-player__time").textContent==="0.00s");
  assert.deepEqual(errors,[]);
  console.log("OK local drop, two H.264 streams, XYZ cloud, playback, backward seek and stable canvases across dense windows");
} finally { await browser.close(); }
