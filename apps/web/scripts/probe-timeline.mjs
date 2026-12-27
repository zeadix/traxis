// Production-build comparison. Count work on the timeline only, outside
// the playback benchmark. Never export the canvas or sample payload.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.APP_URL ?? "http://127.0.0.1:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport:{ width:1600, height:950 }, deviceScaleFactor:1.25,
  });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(new URL("?sample=aeb&skin=studio&theme=dark&lang=en", base).href);
  const tile = page.locator('[data-panel-key="timeline"]');
  await tile.locator(".xv-player__time").filter({hasText:"19.60s"}).waitFor();
  const stats = await tile.evaluate(async root => {
    const canvas = root.querySelector("canvas.xv-timeline");
    const ctx = canvas.getContext("2d");
    const buttons = root.querySelectorAll(".xv-player__center button");
    const label = root.querySelector(".xv-player__time");
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await document.fonts.ready;
    for (let i=0; i<8; i++) await frame();
    const capture = () => ({clearRect:0, fillRect:0, measureText:0, clientWidth:0});
    const idle = capture(), steps = capture();
    let counts = idle;
    const methods = ["clearRect", "fillRect", "measureText"];
    const width = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth").get;
    Object.defineProperty(canvas, "clientWidth", {
      configurable:true, get() { counts.clientWidth++; return width.call(this); },
    });
    try {
      for (const name of methods) {
        const original = ctx[name];
        ctx[name] = function(...args) {
          counts[name]++;
          return original.apply(this, args);
        };
      }
      for (let i=0; i<30; i++) await frame();
      counts = steps;
      for (let i=0; i<24; i++) {
        buttons[i % 2 ? 0 : 2].click();
        await frame();
        await frame();
        if (label.textContent !== (i % 2 ? "19.60s" : "19.70s"))
          throw Error("Timeline step did not reach its target");
      }
      return {idleFrames:30, idle, stepCount:24, steps};
    } finally {
      delete canvas.clientWidth;
      for (const name of methods) delete ctx[name];
    }
  });
  assert.deepEqual(errors, []);
  assert.ok(stats.steps.clearRect >= stats.stepCount, "missing playhead paints");
  console.log(JSON.stringify(stats));
} finally {
  await browser.close();
}
