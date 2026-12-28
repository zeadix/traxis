// Dev build only. A failing video view must not interrupt the other panels.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1540, height: 920 } });
  const errors = [];
  page.on("pageerror", e => { if (!e.message.includes("synthetic panel fault")) errors.push(e.message); });
  await page.route("**/src/VideoPanel.tsx*", async route => {
    const response = await route.fetch();
    const script = await response.text();
    const body = script.replace(/function VideoPanelView\([^)]*\)\s*\{/, start => start + `
      window.__firstTrack ??= trackId;
      if (trackId === window.__firstTrack && !window.__recovered) {
        window.__faults = (window.__faults || 0) + 1;
        throw new Error("synthetic panel fault");
      }
    `);
    await route.fulfill({response, body});
  });
  await page.goto(new URL("?pkg=/samples/drive&renderer=2d&lang=en", base).href);
  const failed = page.locator('[data-panel-type="video"]').filter({has:page.locator('[role="alert"]')});
  await failed.getByRole("button").waitFor();
  const panelId = await failed.getAttribute("data-panel-id");
  const count = await page.evaluate(() => window.__faults);
  assert.ok(count > 0 && panelId);
  await page.locator(".xv-player__btn--primary").click();
  await page.waitForFunction(() => [...document.querySelectorAll("[data-media-frames]")]
    .some(canvas => Number(canvas.dataset.mediaFrames) > 5));
  assert.equal(await page.evaluate(() => window.__faults), count, "playback retried the failed view");
  await page.evaluate(() => { window.__recovered = true; });
  await failed.getByRole("button").click();
  await page.locator(`[data-panel-id="${panelId}"] [data-media-frames]`).first().waitFor();
  assert.equal(await failed.count(), 0);
  assert.deepEqual(errors, []);
  console.log("OK video panel isolated during playback, restored in place after retry");
} finally {
  await browser.close();
}
