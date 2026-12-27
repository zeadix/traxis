// Check scan coverage independently of visible panels, then export an offline
// report from a pair of synthetic segments. No camera/recording data on disk.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright";
import {sparse} from "./lib/indexed-mcap.mjs";

function segment(seconds) {
  const buffer=Buffer.alloc(30000);
  sparse(buffer.length,(head,tail,pos)=>{
    head.copy(buffer);
    tail.copy(buffer,pos);
  },seconds);
  return {name:seconds+".mcap",mimeType:"application/octet-stream",buffer};
}

const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(20000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto((process.env.XV_BASE??"http://localhost:5183")+"/?pkg=/samples/drive&lang=zh");
  const center=page.locator("[data-event-center]");
  const dialog=page.locator(".xv-audit");
  async function audit() {
    if (!await center.isVisible()) await page.getByRole("button",{name:"事件轨",exact:true}).click();
    await center.click();
    await dialog.locator("[data-audit-run]").click();
    await dialog.locator(".xv-audit-summary").waitFor();
  }
  async function close() {
    await dialog.getByRole("button",{name:"关闭",exact:true}).click();
    await dialog.waitFor({state:"hidden"});
  }
  await audit();
  assert.match(await dialog.locator(".xv-audit-summary").textContent(),/11283/);
  assert.match(await dialog.textContent(),/\/system\/logs/);
  assert.doesNotMatch(await dialog.locator(".xv-audit-summary").textContent(),/部分数据无法分析/);
  await dialog.getByLabel("固定坐标系").fill("map");
  await dialog.getByLabel("目标坐标系").fill("missing_test_frame");
  await dialog.locator("[data-audit-run]").click();
  await dialog.locator(".xv-audit-summary").waitFor();
  await dialog.getByRole("searchbox").fill("missing_test_frame");
  assert.match(await dialog.locator(".xv-audit-results").textContent(),/TF 链路断开/);
  await close();

  await page.locator("#xv-open-menu").click();
  const [picker]=await Promise.all([page.waitForEvent("filechooser"),page.locator("[data-open-sequence]").click()]);
  await picker.setFiles([segment(132),segment(0)]);
  await page.locator(".xv-mcap-nav").waitFor();
  await audit();
  assert.equal(await dialog.locator("[data-audit-result]").count(),1);
  await close();

  const openAnnotations=page.locator('[data-panel-tool="annotations"]');
  if (!await openAnnotations.isVisible()) await page.locator('[data-window-switch="panels"]').click();
  await openAnnotations.click();
  const controls=page.locator(".xv-report-controls");
  await controls.locator("summary").click();
  await controls.getByRole("searchbox").fill("speed");
  await controls.locator("textarea").fill("synthetic test <b>");
  const png=await page.evaluate(()=>document.createElement("canvas").toDataURL().split(",")[1]);
  await controls.locator('input[type="file"]').setInputFiles({
    name:"do-not-include.png", mimeType:"image/png",buffer:Buffer.from(png,"base64")
  });
  await controls.locator("img").waitFor();
  async function report() {
    const [download]=await Promise.all([
      page.waitForEvent("download"),
      controls.locator('[data-annot="report"]').click()
    ]);
    return readFile(await download.path(),"utf8");
  }
  const html=await report();
  assert.match(html,/synthetic test &lt;b&gt;/);
  assert.match(html,/132\.000s/);
  assert.match(html,/\/speed · 长间隔/);
  assert.match(html,/data:image\/jpeg;base64,/);
  assert.doesNotMatch(html,/do-not-include|mem:conv|132\.mcap|\/system\/logs/);
  await controls.getByRole("searchbox").fill("no-match");
  await controls.locator("span button").click();
  const filtered=await report();
  assert.doesNotMatch(filtered,/data:image\/jpeg;base64,|\/speed · 长间隔/);
  assert.deepEqual(errors,[]);
  console.log("OK · whole XVP scan, cross-file report, screenshot and privacy filters");
} finally {
  await browser.close();
}
