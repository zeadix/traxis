import assert from "node:assert/strict";
import {chromium} from "playwright";
const browser=await chromium.launch();
try {
  const page=await browser.newPage();
  page.setDefaultTimeout(10000);
  for (const lang of ["zh","en","de","fr","ja"]) {
    await page.goto(new URL("?lang="+lang,process.env.APP_URL??"http://localhost:5183").href);
    await page.locator("[data-gallery-mode=practice]").click();
    const choose=page.locator("[data-practice-id]");
    await choose.first().waitFor();
    assert.equal(await choose.count(),8);
    await page.locator("[data-practice-id=share]").click();
    await page.locator(".xv-practice-code").filter({hasText:/practice.py convert/}).waitFor();
    const check=page.locator("[data-practice] input");
    await check.check();
    await page.locator("[data-gallery-mode=projects]").click();
    await page.locator("[data-gallery-mode=practice]").click();
    await page.locator("[data-practice-id=share]").click();
    assert.equal(await check.isChecked(),true);
    await check.uncheck();
    await page.locator("[data-practice-id=live]").click();
    await page.locator("[data-practice-open]").click();
    await page.locator('input[value="ws://127.0.0.1:9099"]').first().waitFor();
  }
  console.log("OK all lab choices, local progress and simulator entry across five languages");
} finally {await browser.close();}
