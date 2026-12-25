// The viewer checks its own deployment. Native updater commands are covered by packaging/device.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const base = process.env.APP_URL || "http://localhost:5183";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: {width: 1440, height: 820} });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const button = page.locator(".xv-version-button");
  const dialog = page.getByRole("dialog", {name:"关于与更新"});
  const check = dialog.getByRole("button", {name:"检查更新"});
  const verifyPosition = async () => {
    const layout = await button.evaluate(el => {
      const bar = el.closest(".xv-header");
      const rect = el.getBoundingClientRect();
      return {width:rect.width, top:rect.top, margin:innerWidth-rect.right,
        overflow:bar.scrollWidth-bar.clientWidth, clipped:el.firstElementChild.scrollWidth>el.firstElementChild.clientWidth+1};
    });
    assert.ok(layout.margin >= 0 && layout.margin <= 16 && layout.top < 24 &&
      layout.overflow <= 1 && !layout.clipped, JSON.stringify(layout));
    return layout;
  };

  const info = page.waitForResponse(r => new URL(r.url()).pathname.endsWith("/version.json"));
  await page.goto(base+"/?lang=zh&pkg=/samples/drive");
  assert.equal((await (await info).json()).version, version);
  await page.locator(".xv-rail").waitFor();
  assert.equal(await button.innerText(), "v"+version);
  const initial = await verifyPosition();
  await button.focus();
  await page.keyboard.press("Enter");
  await dialog.getByText("已是最新版本").waitFor();
  assert.equal(await dialog.locator("select").count(), 0);
  let response = {};
  await page.route("**/version.json", r => r.fulfill({json:response}));
  await check.click();
  await dialog.getByText(/无法检查/).waitFor();
  response = {version:"0.0.0"};
  await check.click();
  await dialog.getByText("已是最新版本").waitFor();
  response = {version:"999.0.0"};
  await check.click();
  await dialog.getByText(/v999.0.0/).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  assert.equal(await button.innerText(), "版本更新");
  assert.ok(await button.evaluate(el => document.activeElement === el));
  assert.deepEqual(await verifyPosition(), initial);
  await button.click();
  await dialog.getByRole("button",{name:"刷新并更新"}).waitFor();
  await dialog.getByRole("button",{name:"稍后"}).click();
  for (const lang of ["zh", "en"]) {
    await page.goto(base+"/?lang="+lang+"&pkg=/samples/drive");
    await page.locator(".xv-rail").waitFor();
    await button.getByText(lang==="zh" ? "版本更新" : "Update", {exact:true}).waitFor();
    for (const width of [1920,1721,1600,1561,1440,1321,1241,1071,960,801,760,420,320]) {
      await page.setViewportSize({width, height:820});
      await verifyPosition();
    }
  }
  assert.deepEqual(errors, []);
  console.log("OK version, manual recheck, invalid metadata, newer viewer, focus and responsive header");
} finally {
  await browser.close();
}
