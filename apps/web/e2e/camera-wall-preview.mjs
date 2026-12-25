/** Mirror public drive tracks under /preview to test routing, no resolution claims. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({viewport:{width:1440,height:900}});
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror",e=>errors.push(e.message));
const base = new URL(process.env.APP_URL ?? "http://localhost:5183");
base.searchParams.set("pkg","/samples/drive");
base.searchParams.set("desk","engineering");
const id = "ab".repeat(16);
let mismatch = false, reads = 0;
await page.route("**/samples/drive/manifest.json",async route=>{
  const response = await route.fetch();
  await route.fulfill({response,json:{...await response.json(),cameraPreview:{id}}});
});
await page.route("**/samples/drive/preview/**",async route=>{
  const url = route.request().url().replace("/drive/preview/","/drive/");
  if (url.endsWith("/manifest.json")) {
    return route.fulfill({json:{previewOf:{id:mismatch?"mismatch":id}}});
  }
  if (url.includes("/tracks/")) reads++;
  return route.continue({url});
});
const quality = page.locator('[data-wall-field="quality"]');
const videos = page.locator(".xv-wall canvas[data-pts-us]");
const labels = page.locator(".xv-wall header b");
const ready = async()=>videos.nth(3).waitFor();
try {
  base.searchParams.set("lang","en");
  await page.goto(base.href);
  await ready();
  assert.deepEqual(await labels.allInnerTexts(),Array(4).fill("Preview"));
  assert.ok(reads>0);
  await page.locator(".xv-panel-kind--wall .xv-panel-settings-btn").click();
  await page.locator("[data-wall-primary]").check();
  await ready();
  assert.deepEqual(await labels.allInnerTexts(),["Original","Preview","Preview","Preview"]);
  await quality.selectOption("preview");
  await ready();
  assert.deepEqual(await labels.allInnerTexts(),Array(4).fill("Preview"));
  await quality.selectOption("original");
  await ready();
  assert.deepEqual(await labels.allInnerTexts(),Array(4).fill("Original"));
  // Replace only the synthetic preview manifest in this isolated browser context.
  mismatch = true;
  await page.evaluate(async()=>{
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      await cache.delete("/samples/drive/preview/manifest.json");
    }
  });
  await quality.selectOption("preview");
  await page.locator("[data-camera-preview]").filter({hasText:/unavailable/i}).waitFor();
  await ready();
  assert.deepEqual(await labels.allInnerTexts(),Array(4).fill("Original"));
  assert.deepEqual(errors,[]);
  console.log("OK auto, primary, preview and original video sources, fallback on mismatched preview");
} finally {
  await browser.close();
}
