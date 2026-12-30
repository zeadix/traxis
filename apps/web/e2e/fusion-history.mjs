import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1500,height:950}});
  page.setDefaultTimeout(12000);
  await page.goto(new URL("?lang=en&sample=fusion&t=14",process.env.APP_URL??"http://localhost:5183").href);
  await page.locator('[data-camera] [data-entity=crosswalk]').first().press("Enter");
  await page.locator('[data-camera] [data-entity=crosswalk][aria-pressed=true]').first().waitFor();
  await page.getByRole("button",{name:"Selection details",exact:true}).click();
  await page.locator("[data-target-lifecycle]").click();
  const area=page.locator(".xv-target-life");
  assert.equal(await area.locator('select:has(option[value=snapshot])').inputValue(),"snapshot");
  for (const id of ["crosswalk","lead"]) {
    await area.getByLabel("Target business ID").fill(id);
    await area.getByRole("button",{name:"Scan entire recording"}).click();
    await area.getByRole("status").filter({hasText:/Recording scanned/}).waitFor();
    assert.equal(await area.locator("[data-target-run]").count(),1);
  }
  console.log("OK synthetic scene snapshots retain continuous target histories");
} finally { await browser.close(); }
