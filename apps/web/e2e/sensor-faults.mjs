import {chromium} from "playwright";
import assert from "node:assert/strict";
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1500,height:940}});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(new URL("?lang=en&sample=faults",process.env.APP_URL??"http://localhost:5183").href);
  const health=page.locator("[data-panel-type=health]");
  const filter=health.locator("input[type=search]");
  await filter.fill("/lidar/points");
  await health.locator("select").first().selectOption("log");
  await health.locator(".xv-btn--primary").click();
  const result=health.locator("[data-health-results] tbody tr").first();
  await result.waitFor();
  const summary=await result.innerText();
  assert.ok(summary.includes("271"),summary);
  assert.equal(await page.locator("[data-moment]").count(),6);
  await page.locator('[data-moment="4"]').click();
  await page.locator('[data-panel-type="log"]').getByText(/CAN_OUT_OF_RANGE/).first().waitFor();
  assert.deepEqual(errors,[]);
  console.log("OK sensor dropout, timeline landmarks, CAN log",summary);
} finally {await browser.close();}
