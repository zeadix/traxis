/** Synthetic drive data only. Exercise preview addressing on one immutable URL. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { bundleEntriesOf } from "./lib/mkbundle.mjs";
import { seekDrive } from "./lib/seek.mjs";
import { zipStore } from "../../../tools/xvext.mjs";

const base = process.env.APP_URL ?? "http://localhost:5183";
const tag = { id: "bc".repeat(16) };
const original = bundleEntriesOf("public/samples/drive");
function fixture(mode) {
  const entries = [];
  const ranges = [];
  let offset = 0;
  let previewManifest;
  for (const preview of [false,true]) {
    for (const [name, body] of original) {
      if (preview && mode === "missing" && name.startsWith("tracks/")) continue;
      const path = (preview ? "preview/" : "") + name;
      const data = name === "manifest.json" ? Buffer.from(JSON.stringify({
        ...JSON.parse(body),
        ...(preview ? {previewOf: mode === "mismatch" ? {id:"wrong"} : tag} : {cameraPreview:tag}),
      })) : body;
      offset += 30 + Buffer.byteLength(path);
      if (preview && name.startsWith("tracks/")) ranges.push([offset,offset+data.length]);
      if (preview && name === "manifest.json") previewManifest = [offset,offset+data.length];
      entries.push([path,data]);
      offset += data.length;
    }
  }
  return {bytes:zipStore(entries), ranges, previewManifest};
}
const browser = await chromium.launch();
try {
  for (const mode of ["valid","mismatch","missing"]) {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    const {bytes,ranges,previewManifest} = fixture(mode);
    assert.ok(previewManifest[0] >= bytes.length - 65536, "fixture must include preview metadata in the validated tail");
    const previewFirstTrack = [];
    const filename = "/test-preview-" + mode + ".xvp";
    if (mode === "valid") await page.addInitScript(() => {
      // Hold just the first keyframe of a paused seek until a real WebCodecs
      // flush completes. Its next input must still satisfy Chromium's key rule.
      window.previewFlushes = 0;
      window.VideoDecoder = class DelayedKey extends VideoDecoder {
        constructor(init) {
          super({...init, output: frame => {
            if (this.delayPts === frame.timestamp) this.held = frame;
            else init.output(frame);
          }});
          this.emit = init.output;
        }
        decode(chunk) {
          if (window.delayPreview && !this.delayed && chunk.type === "key") {
            this.delayed = true;
            this.delayPts = chunk.timestamp;
          }
          super.decode(chunk);
        }
        async flush() {
          await super.flush();
          if (this.held) {
            window.previewFlushes++;
            this.delayPts = null;
            this.emit(this.held);
            this.held = null;
          }
        }
        close() { this.held?.close(); super.close(); }
      };
    });
    const errors = [], external = [], requests=[];
    page.setDefaultTimeout(15000);
    let reads = 0;
    page.on("pageerror",e=>errors.push(e.message));
    page.on("request",r=>{ if (r.url().includes(filename+"/")) external.push(r.url()); });
    await page.context().route(new URL(filename,base).href, async route=>{
      const header = route.request().headers().range;
      requests.push(header);
      const match = /^bytes=(\d*)-(\d+)$/.exec(header || "");
      if (!match) return route.fulfill({status:416});
      const start = match[1] ? Number(match[1]) : Math.max(0,bytes.length-Number(match[2]));
      const end = match[1] ? Number(match[2]) : bytes.length - 1;
      if (ranges.some(([lo, hi])=>start>=lo && end<hi)) reads++;
      if (ranges.length && start>=ranges[0][0] && end<ranges[0][1])
        previewFirstTrack.push([start-ranges[0][0], end-ranges[0][0]]);
      await route.fulfill({status:206,headers:{
        "content-range":`bytes ${start}-${end}/${bytes.length}`,
        "content-type":"application/octet-stream",
        "etag":'"drive-preview"',
      },body:bytes.subarray(start,end+1)});
    });
    await page.goto(base+"/?lang=en&desk=engineering&pkg="+filename);
    await page.locator(".xv-wall canvas[data-pts-us]").nth(3).waitFor().catch(async error=>{
      console.log(mode,requests,external,errors,(await page.locator("body").innerText()).slice(0,1300));
      throw error;
    });
    const labels = page.locator(".xv-wall header b");
    if (mode === "valid") {
      assert.deepEqual(await labels.allInnerTexts(),Array(4).fill("Preview"));
      assert.ok(reads > 0);
      // Track 0's keyframe fits in the first page but its full GOP does not.
      // Only that first page should have been requested while paused at t=0.
      assert.deepEqual(previewFirstTrack, [[0,65535]]);
      await page.evaluate(() => { window.delayPreview = true; });
      await page.evaluate(seekDrive, 79);
      assert.equal(await page.evaluate(() => window.previewFlushes), 4);
      await page.locator(".xv-panel-kind--wall .xv-panel-settings-btn").click();
      await page.locator('[data-wall-field="quality"]').selectOption("original");
      await page.locator(".xv-wall canvas[data-pts-us]").nth(3).waitFor();
    } else {
      await page.locator("[data-camera-preview]").filter({hasText:/unavailable/i}).waitFor();
      assert.equal(reads,0);
    }
    assert.deepEqual(await labels.allInnerTexts(),Array(4).fill("Original"));
    assert.equal(requests.filter(r=>r==="bytes=-65536").length, 1);
    assert.ok(!requests.includes("bytes=" + previewManifest[0] + "-" + (previewManifest[1]-1)),
      "a complete preview manifest in the ZIP tail must not be fetched twice");
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log("OK camera wall single-file preview",mode);
  }
} finally { await browser.close(); }
