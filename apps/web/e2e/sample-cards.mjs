/** Reopen every gallery card with a pre-3D autosave, in one browser session.
 * Requires the local synthetic /samples/drive, /samples/humanoid and /ros-samples/ fixtures. */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(base);
  const gallery = page.locator("dialog[data-launch=gallery]");
  await gallery.waitFor();
  const legacy = JSON.stringify({version:1, tree:"raw", windows:{raw:{id:"raw",type:"raw",bindId:null}}});
  const cards = await gallery.locator("[data-sample-id]").evaluateAll((nodes,legacy) => {
    return nodes.map(({dataset:{sampleId:id,launchSample:url}}) => {
      localStorage.setItem("xv-layout:"+url,legacy);
      return {id,url};
    });
  },legacy);
  assert.equal(new Set(cards.map(c=>c.id)).size,34);
  assert.equal(new Set(cards.map(c=>c.url)).size,34);
  let spatial = 0;
  for (const {id,url} of cards) {
    const previous = await page.evaluateHandle(() => ({pkg:window.__xvPkg,scene:window.__xvScene}));
    try {
      await gallery.locator(`[data-sample-id="${id}"]`).click();
      await gallery.waitFor({state:"hidden"});
      await page.waitForFunction(({previous,url}) => window.__xvPkg && window.__xvPkg !== previous.pkg &&
        document.querySelector(".xv-status")?.title.includes(url), {previous,url});
      const canvas = page.locator("canvas.xv-scene-canvas");
      if (id === "images-ros2" || id === "simple-ros2") {
        await page.locator('[data-panel-type="raw"] [data-raw-seq]').waitFor();
        await page.locator(id === "images-ros2" ? '[data-panel-type="image"] img' : '[data-panel-type="plot"]').waitFor();
        assert.equal(await canvas.count(),0);
      } else {
        await canvas.waitFor();
        await page.waitForFunction(previous => {
          const scene = window.__xvScene;
          return scene && scene !== previous.scene && (scene.points?.vertexCount > 0 || scene.lines.vertexCount > 0 ||
            scene.triangles.vertexCount > 0 || Object.values(scene.meshes).some(m => m.opaque.count > 0));
        },previous);
        const visible = await canvas.evaluate(el => {
          const r = el.getBoundingClientRect();
          return el.width > 0 && el.height > 0 &&
            Math.min(innerWidth,r.right)-Math.max(0,r.left) >= 240 &&
            Math.min(innerHeight,r.bottom)-Math.max(0,r.top) >= 140;
        });
        assert.ok(visible,"scene canvas is clipped or too small");
        spatial++;
      }
      assert.deepEqual(errors,[]);
      await page.locator("[data-launch-home]").click();
      assert.equal(await page.evaluate(url => localStorage.getItem("xv-layout:"+url),url),legacy,
        "Browsing a sample should leave the autosave intact");
    } catch (cause) {
      throw new Error(`Failed to open gallery card ${id} (${url})`,{cause});
    } finally {
      await previous.dispose();
    }
  }
  assert.equal(spatial,32);
  console.log("OK 34 gallery cards with old autosaves, 32 visible scenes and two non-spatial ROS examples");
} finally {
  await browser.close();
}
