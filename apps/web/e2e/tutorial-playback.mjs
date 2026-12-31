/** Public /samples/drive tutorials must leave old, direct package links alone. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const at = selector => page.locator(selector);
  const go = query => page.goto(new URL("?"+query,base).href);
  await go("sample=drive&lang=en&t=2&panel=video");
  await at('.is-selected [data-panel-type=video] canvas[data-pts-us]').waitFor();
  assert.equal(await at('[data-panel-type=video]').count(),4);
  const wheel=at('[data-steering-focus=true] canvas');
  await wheel.waitFor();
  await page.waitForFunction(()=>document.querySelector('[data-steering-focus=true] canvas')?.getAttribute('aria-label')?.includes("°"));
  assert.match(await wheel.getAttribute("aria-label"),/\d+\.\d+°.*km\/h/);
  assert.equal(await page.evaluate(()=>localStorage.getItem("xv-layout:/samples/drive")),null);
  await go("sample=drive&layout=template:minimal&panel=raw&lang=en");
  await at('.is-selected [data-panel-type=raw]').waitFor();
  assert.equal(await at('[data-panel-type=video]').count(),0);
  await go("sample=drive&layout=project:perception&panel=scene3d&lang=en");
  await wheel.waitFor();
  await at('.is-selected [data-panel-type=scene3d]').waitFor();
  assert.equal(await at('[data-panel-type=scene3d]').count(),1);
  await go("pkg=/samples/drive&sample=aeb&layout=default&panel=demoCockpit&lang=en");
  await at('[data-panel-type=video] canvas[data-pts-us]').first().waitFor();
  assert.equal(await at('[data-panel-type=demoCockpit]').count(),0);
  assert.deepEqual(errors,[]);
  console.log("OK playback tutorials, existing camera, project and general layouts, direct package override");
} finally {
  await browser.close();
}
