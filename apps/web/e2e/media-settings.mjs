// Public synthetic drive layout, no Vite imports. Also runs against dist + desktop CSP.
import assert from "node:assert/strict";
import {chromium} from "playwright";
const browser = await chromium.launch({args:[
  "--enable-unsafe-webgpu", "--use-angle=vulkan", "--use-vulkan=swiftshader",
  "--enable-features=Vulkan", "--enable-unsafe-swiftshader",
]});
try {
  const page = await browser.newPage({viewport:{width:1600,height:960},locale:"zh-CN"});
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(()=>{
    window.devices = [];
    if (window.GPUAdapter) {
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function(...args) {
        const device = await request.apply(this,args);
        window.devices.push(device);
        return device;
      };
    }
  });
  const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
  await page.goto(new URL("?pkg=/samples/drive&desk=engineering&lang=zh",base).href);
  const wall = page.locator(".xv-wall");
  const frames = wall.locator("[data-media-kind][data-pts-us]");
  const stamps = () => frames.evaluateAll(els=>els.map(el=>el.dataset.ptsUs));
  await frames.nth(5).waitFor();
  const before = await stamps();
  const backend = await wall.locator("canvas[data-media-kind=video]").first().getAttribute("data-media-backend");
  assert.equal(await wall.locator("[data-media-backend=native]").count(),2);
  await page.locator(".xv-panel-kind--wall .xv-panel-settings-btn").click();
  const select = page.locator('[data-editing=wall] select[aria-label="画面渲染"]');
  assert.equal(await select.inputValue(),"auto");
  for (const value of ["2d","webgl2","webgpu"]) {
    await select.selectOption(value);
    const expected = value === "webgpu" ? backend : value;
    await wall.locator(`[data-media-backend="${expected}"][data-pts-us]`).nth(5).waitFor();
    assert.deepEqual(await stamps(),before);
    assert.equal(await wall.locator("canvas[data-media-kind=image][data-media-decoder=native]").count(),2);
  }
  const png = page.locator(".xv-wall-actions").getByRole("button",{name:"PNG"});
  const [download] = await Promise.all([page.waitForEvent("download"),png.click()]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const stat = await page.evaluate(async data => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data),s=>s.charCodeAt(0))],{type:"image/png"}));
    const canvas = document.createElement("canvas");
    canvas.width = 160; canvas.height = 100;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap,0,0,160,100);
    bitmap.close();
    return new Set(new Uint32Array(ctx.getImageData(0,0,160,100).data.buffer)).size;
  },Buffer.concat(chunks).toString("base64"));
  assert.ok(stat>150,"paused wall PNG lacks image detail: "+stat);
  if (backend === "webgpu") {
    const counter = await frames.evaluateAll(els=>els.map(el=>Number(el.dataset.mediaFrames)));
    const deviceCount = await page.evaluate(()=>window.devices.length);
    await page.evaluate(()=>window.devices.at(-1).destroy());
    await page.waitForFunction(({counter,deviceCount})=>{
      const frames = [...document.querySelectorAll(".xv-wall [data-media-backend=webgpu][data-pts-us]")];
      return window.devices.length>deviceCount && frames.length===6 &&
        frames.every((el,i)=>Number(el.dataset.mediaFrames)>counter[i]);
    },{counter,deviceCount});
    assert.deepEqual(await stamps(),before);
    await page.evaluate(()=>window.devices.at(-1).destroy());
    await wall.locator("[data-media-backend=webgl2][data-pts-us]").nth(5).waitFor();
    assert.deepEqual(await stamps(),before);
  }
  await select.selectOption("auto");
  await wall.locator("[data-media-backend=native][data-pts-us]").nth(1).waitFor();
  await frames.nth(5).waitFor();
  assert.deepEqual(await stamps(),before);
  // A scene owns its drawing context. Even when paused it must repaint the
  // cached scene after a device restart and after claiming a new canvas.
  await page.goto(new URL("?pkg=/samples/drive&lang=zh",base).href);
  const scene = page.locator(".xv-scene").first();
  await page.locator(".xv-scene[data-media-submit-ms]").first().waitFor();
  const initial = await scene.getAttribute("data-scene-backend");
  const waitForScene = async kind => {
    await page.waitForFunction(kind => {
      const el = document.querySelector(".xv-scene");
      return el?.dataset.sceneBackend === kind && Number(el.dataset.mediaFrames) > 0 &&
        Number(el.dataset.mediaSubmitMs) >= 0;
    },kind);
  };
  if (initial === "webgpu") {
    await page.evaluate(()=>{
      window.firstCanvas = document.querySelector(".xv-scene-canvas");
      window.devices.at(-1).destroy();
    });
    await page.waitForFunction(()=>!window.firstCanvas.isConnected);
    await waitForScene("webgpu");
    await page.evaluate(()=>window.devices.at(-1).destroy());
    await waitForScene("webgl2");
  }
  if (initial === "webgpu" || initial === "webgl2") {
    await scene.locator(".xv-scene-canvas").evaluate(el =>
      el.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext());
    await waitForScene("2d");
    assert.equal(await scene.getAttribute("data-media-fallback"),"lost");
  }
  assert.deepEqual(errors,[]);
  console.log("OK six paused cameras, settings, PNG, device recovery and fallback, auto",{backend, colors:stat,scene:initial});
} finally { await browser.close(); }
