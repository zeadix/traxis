// Regression: first four visible video tracks must not queue behind the full state history.
import { seekDrive } from "./lib/seek.mjs";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { startShaper } from "./lib/net-shaper.mjs";

const upstream = process.env.XV_BASE ?? "http://localhost:5183";
const browser = await chromium.launch();
const proxy = await startShaper({ upstream, mbps: 20, latencyMs: 30 });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, locale: "zh-CN" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const url = new URL(upstream);
  url.searchParams.set("pkg", "http://127.0.0.1:" + proxy.port + "/samples/drive");
  url.searchParams.set("lang", "zh");
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelectorAll("[data-xv-video] canvas[data-pts-us]").length === 4);
  const sent = proxy.bytesSince(0);
  assert.ok(sent < 2e6, "Before four frames: " + sent);
  await page.getByText("视频与播放头偏移", { exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".xv-frame-sync")?.textContent.split("Δ").length === 5);
  await page.waitForSelector("canvas[data-plot]");
  await page.waitForSelector("[data-scene-backend]");
  await page.waitForFunction(() => document.querySelector(".xv-plot-legend")?.textContent.includes("speed_kph"));
  await page.locator('[data-panel-type="demoCockpit"]').waitFor();
  await page.locator('[data-window-switch="panels"][aria-pressed=true]').waitFor();
  await page.waitForFunction(() => window.__xvScene?.points?.vertexCount >= 1440, null, { timeout: 10000 });
  const cloud = await page.evaluate(() => {
    const points = window.__xvScene.points;
    return {
      count: points.vertexCount,
      z: points.vertexData[2],
      stride: points.vertexData.length / points.vertexCount,
    };
  });
  assert.equal(cloud.stride, 7);
  assert.ok(Math.abs(cloud.z - 1.65) < 0.01, JSON.stringify(cloud));
  const bounds = await page.evaluate(() => ({
    legend: document.querySelector(".xv-plot-legend").getBoundingClientRect().bottom,
    plot: document.querySelector("canvas[data-plot]").getBoundingClientRect().top,
    graphHeight: document.querySelector("canvas[data-plot]").getBoundingClientRect().height,
    video: document.querySelector("[data-xv-video] canvas").getBoundingClientRect().height,
  }));
  assert.ok(bounds.legend <= bounds.plot && bounds.video >= 144, JSON.stringify(bounds));
  assert.ok(bounds.graphHeight >= 80, JSON.stringify(bounds));
  // On a fresh load, seek before deferred history has drained. Its completion
  // must not restore the old camera indices while the timeline shows 20.82s.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelectorAll("[data-xv-video] canvas[data-pts-us]").length === 4);
  const seek = await page.evaluate(seekDrive, 312);
  await page.waitForFunction(() => document.querySelector(".xv-plot-legend")?.textContent.includes("speed_kph"));
  await page.waitForTimeout(400);
  const pts = await page
    .locator("[data-xv-video] canvas[data-pts-us]")
    .evaluateAll((cs) => cs.map((c) => Number(c.dataset.ptsUs)));
  assert.equal(pts.length, 4);
  assert.ok(
    pts.every((t) => Math.abs(t - 1700000020800000) <= 1),
    JSON.stringify(pts),
  );
  console.log({ seek });
  assert.deepEqual(errors, []);
  console.log({ sent, bounds, cloud });
} finally {
  await browser.close();
  await proxy.close();
}
