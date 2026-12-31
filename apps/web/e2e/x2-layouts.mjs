// Apply templates, imported layouts and public registry entries in the dock.
import assert from "node:assert/strict";
import { chromium } from "playwright";
const base=new URL(process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183");
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1600,height:950},locale:"zh-CN"});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const dock=page.locator("[data-demo-dock]");
  const titles=()=>page.locator(".xv-mosaic--inner .mosaic-window-title").allTextContents();
  const open=async()=>{
    await page.keyboard.press("Control+Shift+k");
    await dock.waitFor();
    assert.equal(await page.locator("[data-layout-library]").count(),0);
  };
  async function select(id){
    await dock.locator('[data-demo-layout="'+id+'"]').click();
    await dock.locator('[data-demo-layout="'+id+'"][aria-pressed=true]').waitFor();
  }
  async function importer(){
    await open();
    await dock.locator("[data-layout-transfer]").click();
  }
  const upload=dock.locator("[data-layout-import-foxglove-input]");
  const broken="**/registry/layouts/minimal-drive.json";
  await page.route(broken,route=>route.fulfill({json:{version:2}}));
  await page.goto(new URL("?pkg=/samples/drive&theme=dark&lang=zh",base).href);
  await page.locator("[data-xv-workspace]").waitFor();
  await open();
  await dock.locator('[data-demo-tab="0"]').click();
  for(const id of ["ros1","ros2","px4","perception","remote"])await dock.locator('[data-tpl="'+id+'"]').first().waitFor();
  await dock.locator("[data-layout-retry]").waitFor();
  await dock.locator("[data-gallery-entry=drive-review]").waitFor();
  assert.equal(await dock.locator("[data-gallery-entry=minimal-drive]").count(),0);
  await page.unroute(broken);
  await dock.locator("[data-layout-retry]").click();
  await dock.locator("[data-gallery-entry=minimal-drive]").waitFor();
  assert.equal(await dock.locator("[data-gallery-entry=drive-review]").count(),1);
  assert.equal(await dock.locator("[data-layout-retry]").count(),0);
  await select("template:remote");
  const remote=await titles();
  for(const name of ["曲线图","日志","原始消息","表格"])assert.ok(remote.some(t=>t.startsWith(name)),remote.join(","));
  assert.ok(!remote.some(t=>t.startsWith("相机")));
  await open();
  await select("project:perception");
  const perception=await titles();
  for(const name of ["诊断","状态机"])assert.ok(perception.some(t=>t.startsWith(name)),perception.join(","));
  await importer();
  const [picker]=await Promise.all([page.waitForEvent("filechooser"),dock.getByRole("button",{name:/导入 Foxglove 布局/}).click()]);
  await picker.setFiles("e2e/fixtures/foxglove-drive.json");
  await dock.locator(".xv-lib-message").filter({hasText:"TabControl"}).waitFor();
  assert.deepEqual(await titles(),perception);
  await select("local:foxglove-drive");
  for(const name of ["3D","Plot","Log"])assert.ok((await titles()).some(t=>t.includes(name)));
  await page.locator(".xv-plot").first().waitFor();
  const plot=await page.evaluate(()=>Object.values(JSON.parse(localStorage.getItem("xv-layout:/samples/drive")).inner.windows).find(w=>w.type==="plot"));
  assert.ok(plot.settings.series.length>0);
  const before=await titles();
  await importer();
  await upload.setInputFiles("e2e/fixtures/foxglove-none.json");
  await dock.locator(".xv-lib-message").filter({hasText:"Foxglove"}).waitFor();
  assert.deepEqual(await titles(),before);
  await upload.setInputFiles("e2e/fixtures/foxglove-ros2.json");
  await select("local:foxglove-ros2");
  for(const title of ["Map","Gauge","Indicators"])assert.ok((await titles()).includes(title));
  assert.equal(await page.locator('[data-panel-type="trajectory"]').count(),1);
  await importer();
  await upload.setInputFiles({
    name:"map.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({firstMap:"Map!gps",panels:{"Map!gps":{type:"Map",state:{topics:["/vehicle/gps/fix"]}}}})),
  });
  await select("local:map");
  await page.locator('[data-panel-type="map"] [data-map-state="ready"]').waitFor();
  assert.equal(await page.locator('[data-map-channel] option:checked').textContent(),"/vehicle/gps/fix");
  await open();
  await dock.locator('[data-demo-tab="0"]').click();
  await dock.locator("[data-gallery-entry=drive-review]").waitFor();
  await select("gallery:minimal-drive");
  assert.ok((await titles()).some(t=>t.includes("3D 场景")));
  assert.ok((await titles()).includes("曲线图"));
  const steering=page.locator('[data-steering-focus=true] canvas[aria-label*="°"]');
  await steering.waitFor();
  await open();
  await select("gallery:drive-review");
  await steering.waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('[data-panel-type=video] canvas[data-pts-us]').length===4);
  assert.deepEqual(errors,[]);
  console.log("OK framework templates, diagnostics, Foxglove import and failure, GPS and registry retry");
} finally {await browser.close();}
