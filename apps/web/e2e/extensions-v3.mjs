// Real menu and preferences flow. Uses isolated Chromium and the bundled synthetic recording.
import { showSidebar } from "./lib/sidebar.mjs";
import {chromium} from "playwright";
import assert from "node:assert/strict";
import {zipStore} from "../../../tools/xvext.mjs";
const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:1680,height:1000}});
page.setDefaultTimeout(12000);
const errors=[];
page.on("pageerror",e=>errors.push(e.message));
const el=selector=>page.locator(selector).first();
const click=selector=>el(selector).click();
const visible=selector=>el(selector).waitFor({state:"visible"});
const manager=async()=>{
  if(await el(".xv-ext-manager").isVisible())return;
  await click('[data-shell-menu="工具"]');
  await click('[data-menu-window="extensions"]');
};
const frame='[data-ext-sandbox="signal-lab/summary"][data-ext-phase="ready"]';
const base=process.env.APP_URL??"http://localhost:5183";
try{
  await page.goto(base+"/?pkg=/samples/drive&theme=light",{waitUntil:"domcontentloaded"});
  await visible('[data-panel-type="raw"]');
  await manager();
  // A local package must pass explicit permission review before it can paint.
  const overlayFile={name:"visual.xvext",mimeType:"application/zip",buffer:zipStore([
    ["manifest.json",Buffer.from(JSON.stringify({name:"visual-test",version:"1.0.0",engines:">=3.0.0",
      permissions:["data:read"],contributes:{imageOverlays:[{id:"guide"}],timelineTracks:[{id:"tick"}]}}))],
    ["main.js",Buffer.from('xvdata.registerOverlay("guide",()=>[{x:.2,y:.3,label:"Guide"}]);xvdata.registerOverlay("tick",()=>[{x:.5,y:0}]);')]
  ])};
  const visual='[data-ext-installed="visual-test"]';
  const input=el('[data-ext-package="file"]');
  const oldManifest={name:"old-engine",version:"1.0.0",engines:">=2.0.0",
    contributes:{commands:[{id:"test"}]}};
  const oldSource='throw Error("Old engine package must never run")';
  const legacyFile={name:"old.xvext",mimeType:"application/zip",buffer:zipStore([
    ["manifest.json",Buffer.from(JSON.stringify(oldManifest))],["main.js",Buffer.from(oldSource)]
  ])};
  await input.setInputFiles(legacyFile);
  await visible('[data-ext-package-notice="error"]');
  assert.match(await el('[data-ext-package-notice="error"]').innerText(),/API v3/);
  assert.equal(await page.locator('[data-ext-installed="old-engine"]').count(),0);
  page.once("dialog",d=>d.dismiss());
  await input.setInputFiles(overlayFile);
  await page.waitForFunction(()=>document.querySelector('[data-ext-package-notice="error"]')?.textContent.includes("已取消"));
  assert.equal(await page.locator(visual).count(),0);
  page.once("dialog",d=>d.accept());
  await input.setInputFiles(overlayFile);
  await visible(visual);
  await visible('[data-extension-layer="visual-test/tick"] rect');
  await visible('[data-extension-layer="visual-test/guide"] circle');
  await el(visual).getByText("停用并阻止此来源").click();
  await page.locator('[data-extension-layer="visual-test/tick"]').waitFor({state:"detached"});
  assert.ok(await el(visual+' [data-ext-package-action="toggle"]').isDisabled());
  await el(visual).getByText("解除来源限制").click();
  await click(visual+' [data-ext-package-action="remove"]');
  await page.locator(visual).waitFor({state:"detached"});
  console.log("OK local permission decline and approval, overlays, source block and cleanup");
  await click('[data-ext-package-install="signal-lab"]');
  const card='[data-ext-installed="signal-lab"]';
  await visible(card);
  await click(card+" summary");
  await el(card+' input[type=checkbox]').check();
  await visible('[data-shell-menu="Signal Lab"]');
  await el('[data-shell-menu="Signal Lab"]').focus();
  await page.keyboard.press("Control+Alt+j");
  await visible("dialog [data-ext-phase=ready]");
  await page.keyboard.press("Escape");
  await click('[data-shell-menu="窗口"]');
  await click('.xv-menu-item:has-text("Signal Inspector")');
  await visible(frame);
  await click('.xv-look-toggle');
  await el('[data-extension-skins]').selectOption("signal-lab.ocean");
  await click('.xv-look-toggle');
  const locale=el('.xv-appbar .xv-language-select');
  await visible('.xv-appbar .xv-language-select');
  assert.equal(await locale.locator('option[value="es"]').count(),1);
  await locale.selectOption("es");
  await visible('[data-shell-menu="Herramientas"]');
  assert.equal(await page.locator("html").getAttribute("data-skin"),"signal-lab.ocean");
  await locale.selectOption("zh");
  await page.keyboard.press("Control+k");
  await el(".xv-palette__input").fill("Signal Monitor");
  await el(".xv-palette__input").press("Enter");
  await visible('[data-ext-sandbox="signal-lab/signal"][data-ext-phase="ready"]');
  assert.ok((await page.locator(".xv-panel-name").allTextContents()).some(s=>s.includes("Signal Monitor")));
  await manager();
  if(!await el(card+" details").evaluate(e=>e.open))await click(card+" summary");
  const markers=el(card+' .xv-ext-field input[type="checkbox"]');
  await markers.uncheck();
  // Simulate a pre-release browser profile containing an old package beside a valid one.
  await page.evaluate(({manifest,source})=>new Promise((resolve,reject)=>{
    const request=indexedDB.open("xvdata-extensions");
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const db=request.result;
      const tx=db.transaction("extensions","readwrite");
      tx.objectStore("extensions").put({manifest,source,from:"previous-install"});
      tx.oncomplete=()=>{db.close();resolve();};
      tx.onabort=()=>reject(tx.error);
    };
  }),{manifest:oldManifest,source:oldSource});
  await page.reload({waitUntil:"domcontentloaded"});
  await visible(frame);
  await manager();
  if(!await el(card+" details").evaluate(e=>e.open))await click(card+" summary");
  assert.ok(!await markers.isChecked());
  assert.ok(await page.evaluate(()=>!window.__xvExt.list().some(e=>e.name==="old-engine")
    && window.__xvExt.errors("old-engine").some(e=>e.includes("API v3"))));
  console.log("OK old engine rejected on install and startup alongside API 3");
  await markers.check();
  console.log("OK menu, window, keyboard, dialog, panel title, locale, theme, restore");
  await click("#xv-open-menu");
  await click("[data-open-url]");
  await el(".xv-header__source").fill("lab:wave");
  await el(".xv-header__source").press("Enter");
  await page.waitForFunction(()=>window.__xvExt.source()?.messages===301,null,{timeout:15000});
  await visible('[data-extension-layer="signal-lab/quarters"] rect');
  const raw=el("[data-panel-type=raw] select");
  if(!(await raw.isVisible())){
    await showSidebar(page, "panels");
    await click('[data-rail-type="raw"]');
  }
  await raw.selectOption({label:"/lab/value"});
  await page.waitForFunction(()=>document.querySelector("[data-panel-type=raw] pre")?.textContent.includes("unit"));
  await raw.selectOption({label:"/lab/squared · signal-lab"});
  await page.waitForFunction(()=>document.querySelector("[data-panel-type=raw] pre")?.textContent.includes("squared"));
  await click("[data-share-derived]");
  await page.waitForFunction(()=>document.querySelector("[data-share-derived]")?.disabled);
  await raw.selectOption({label:"/derived/signal-lab/squared"});
  await page.waitForFunction(()=>document.querySelector("[data-panel-type=raw] pre")?.textContent.includes("squared"));
  const background=page.frames().find(f=>f.url().includes("/ext-sandbox/"));
  const result=await background.evaluate(async()=>{
    const [c]=await xvdata.channels();
    const range=await xvdata.query(c.id,0,1e9,5);
    const bytes=await xvdata.bytes(c.id,0);
    const source=JSON.parse(new TextDecoder().decode(bytes));
    // Tiny test module exporting an i32 constant.
    const wasm=Uint8Array.of(0,97,115,109,1,0,0,0,1,5,1,96,0,1,127,3,2,1,0,7,5,1,1,102,0,0,10,6,1,4,0,65,42,11);
    return [xvdata.version,range.messages.length,range.truncated,source.value,await xvdata.runWasm(wasm.buffer,"f")];
  });
  assert.deepEqual(result,[3,5,true,0,42]);
  console.log("OK worker, WASM, range, binary, data source, decoder, virtual topic, timeline");
  await el('.xv-recording-tools input[type=file]').setInputFiles({name:"numbers.labdata",mimeType:"application/json",buffer:Buffer.from("[1,2,3]")});
  await page.waitForFunction(()=>window.__xvExt.source()?.messages===3);
  await manager();
  await click(card+' [data-ext-package-action="toggle"]');
  await page.waitForFunction(()=>document.documentElement.dataset.skin==="studio");
  assert.equal(await page.locator('[data-shell-menu="Signal Lab"]').count(),0);
  await click(card+' [data-ext-package-action="remove"]');
  await page.locator(card).waitFor({state:"detached"});
  assert.deepEqual(errors,[]);
  console.log("OK local file handler, disable, skin fallback, cleanup");
}catch(e){
  console.log("Errors",errors.slice(0,3),await page.evaluate(()=>[window.__xvExt?.errors("signal-lab"),document.querySelector(".xv-ext-notice")?.textContent,document.querySelector("[data-panel-type=raw] pre")?.textContent?.slice(0,100)]));
  throw e;
}finally{await browser.close();}
