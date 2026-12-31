/** Public synthetic ROS examples only. Check both available data and restored layouts. */
import { showSidebar } from "./lib/sidebar.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 880 } });
  // Exercise the same local fixtures and storage keys in development and
  // release builds. An online catalogue can select a versioned R2 URL instead.
  await page.route("https://traxis.zeadix.com/samples/catalog.json", route => route.abort());
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const panel = type => page.locator(`[data-panel-type="${type}"]`);
  const inventory = () => page.locator("[data-panel-type]").evaluateAll(nodes => nodes.map(n => n.dataset.panelType));
  const open = async (id, types) => {
    await page.goto(new URL(`?sample=${id}&lang=en`, base).href);
    await panel("raw").locator("[data-raw-seq]").waitFor();
    assert.deepEqual(await inventory(), types, id);
    if (types.includes("plot")) await panel("plot").locator("[data-plot-count]").first().waitFor();
  };

  // A chart added by the user must survive reopening a single-instant project.
  const restoreUserPlot = async (id, primary) => {
    await showSidebar(page, "panels");
    await page.locator('[data-rail-type="plot"]').click();
    await page.waitForFunction(id => {
      const saved = JSON.parse(localStorage.getItem("xv-layout:/ros-samples/" + id) ?? "null");
      return Object.values(saved?.inner.windows ?? {}).some(w => w.type === "plot");
    }, id);
    await page.reload();
    await panel("plot").waitFor();
    assert.deepEqual((await inventory()).sort(), [primary, "plot", "raw"].sort());
  };

  await open("images-ros2", ["image", "raw"]);
  await page.waitForFunction(() => document.querySelector('[data-panel-type=image] img')?.naturalWidth === 64);
  assert.ok((await panel("image").boundingBox()).width > (await panel("raw").boundingBox()).width);
  await restoreUserPlot("images-ros2", "image");

  const spatial = ["scene3d", "plot", "raw"];
  for (const sample of ["misc-ros2", "misc-ros2-bundle", "markers-ros2"]) {
    await open(sample, ["scene3d", "raw"]);
    await page.waitForFunction(marker =>
      marker ? window.__xvScene?.stats?.cubes > 0 : window.__xvScene?.stats?.linePoints > 0,
    sample === "markers-ros2");
    assert.ok((await panel("scene3d").boundingBox()).width > 2 * (await panel("raw").boundingBox()).width);
    const topic = sample === "markers-ros2" ? "/markers" : "/scan";
    assert.ok((await panel("raw").innerText()).includes(topic));
  }
  // The full marker array spans 23 metres. Its old automatic fit put the camera 76 m away.
  const opening = await page.evaluate(() => window.__xvCam.dist);
  assert.ok(opening > 0 && opening < 20, "marker array opens at a readable distance");
  await panel("scene3d").locator("canvas.xv-scene-canvas").hover();
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(original => window.__xvCam.dist > original, opening);
  const zoomed = await page.evaluate(() => window.__xvCam.dist);
  await page.waitForFunction(zoomed => Object.entries(JSON.parse(localStorage.getItem("xv-cameras") ?? "{}"))
    .some(([key, state]) => key.startsWith("/ros-samples/markers-ros2#") && state.camera.dist === zoomed), zoomed);
  await restoreUserPlot("markers-ros2", "scene3d");
  await page.waitForFunction(() => window.__xvScene?.stats?.cubes > 0);
  assert.equal(await page.evaluate(() => window.__xvCam.dist), zoomed, "opening view preserves user zoom");

  await page.evaluate(() => localStorage.removeItem("xv-layout:/ros-samples/misc-ros2.xvp"));
  await page.setViewportSize({width: 620, height: 880});
  await open("misc-ros2-bundle", ["scene3d", "raw"]);
  const top = await panel("scene3d").boundingBox(), below = await panel("raw").boundingBox();
  assert.ok(top.height > below.height && top.y + top.height <= below.y);
  await page.setViewportSize({width: 1440, height: 880});

  await open("simple-ros2", ["plot", "raw"]);
  await open("simple-ros1", spatial);
  const pose = async (x, y) => {
    await page.waitForFunction(([px, py]) => {
      const s = window.__xvScene;
      return s?.stats?.poses === 1 && s.stats.arrows === 1 &&
        s.lines.vertexData[0] === px && s.lines.vertexData[1] === py &&
        s.center.every((v, i) => v === window.__xvCam.target?.[i]);
    }, [x, y]);
  };
  await pose(0, 0);
  await page.keyboard.press("End");
  await pose(99, 198);
  await page.keyboard.press("Home");
  await pose(0, 0);
  assert.deepEqual(errors, []);
  console.log("OK six ROS layouts, user layout restoration and PoseStamped camera on seek and rewind");
} finally {
  await browser.close();
}
