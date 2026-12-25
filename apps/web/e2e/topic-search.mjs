/** Only public sample channels. Exercise the real picker with keyboard and pointer events. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { skinIds } from "./lib/skins.mjs";

const browser = await chromium.launch();
const page = await browser.newPage({viewport:{width:1440,height:900}, locale:"zh-CN"});
const errors = [];
page.on("pageerror",e=>errors.push(e.message));
page.setDefaultTimeout(12000);
const url = new URL(process.env.APP_URL ?? "http://localhost:5183");
url.searchParams.set("pkg","/samples/drive");
url.searchParams.set("desk","engineering");
url.searchParams.set("lang","zh");
const popup = page.locator(".xv-topic-popup");
const search = popup.getByRole("combobox");
const options = popup.getByRole("option");
const active = popup.locator('[data-active=true]');
const path = el=>el.evaluate(s=>s.selectedOptions[0]?.dataset.topic ?? s.selectedOptions[0]?.label);
async function filter(control,text) {
  await control.click();
  await search.waitFor();
  assert.ok(await search.evaluate(el=>document.activeElement===el));
  await search.fill(text);
}
try {
  await page.goto(url.href);
  const scene = page.locator("[data-scene-channel]").first();
  await scene.waitFor();
  const before = await path(scene);
  await filter(scene,"  lnELinEs   ");
  assert.equal(await active.locator("span").innerText(),"/map/lane_lines");
  assert.equal(await path(scene),before);
  await search.press("Escape");
  assert.equal(await path(scene),before);
  assert.ok(await scene.evaluate(el=>document.activeElement===el));
  await page.keyboard.type("  LANE_LiNEs ");
  await search.press("Enter");
  assert.equal(await path(scene),"/map/lane_lines");
  await popup.waitFor({state:"detached"});
  const tf = page.locator(".xv-scene [data-tf-channel]").first();
  await filter(tf,"  /Tf  ");
  assert.ok((await options.count())>0);
  await search.press("Escape");
  await page.locator(".xv-panel-kind--scene3d .xv-panel-settings-btn").click();
  const layers = page.locator(".xv-layer-tree");
  await layers.locator("input[type=search]").fill("   lNeLInes ");
  assert.equal(await layers.locator("input[type=checkbox]").count(),1);
  await page.locator(".xv-settings-drawer button").first().click();
  const cameras = page.locator(".xv-wall-actions button").filter({hasText:"6/6"});
  await cameras.click();
  await page.locator(".xv-camera-choices input[type=search]").fill("  rEaR  ");
  const cameraChoices = page.locator(".xv-camera-choices label");
  assert.equal(await cameraChoices.count(),2);
  assert.ok((await cameraChoices.allInnerTexts()).every(text=>text.includes("/rear/")));
  assert.equal(await page.locator(".xv-wall [data-camera]").count(),6);
  await cameras.click();

  const log = page.locator('[data-panel-type="log"] [data-topic-picker]');
  const original = await path(log);
  await filter(log,"  no-topic-#-42   ");
  await popup.getByRole("status").waitFor();
  await search.press("Enter");
  assert.equal(await path(log),original);
  assert.equal(await options.count(),0);
  await search.fill("  ");
  assert.ok(await options.count() < await log.locator("option").count());
  await search.press("PageDown");
  await search.press("PageDown");
  const chosen = await active.locator("span").innerText();
  await search.press("Enter");
  assert.equal(await path(log),chosen);

  await page.locator(".xv-player__btn--primary").click();
  await filter(log,"  veh STaTe ");
  await page.waitForTimeout(500);
  assert.equal(await active.innerText(),"/vehicle/state");
  await active.click();
  await page.locator(".xv-player__btn--primary").click();
  assert.equal(await path(log),"/vehicle/state");
  await page.locator(".xv-mosaic--inner .mosaic-tab-toolbar-controls .xv-panel-settings-btn").click();
  const binding = page.locator('[data-editing=log] select[data-topic-picker]');
  assert.equal(await binding.inputValue(),await log.inputValue());
  await filter(binding,"  SyStEvTs ");
  assert.equal(await active.innerText(),"/system/events");
  await search.dispatchEvent("keydown",{key:"Enter",isComposing:true});
  assert.equal(await path(log),"/vehicle/state");
  await search.press("Enter");
  assert.equal(await path(log),"/system/events");
  await filter(binding,"VEH");
  await page.locator(".xv-header").click({position:{x:2,y:2}});
  await popup.waitFor({state:"detached"});
  assert.equal(await path(log),"/system/events");
  await page.locator(".xv-settings-drawer button").first().click();

  for (const skin of skinIds) {
    for (const theme of ["dark","light"]) {
      url.searchParams.set("skin",skin);
      url.searchParams.set("theme",theme);
      url.searchParams.set("lang",theme==="dark"?"zh":"en");
      await page.setViewportSize({width:420,height:760});
      await page.goto(url.href);
      await filter(scene,"   /PlAnNiNg/SCENE/OBJECTs   ");
      await page.waitForFunction(()=>document.querySelector("[data-scene-backend]")?.dataset.sceneBackend);
      assert.equal(await search.inputValue(),"   /PlAnNiNg/SCENE/OBJECTs   ");
      const rect=await popup.boundingBox();
      assert.ok(rect.x>=0 && rect.y>=0 && rect.x+rect.width<=420 && rect.y+rect.height<=760);
      assert.equal(await active.locator("span").innerText(),"/planning/scene/objects");
      await active.click();
      assert.equal(await path(scene),"/planning/scene/objects");
    }
  }
  assert.deepEqual(errors,[]);
  console.log("OK topic search, escape, IME, paging, playback, two-way bindings, TF, layers, cameras and", skinIds.length*2, "narrow appearances");
} finally { await browser.close(); }
