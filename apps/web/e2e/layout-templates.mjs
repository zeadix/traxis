/** 布局模板 e2e：一键切换预设（感知调试/极简）→ 面板数量与类型变化。 */
import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
page.setDefaultTimeout(12000);
await page.goto(new URL("?pkg=/samples/drive&lang=zh&theme=dark",process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183").href);
await page.locator("[data-xv-workspace]").waitFor();
const choose = async id=>{
  await page.keyboard.press("Control+Shift+k");
  const dock=page.locator("[data-demo-dock]");
  await dock.locator('[data-demo-tab="0"]').click();
  await dock.locator('[data-demo-layout="'+id+'"]').click();
  await dock.locator('[data-demo-layout="'+id+'"][aria-pressed=true]').waitFor();
  assert.equal(await page.locator("[data-layout-library],[data-demo-more]").count(),0);
};
const countTiles = () => page.evaluate(() => {
  const titles = Array.from(document.querySelectorAll(".mosaic-window-title")).map((t) => t.textContent).filter(Boolean);
  return { count: new Set(titles).size, titles: [...new Set(titles)] };
});

const before = await countTiles();
await choose("template:minimal");
const minimal = await countTiles();
await choose("project:perception");
const perception = await countTiles();

console.log("切换前:", JSON.stringify(before));
console.log("极简:", JSON.stringify(minimal));
console.log("感知调试:", JSON.stringify(perception));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok =
  before.count >= 10 &&
  minimal.titles.some((t) => t?.includes("3D 场景")) &&
  minimal.titles.some((t) => t === "曲线图") &&
  !minimal.titles.some((t) => t?.includes("相机")) &&
  perception.titles.some((t) => t?.startsWith("诊断")) &&
  perception.titles.some((t) => t === "状态机 · state") &&
  errors.length === 0;
console.log(ok ? "OK 布局模板切换通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
