// The synthetic quadruped provides a repeated array with stable limb IDs.
import {chromium} from "playwright";
import assert from "node:assert/strict";
const base=process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183";
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1460,height:920}});
  page.setDefaultTimeout(20000);
  const errors=[], workers=[];
  page.on("pageerror",error=>errors.push(error.message));
  page.on("worker",worker=>workers.push(worker.url()));
  await page.goto(new URL("?sample=quadruped&lang=en",base).href);
  const panel=page.locator("[data-pro-kind=R2]");
  await panel.locator('[data-leg=RR] [data-delay="80"]').waitFor();
  assert.ok(workers.some(url=>url.includes("history.worker")), "history worker started");
  await page.locator(".xv-panel-kind--proR2 .xv-panel-settings-btn").click();
  const form=page.locator("[data-member-fields]");
  await form.locator("..").locator("summary").click();
  await form.locator("[data-discover-members]").click();
  const select=form.locator("[data-member-choice]");
  await select.waitFor();
  const id=await select.locator("option").filter({hasText:"feet · id = RR"}).getAttribute("value");
  assert.ok(id);
  await select.selectOption(id);
  await panel.locator("footer span").first().getByText(/ · RR$/).waitFor();
  assert.equal(await form.locator('[name="arrayPath"]').inputValue(),"feet");
  assert.equal(await form.locator('[name="id"]').inputValue(),"RR");
  await page.keyboard.press("Control+z");
  await panel.locator('[data-leg=RR] [data-delay="80"]').waitFor();
  assert.deepEqual(errors,[]);
  console.log("PASS history worker, discover nested IDs, bind and undo");
} finally { await browser.close(); }
