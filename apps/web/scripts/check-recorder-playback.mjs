/**
 * From apps/web, after cargo build -p xvp-agent, run
 * node scripts/check-recorder-playback.mjs
 * On Linux use --gpu for a separate headless Vulkan run. The report records
 * the actual adapter and backend. GPU presentation does not imply hardware decoding.
 * Requires Python 3, FFmpeg (libx264/libx265) and Playwright Chromium.
 * Generates new synthetic data outside the checkout and serves only that
 * data through intercepted HTTP requests, including requests from workers.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { recordAdapters } from "../e2e/lib/native-gpu.mjs";
import { servePack, withRecording } from "./synthetic-playback.mjs";

async function verify(browser, origin, codec, folder) {
  const page = await browser.newPage({viewport:{width:1280,height:800}});
  const errors = [], reads = [];
  const source = "/synthetic-camera-" + codec;
  page.on("pageerror", error => errors.push(error.message));
  await servePack(page, origin, source, folder, reads);
  await page.addInitScript(recordAdapters);
  await page.addInitScript(() => {
    window.externalVideoFrames = 0;
    const native = window.GPUDevice?.prototype.importExternalTexture;
    if (native) GPUDevice.prototype.importExternalTexture = function(options) {
      const result = native.call(this, options);
      if (options.source instanceof VideoFrame) window.externalVideoFrames++;
      return result;
    };
    const check = VideoDecoder.isConfigSupported.bind(VideoDecoder);
    VideoDecoder.isConfigSupported = async config => {
      const report = await check(config);
      if (/^(hvc1|hev1)/i.test(config.codec))
        window.cameraCodec = {codec:config.codec, supported:report.supported};
      return report;
    };
  });
  await page.goto(origin+"/?lang=en&layout=default&pkg="+source,{waitUntil:"domcontentloaded"});
  const selector = "canvas[data-media-kind=video][data-pts-us]";
  try {
    await page.waitForFunction(selector => document.querySelector(selector) ||
      document.querySelector("[data-xv-video] [role=alert]"), selector);
    const support = await page.evaluate(()=>window.cameraCodec);
    if (codec==="hevc" && support?.supported===false) {
      assert.match(await page.locator("[data-xv-video] [role=alert]").first().innerText(),/cannot decode/i);
      assert.deepEqual(errors,[]);
      console.log("UNSUPPORTED",support.codec,"Browser lacks HEVC. Verified the compatibility message only.");
      return;
    }
    const surface=page.locator(selector).first();
    const first=await surface.evaluate(el=>[el.width,el.height,Number(el.dataset.ptsUs),el.dataset.mediaCodec]);
    assert.deepEqual(first.slice(0,2),[320,240]);
    assert.match(first[3], codec==="h264"?/^avc1/i:/^(hvc1|hev1)/i);
    await page.locator(".xv-player__btn--primary").click();
    await page.waitForFunction(([sel,t0])=>{
      const el=document.querySelector(sel);
      return Number(el?.dataset.ptsUs)-t0>=1_100_000 && Number(el?.dataset.mediaContentFrames)>=3;
    },[selector,first[2]]);
    await page.locator(".xv-player__btn--primary").click();
    const {updates, ...graphics} = await surface.evaluate(el => ({
      updates:Number(el.dataset.mediaContentFrames), backend:el.dataset.mediaBackend,
      externalVideoFrames:window.externalVideoFrames,
      software:el.dataset.mediaSoftware, adapters:el.dataset.mediaBackend==="webgpu" ? window.graphicsAdapters : undefined,
    }));
    assert.ok(reads.length>0,"Expected range reads of recorded camera blocks");
    assert.deepEqual(errors,[]);
    console.log("OK",codec,first[3],"320x240, advanced beyond first GOP,",updates,"content updates,",reads.length,"pack requests",JSON.stringify(graphics));
  } catch (error) {
    console.error(codec,errors,reads,(await page.locator("body").innerText()).slice(0,900));
    throw error;
  } finally { await page.close(); }
}


await withRecording(({root,temp}) => {
  const generated = execFileSync(process.env.PYTHON ?? "python3",["tests/ros/generate-camera-smoke.py",temp],{
    cwd:root,encoding:"utf8",env:{...process.env,PYTHONDONTWRITEBYTECODE:"1"},timeout:120000,
  });
  return JSON.parse(generated);
}, async (browser, origin, files) => {
  for (const codec of ["h264","hevc"]) await verify(browser, origin, codec, files[codec]);
});
