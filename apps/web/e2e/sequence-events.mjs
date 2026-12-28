// Fully synthetic segments. Deliberate 3-second gap at the file boundary.
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {sparse} from "./lib/indexed-mcap.mjs";
import {dismissLaunch} from "./lib/launch.mjs";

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
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto((process.env.XV_BASE??"http://localhost:5183")+"/?lang=zh");
  await dismissLaunch(page);
  await page.locator("#xv-open-menu").click();
  const [picker]=await Promise.all([page.waitForEvent("filechooser"),page.locator("[data-open-sequence]").click()]);
  await picker.setFiles([segment(132),segment(0)]);
  await page.locator(".xv-mcap-nav").waitFor();
  const start=await page.evaluate(()=>window.__xvPkg.start_time_ns());
  assert.equal(start,1_700_000_000_000_000_000);
  await page.getByRole("button",{name:"事件轨",exact:true}).click();
  const center=page.locator("[data-event-center]");
  await center.click();
  const dialog=page.locator(".xv-audit");
  await dialog.locator("[data-audit-run]").click();
  const rows=dialog.locator("[data-audit-result]");
  await rows.first().waitFor();
  assert.equal(await rows.count(),1);
  assert.match(await rows.first().textContent(),/132\.000 s.*speed.*3000/);
  assert.match(await dialog.locator(".xv-audit-summary").textContent(),/260/);
  assert.equal(start,await page.evaluate(()=>window.__xvPkg.start_time_ns()));
  await rows.first().locator("button").first().click();
  await page.waitForFunction(origin=>window.__xvPkg.start_time_ns()===origin+132e9,start);
  await center.click();
  await rows.first().waitFor();
  await dialog.getByRole("button",{name:"信号分析",exact:true}).click();
  await dialog.locator(".xv-audit-rule select").first().selectOption("1");
  await dialog.locator(".xv-audit-rule input").first().fill("speed >= 128 for 1 s");
  await dialog.locator("[data-audit-run]").click();
  await rows.nth(1).waitFor();
  assert.equal(await rows.count(),2);
  assert.match(await rows.nth(1).textContent(),/261\.000 s/);
  const first=dialog.locator(".xv-audit-rule input").first();
  const second=dialog.locator(".xv-audit-rule").nth(1);
  await first.fill("(speed >= 128 for 1 s");
  assert.ok(await dialog.locator("[data-audit-run]").isDisabled());
  await second.locator("select").first().selectOption("1");
  await second.locator("input").fill("speed >= 128 for 1 s)");
  await dialog.locator("[data-audit-run]").click();
  await rows.nth(1).filter({hasText:"∩"}).waitFor();
  assert.equal(await rows.count(),2);
  await dialog.getByRole("searchbox").fill("  UNKNOWN ");
  await rows.first().waitFor({state:"hidden"});
  await dialog.getByRole("button",{name:"关闭",exact:true}).click();
  await dialog.waitFor({state:"hidden"});
  assert.deepEqual(errors,[]);
  console.log("OK · out-of-order files, timeline scan, seek, retained events and threshold query");
} finally {
  await browser.close();
}
