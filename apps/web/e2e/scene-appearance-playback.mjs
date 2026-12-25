/** Check display-only overrides against the built-in synthetic drive recording. */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1600,height:960}});
  page.setDefaultTimeout(16000);
  const errors = [];
  page.on("pageerror", e=>errors.push(e.message));
  await page.goto(base + "/?pkg=/samples/drive&theme=light&skin=studio&lang=en");
  const scene = page.locator(".xv-scene").first();
  const progress = page.locator("canvas[aria-valuenow]").first();
  await page.waitForFunction(()=>window.__xvSceneRef?.points?.vertexCount > 0);
  const snapshot = () => page.evaluate(()=>{
    const sc = window.__xvSceneRef;
    const {dist,yaw,pitch,target} = window.__xvCamera;
    return {
      count:sc.points.vertexCount, first:Array.from(sc.points.vertexData.slice(0,7)),
      size:sc.points.sizes?.[0], camera:{dist,yaw,pitch,target}, theme:sc.appearance.mode,
    };
  });
  await page.locator(".xv-panel-kind--scene3d .xv-panel-settings-btn").first().click();
  const drawer = page.locator(".xv-scene-style");
  const heading = drawer.locator(":scope > summary");
  await heading.click();
  await drawer.locator("[data-scene-section=files] > summary").click();
  const load = style => drawer.locator("input[type=file]").setInputFiles({
    name:"style.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(style)),
  });
  const before = await snapshot();
  const time = await progress.getAttribute("aria-valuenow");
  await page.evaluate(()=>{window.retainedCloud=window.__xvSceneRef.points.vertexData});
  await drawer.locator("[data-scene-backdrop]").selectOption("soft");
  await drawer.locator("[data-scene-gradient]").fill("36");
  await page.waitForFunction(()=>window.__xvSceneRef.appearance.gradientStrength===.36);
  await heading.click();
  assert.equal(await drawer.locator("[data-scene-gradient]").isVisible(),false);
  assert.equal(await page.evaluate(()=>window.retainedCloud===window.__xvSceneRef.points.vertexData),true);
  assert.deepEqual(await snapshot(),before);
  assert.equal(await progress.getAttribute("aria-valuenow"),time);
  await heading.click();
  assert.equal(await drawer.locator("[data-scene-gradient]").inputValue(),"36");
  assert.ok(await drawer.locator("[data-scene-export]").isVisible());
  const painted = {
    mode:"dark", contrast:false, topics:{
      "/sensors/lidar/points":{cloud:{mode:"flat",size:6},color:{light:"#ff0000",dark:"#00ff00"}},
    },
  };
  await load(painted);
  await page.waitForFunction(()=>window.__xvSceneRef?.points?.sizes?.[0]===6);
  const after = await snapshot();
  assert.deepEqual(after.first.slice(3,6),[0,1,0]);
  assert.deepEqual(after.first.slice(0,3),before.first.slice(0,3));
  assert.deepEqual(after.camera,before.camera);
  assert.equal(after.count,before.count);
  assert.equal(after.theme,"dark");
  assert.equal(await progress.getAttribute("aria-valuenow"),time);
  await scene.locator("[data-cloud-toggle]").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    scene.getByRole("button",{name:"PLY",exact:true}).click(),
  ]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const first = Buffer.concat(chunks).toString().split("end_header\n")[1].split("\n")[0].split(" ").map(Number);
  assert.deepEqual(first.slice(3),before.first.slice(3,6).map(x=>Math.round(x*255)));
  await scene.locator("[data-cloud-toggle]").click();
  await load({cloud:{mode:"field",field:"z",palette:"viridis",min:-1,max:2}});
  const legend = scene.locator("[data-cloud-legend=z]");
  await legend.locator("i").waitFor();
  assert.match(await legend.innerText(),/-1\s*2/);
  await load({cloud:{mode:"field",field:"unavailable_test"}});
  await scene.getByText(/unavailable_test.*unavailable/).waitFor();
  assert.deepEqual((await snapshot()).first,before.first);
  await load(painted);
  await page.waitForFunction(()=>window.__xvSceneRef?.points?.sizes?.[0]===6);
  const mode = drawer.locator("[data-scene-mode]");
  const play = page.locator(".xv-player__center button[aria-keyshortcuts=Space]").first();
  await play.click();
  const running = async t => page.waitForFunction(t=>Number(document.querySelector("canvas[aria-valuenow]")?.getAttribute("aria-valuenow"))>t+.1,t);
  await running(Number(time));
  await mode.selectOption("light");
  await page.waitForFunction(()=>window.__xvSceneRef?.appearance?.mode==="light" && window.__xvSceneRef?.points?.vertexData[3]===1);
  await running(Number(await progress.getAttribute("aria-valuenow")));
  await play.click();
  assert.deepEqual((await snapshot()).camera,before.camera);
  // Copy the current 3D panel, edit one instance, then reload its saved layout.
  await scene.locator("canvas.xv-scene-canvas").click();
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await page.locator(".xv-scene[data-scene-theme=light]").nth(1).waitFor();
  await heading.waitFor();
  assert.equal(await drawer.evaluate(el=>el.open),false);
  await heading.click();
  await mode.selectOption("dark");
  await drawer.locator("[data-scene-backdrop]").selectOption("soft");
  const verifySplit = async () => {
    await page.locator(".xv-scene[data-scene-theme=light][data-scene-background=twilight]").waitFor();
    await page.locator(".xv-scene[data-scene-theme=dark][data-scene-background=soft]").waitFor();
    assert.equal(await page.locator(".xv-scene").count(),2);
  };
  await verifySplit();
  await page.reload();
  await verifySplit();
  assert.deepEqual(errors,[]);
  console.log("PASS cloud overrides, ranges, raw PLY, camera, playback, independent panel styles across reload");
} finally {
  await browser.close();
}
