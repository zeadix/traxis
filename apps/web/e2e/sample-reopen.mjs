/** A gallery card must be able to show its scene even after a personal layout removed it. */
import { showSidebar } from "./lib/sidebar.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({locale:"zh-CN",viewport:{width:1366,height:768}});
  const errors = [];
  page.on("pageerror",err=>errors.push(err.message));
  page.setDefaultTimeout(10000);
  const at = selector => page.locator(selector);
  const home = () => at("[data-launch-home]").click();
  const gallery = at("dialog[data-launch=gallery]");
  const scene = at("canvas.xv-scene-canvas");
  const saved = id => page.evaluate(id => JSON.parse(localStorage.getItem("xv-layout:/samples/"+id)),id);
  const copies = id => page.evaluate(id => JSON.parse(localStorage.getItem("xv-layouts:/samples/"+id) ?? "{}"),id);
  async function card(id) {
    await gallery.locator('[data-sample-id="'+id+'"]').click();
    await gallery.waitFor({state:"hidden"});
    await at('[data-demo-project="'+id+'"] canvas.xv-scene-canvas').waitFor();
    await page.waitForFunction(() => window.__xvScene?.lines.vertexCount > 0);
    assert.ok(await at("[data-panel-dock]").isVisible(), "A fresh gallery selection opens Panels, including after a same-source preview");
    await showSidebar(page, "layouts");
    await at('[data-demo-layout="demo:'+id+':0"][aria-pressed=true]').waitFor();
  }
  async function closeScene() {
    await at(':is([data-panel-key=scene3d],[data-panel-key=review-scene3d]) button[aria-label="关闭面板"]').click();
    await scene.waitFor({state:"detached"});
    await at('[data-demo-layout^="local:"][aria-pressed=true]').waitFor();
  }
  // A direct link restores the autosave. Only the untouched legacy preset
  // should inherit the new grid default, never a personal layout.
  await page.goto(new URL("?sample=aeb&lang=zh",base).href);
  await page.waitForFunction(() => window.__xvScene?.showGrid === true);
  const preset = await saved("aeb");
  const legacy = structuredClone(preset);
  legacy.inner.windows.scene3d.settings.visibility.grid = false;
  async function restoreAeb(layout, grid) {
    await page.evaluate(value => localStorage.setItem("xv-layout:/samples/aeb",JSON.stringify(value)),layout);
    await page.reload();
    await page.waitForFunction(expected => window.__xvScene?.showGrid === expected,grid);
  }
  await restoreAeb(legacy, true);
  assert.deepEqual((await saved("aeb")).inner,preset.inner);
  await restoreAeb({...legacy, layoutEntry:"local:Grid off"}, false);
  assert.deepEqual((await saved("aeb")).inner,legacy.inner);
  await page.goto(new URL("?lang=zh",base).href);
  await page.evaluate(() => localStorage.removeItem("xv-layout:/samples/aeb"));
  for (const id of ["aeb","omni"]) {
    await card(id);
    await at('[data-demo-layout="demo:'+id+':1"]').click();
    await at('[data-demo-layout="demo:'+id+':1"][aria-pressed=true]').waitFor();
    await closeScene();
    const draft = await saved(id), original = await copies(id);
    assert.ok(draft.layoutEntry.startsWith("local:") && !draft.inner.windows.scene3d);
    assert.equal(Object.keys(original).length,1);

    await home();
    await card(id);
    assert.deepEqual(await saved(id),draft,"A preview must leave the previous draft intact");
    await home();
    await gallery.locator("[data-launch-recent]").first().click();
    await at('[data-demo-layout^="local:"][aria-pressed=true]').waitFor();
    assert.equal(await scene.count(),0);
    assert.deepEqual((await saved(id)).inner,draft.inner);

    await home();
    await card(id);
    await closeScene();
    const updated = await copies(id);
    assert.deepEqual(updated[draft.layoutEntry.slice(6)],original[draft.layoutEntry.slice(6)]);
    assert.ok(Object.values(updated).some(item => JSON.stringify(item.layout.inner)===JSON.stringify(draft.inner)),
      "The first edit of a fresh example must retain the previous unsaved work");
    await home();
  }
  // A stale local layout must not shadow a sample link either.
  await page.goto(new URL("?sample=omni",base).href);
  await scene.waitFor();
  // Shared links still opt in to a specific layout, but should not affect subsequent cards.
  const draft = await saved("aeb");
  const encoded = Buffer.from(JSON.stringify(draft)).toString("base64url");
  await page.goto(new URL("?sample=aeb&layout="+encoded,base).href);
  await at('[data-demo-layout^="local:"][aria-pressed=true]').waitFor();
  assert.equal(await scene.count(),0);
  await home();
  await card("omni");
  await home();
  await card("aeb");
  for (const id of ["aeb","omni"]) {
    if (id==="omni") {
      await home();
      await card(id);
    }
    const missing = at('[data-demo-layout="project:perception"] .xv-layout-missing');
    if (await missing.count()) assert.doesNotMatch(await missing.innerText(),/3D/);
    await at('[data-demo-tab="2"]').click();
    await at('[data-demo-layout="auto"]').click();
    const world = id==="aeb" ? "road" : "robot";
    await at('[data-panel-id="review-scene3d"] [data-world="'+world+'"]').waitFor();
    const auto = (await saved(id)).inner.windows["review-scene3d"];
    const state = await page.evaluate(id => JSON.parse(window.__xvPkg.channels_json())
      .find(ch => ch.topic==="/"+id+"/state").id,id);
    assert.equal(auto.bindId,state);
    await closeScene();
    await showSidebar(page, "panels");
    await at('[data-rail-type="scene3d"]').click();
    await at('[data-world="'+world+'"]').waitFor();
    const added = Object.values((await saved(id)).inner.windows).find(w=>w.type==="scene3d");
    assert.equal(added.bindId,state,"Manual add binds to the device instead of the first JSON channel");
  }
  assert.deepEqual(errors,[]);
  console.log("OK AEB and omni: same-source reopen, recent, saved baseline, draft, links, auto and manual binding");
} finally {
  await browser.close();
}
