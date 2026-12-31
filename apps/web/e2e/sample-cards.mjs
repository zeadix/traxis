/** Reopen every gallery card with a pre-3D autosave, in one browser session.
 * Requires the local synthetic /samples/drive, /samples/humanoid and /ros-samples/ fixtures. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright";
import { checkInstrument } from "./lib/sample-instruments.mjs";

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
  assert.equal(cards.length,47);
  assert.equal(new Set(cards.map(c=>c.id)).size,47);
  assert.equal(new Set(cards.map(c=>c.url)).size,47);
  const simulateMissing=(process.env.XV_E2E_ASSUME_MISSING??"").split(",").includes("stream-standard.xvp");
  const streamAvailable=!simulateMissing && existsSync(new URL("../.dev-samples/showcase/stream-standard.xvp",import.meta.url));
  if(simulateMissing)await page.route("**/stream-standard.xvp",route=>route.fulfill({status:404,body:"Not found"}));
  const labs = {
    sequence:[".xv-mcap-nav",'[data-panel-type="raw"] [data-raw-seq]','[data-panel-type="demoCockpit"]'],
    "gps-recovery":['[data-map-state="ready"][data-map-count="241"]','[data-panel-type="states"]'],
    protocols:["demoCockpit","A1","M1"].map(kind=>'[data-pro-kind="'+kind+'"] .pr-scene canvas[aria-label]'),
    acoustics:['.xv-audio input[type="range"][max="30"]','[data-media-kind="image"][data-log-ns]'],
  };
  let spatial = 0;
  for (const {id,url} of cards) {
    if(id==="streaming" && !streamAvailable) {
      // Fresh checkouts intentionally have no local AVC bundle. Check the
      // missing-file state. generated/streaming.mjs plays all profiles.
      assert.equal(await gallery.locator("[data-stream-level]").inputValue(),"standard");
      assert.equal(url,"/showcase/stream-standard.xvp");
      await gallery.locator('[data-sample-id="streaming"]').click();
      await gallery.waitFor({state:"hidden"});
      const hint=page.locator(".xv-neterror[role=alert] [data-stream-missing]");
      await hint.waitFor();
      assert.match(await hint.innerText(),/multi-camera drive|多相机行车/i);
      await hint.locator("[data-stream-fallback]").click();
      await hint.waitFor({state:"detached"});
      await page.waitForFunction(()=>document.querySelector(".xv-status")?.title.includes("/samples/fusion") &&
        document.querySelectorAll("[data-camera] [data-projection-ns]").length===4);
      assert.deepEqual(errors,[]);
      await page.locator("[data-launch-home]").click();
      await gallery.waitFor();
      assert.equal(await page.evaluate(url=>localStorage.getItem("xv-layout:"+url),url),legacy);
      console.log("No generated streaming bundle. Run python3 -B tests/synth/gen_stream.py --missing for playback checks.");
      continue;
    }
    const previous = await page.evaluateHandle(() => ({pkg:window.__xvPkg,scene:window.__xvScene}));
    try {
      await gallery.locator(`[data-sample-id="${id}"]`).click();
      await gallery.waitFor({state:"hidden"});
      await page.waitForFunction(({previous,url}) => window.__xvPkg && window.__xvPkg !== previous.pkg &&
        document.querySelector(".xv-status")?.title.includes(url), {previous,url});
      const library=page.locator('[data-dock-tabs]:has([data-dock-tab-id="panels"])');
      await library.locator('[data-panel-dock]').waitFor();
      assert.deepEqual(await library.locator('[data-dock-tab-id]').evaluateAll(tabs =>
        tabs.map(tab => [tab.dataset.dockTabId,tab.getAttribute("aria-pressed")])),
        [["panels","true"],["topics","false"],["layouts","false"]],id);
      const [side,work]=await Promise.all([library.boundingBox(),page.locator("[data-xv-workspace]").boundingBox()]);
      assert.ok(side && work && side.x+side.width<=work.x+1,id+" panel library must open on the left");
      await checkInstrument(page,id);
      const canvas = page.locator('[data-panel-type="scene3d"] canvas.xv-scene-canvas');
      if (Object.hasOwn(labs,id)) {
        await page.locator('[data-lab-files="'+id+'"]').waitFor();
        for(const selector of labs[id]) await page.locator(selector).first().waitFor();
        assert.equal(await canvas.count(),0);
      } else if (id === "images-ros2" || id === "simple-ros2") {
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
        if(id==="regression") for(const side of ["A","B"])
          await page.locator('[data-compare-scene="'+side+'"] canvas').first().waitFor();
        if(id==="streaming") await page.waitForFunction(()=>
          document.querySelectorAll("[data-camera] canvas[data-pts-us]:not([hidden])").length===9);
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
  assert.equal(spatial,streamAvailable?41:40);
  console.log("OK 47 gallery cards with old autosaves,",spatial,"visible scenes, four labs and two non-spatial ROS examples");
} finally {
  await browser.close();
}
