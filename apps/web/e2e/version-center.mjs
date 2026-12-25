// The viewer checks its own deployment. Native updater commands are covered by packaging/device.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { skinIds } from "./lib/skins.mjs";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const license = readFileSync(new URL("../../../LICENSE", import.meta.url), "utf8").trim();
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
  await dialog.getByText("Kunpeng Wang", {exact:true}).waitFor();
  for (const [key,url] of Object.entries({
    email:"mailto:msr.rsm@qq.com", website:"https://traxis.zeadix.com/",
    source:"https://github.com/zeadix/traxis", issues:"https://github.com/zeadix/traxis/issues",
  })) {
    const link = dialog.locator(`[data-about-link="${key}"]`);
    assert.equal(await link.getAttribute("href"),url);
    if (key!=="email") assert.equal(await link.getAttribute("target"),"_blank");
  }
  const copy = dialog.getByRole("button",{name:"复制邮箱地址"});
  await page.evaluate(() => Object.defineProperty(navigator,"clipboard",{
    configurable:true, value:{writeText:async value=>{window.emailCopy=value;}}
  }));
  await copy.click();
  await dialog.getByText("已复制邮箱地址").waitFor();
  assert.equal(await page.evaluate(()=>window.emailCopy),"msr.rsm@qq.com");
  await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{value:undefined}));
  await copy.click();
  await dialog.getByText(/请手动复制邮箱地址/).waitFor();
  await dialog.locator("summary").click();
  assert.equal(await dialog.locator("details[open] pre").textContent(),license);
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
  assert.equal(await dialog.locator("details[open]").count(),0);
  assert.equal(await dialog.locator(".xv-about-notice").innerText(),"");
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
  await page.unroute("**/version.json");
  const languages = {zh:"关于与更新",en:"About & updates",de:"Über traxis und Updates",
    fr:"À propos et mises à jour",ja:"概要とアップデート"};
  let i = 0;
  for(const skin of skinIds) for(const theme of ["light","dark"]){
    const lang = Object.keys(languages)[i++%5];
    await page.setViewportSize({width:320,height:560});
    await page.goto(base+"/?lang="+lang+"&skin="+skin+"&theme="+theme);
    const launch=page.locator("[data-launch-about]");
    await launch.focus();
    await page.keyboard.press("Enter");
    const about=page.getByRole("dialog",{name:languages[lang]});
    await about.getByText("Kunpeng Wang").waitFor();
    assert.equal(await about.locator(".xv-version-brand img:visible").getAttribute("class"),"xv-brand-"+theme);
    await about.locator("summary").click();
    assert.ok(await about.locator("details pre").isVisible());
    assert.ok(await about.evaluate(el=>el.scrollWidth<=el.clientWidth+1),skin+" "+theme+" "+lang);
    await page.keyboard.press("Escape");
    await about.waitFor({state:"hidden"});
    assert.equal(await page.locator("dialog[data-launch][open]").count(),1);
    assert.ok(await launch.evaluate(el=>el===document.activeElement));
  }
  assert.deepEqual(errors, []);
  console.log("OK About, contact, offline license, update checks, five languages, focus and responsive layout");
} finally {
  await browser.close();
}
