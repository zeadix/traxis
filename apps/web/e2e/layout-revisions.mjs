import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = new URL(process.env.APP_URL || "http://localhost:5183/");
base.searchParams.set("lang","en");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1440,height:960}});
  await page.goto(base.href);
  await page.locator("[data-launch-manual]").click();
  await page.locator("[data-dock-new]").click();
  const form = page.locator("[data-dock-form]");
  await form.locator("input").fill("Revision smoke test");
  await form.locator("button[type=submit]").click();
  await page.locator('[data-demo-layout="local:Revision smoke test"]').waitFor();

  const panels = page.locator('[data-window-switch="panels"]');
  if (!await page.locator('[data-rail-type="raw"]').isVisible()) await panels.click();
  await page.locator('[data-rail-type="raw"]').click();
  await page.locator('[data-panel-type="raw"]').waitFor();
  await page.locator("[data-demo-save]").click();
  const row = page.locator('.xv-layout-item').filter({has:page.locator('[data-demo-layout="local:Revision smoke test"]')});
  await row.locator('.xv-layout-options').click();
  await row.getByRole("button",{name:"Saved layout versions",exact:true}).click();
  assert.equal(await row.getByRole("listitem").count(),1);
  await row.getByRole("button",{name:/^Restore as a copy/}).click();
  const copy = page.locator('[data-demo-layout="local:Revision smoke test · Restored layout"]');
  await copy.waitFor();
  assert.equal(await copy.getAttribute("aria-pressed"),"true");
  await page.locator('[data-panel-type="raw"]').waitFor({state:"detached"});
  await page.locator('[data-demo-layout="local:Revision smoke test"]').click();
  await page.locator('[data-panel-type="raw"]').waitFor();
  console.log("PASS saving a named layout records its prior version and restoring that version preserves the current named layout");
} finally {
  await browser.close();
}
