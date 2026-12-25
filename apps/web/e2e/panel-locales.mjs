// Swap languages on a paused recording. Do not rebuild media or rewrite saved titles.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { waitForVideos } from "./lib/video.mjs";

const base=process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1560,height:940}});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  const at=selector=>page.locator(selector);
  const switchTo=async lang=>{
    await at(".xv-look-toggle").click();
    await at("#xv-app-settings select").selectOption(lang);
    if(await at("#xv-app-settings select").isVisible())await at(".xv-look-toggle").click();
    await at('html[lang="'+(lang==="en"?"en":"zh-CN")+'"]').waitFor();
  };
  const layout=JSON.parse(readFileSync("public/samples/drive/layout.json","utf8"));
  Object.assign(layout.inner.windows["video-0"],{title:"camera 0"});
  Object.assign(layout.inner.windows["plot-2"],{title:"Plot"});
  Object.assign(layout.inner.windows["raw-4"],{title:"Raw · state"});
  Object.assign(layout.inner.windows["log-3"],{title:"Notes · Run 12"});
  const url=new URL("/?pkg=/samples/drive&lang=zh",base);
  url.searchParams.set("layout",Buffer.from(JSON.stringify(layout)).toString("base64url"));
  await page.goto(url.href);
  assert.ok(await waitForVideos(page,4,15000));
  const titles=()=>at(".xv-panel-name").allTextContents();
  const original=await titles();
  for(const label of ["相机 0","曲线图","原始消息 · state","Notes · Run 12"])assert.ok(original.includes(label),label);
  const video=await at("[data-xv-video] canvas").first().elementHandle();
  const geometry=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("xv-layout:/samples/drive")).inner);
  const before=await geometry();
  await switchTo("en");
  for(const label of ["Camera 0","Plot","Raw · state","Notes · Run 12"])assert.ok((await titles()).includes(label),label);
  await switchTo("zh");
  assert.deepEqual(await titles(),original);
  assert.deepEqual(await geometry(),before);
  assert.ok(await video.evaluate(c=>c.isConnected));

  // Check the actual localized names in the catalog, including keyboard search in the other language.
  const dock=at("[data-panel-dock]");
  if(!await dock.isVisible())await at("[data-window-switch=panels]").click();
  await dock.waitFor();
  const catalog=()=>dock.locator("[data-rail-type],[data-panel-tool]").evaluateAll(rows=>
    Object.fromEntries(rows.map(r=>[r.dataset.railType??r.dataset.panelTool,r.title])));
  const zh=await catalog();
  assert.ok(Object.keys(zh).length>=30);
  for(const [id,label] of Object.entries(zh))if(id!=="markdown")assert.match(label,/\p{Script=Han}/u,id);
  const search=dock.locator("input[type=search]");
  await search.fill("  pLoT  ");
  await dock.locator('[data-rail-type="plot"][title="曲线图"]').waitFor();
  await switchTo("en");
  assert.equal(await search.inputValue(),"  pLoT  ");
  await search.fill("原始消息");
  await dock.locator('[data-rail-type="raw"][title="Raw"]').waitFor();
  await search.clear();
  const en=await catalog();
  assert.deepEqual(Object.keys(en).sort(),Object.keys(zh).sort());
  for(const [id,label] of Object.entries(en)){
    assert.match(label,/[a-z]/i,id);
    assert.doesNotMatch(label,/\p{Script=Han}/u,id);
  }
  await page.keyboard.press("Control+Shift+k");
  await at("[data-layout-tab=sample]").click();
  const sample=at("[data-gallery-entry=minimal-drive]");
  await sample.waitFor();
  assert.match(await sample.innerText(),/3D \+ Plot/);
  const tip=sample.locator("[data-panel-preview=plot] title");
  assert.equal(await tip.textContent(),"Plot");
  await switchTo("zh");
  assert.match(await sample.innerText(),/曲线图/);
  assert.equal(await tip.textContent(),"曲线图");
  assert.deepEqual(errors,[]);
  console.log("OK bilingual catalog entries",Object.keys(zh).length,"legacy titles, live switch, preview and video continuity");
} finally { await browser.close(); }
