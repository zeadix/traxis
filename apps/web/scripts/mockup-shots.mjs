#!/usr/bin/env node
/**
 * 界面美化方案样张截图：打开 docs/design/mockups/*.html（明/暗各一张）+ 三方案对比图。
 *
 *   npm run shots:mockups      （在 apps/web 下；需要先 node docs/design/mockups/build.mjs）
 *
 * 样张生成器在仓库 docs/ 下，但 playwright 只装在 apps/web，所以截图脚本放这里。
 */
import { chromium } from "playwright";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const mockDir = resolve(import.meta.dirname, "../../../docs/design/mockups");
const shotsDir = resolve(mockDir, "shots");
mkdirSync(shotsDir, { recursive: true });
const ids = ["studio", "air", "cockpit"];
const browser = await chromium.launch();
const errors = [];
for (const id of ids) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  page.on("pageerror", (e) => errors.push(`${id}: ${String(e).slice(0, 160)}`));
  await page.goto(`file://${mockDir}/${id}.html`, { waitUntil: "load" });
  await page.waitForTimeout(600);
  for (const theme of ["dark", "light"]) {
    await page.evaluate((t) => { if (document.documentElement.dataset.theme !== t) document.getElementById("themeBtn").click(); }, theme);
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${shotsDir}/${id}-${theme}.jpg`, type: "jpeg", quality: 88 });
  }
  await page.close();
}
// 对比图：整屏纵向拼接 + 3D 面板并排（用浏览器自己拼图，不依赖图像库）
const sheet = async (name, body, width, height) => {
  const html = `<!doctype html><body style="margin:0;background:#262626">${body}</body>`;
  writeFileSync(`${shotsDir}/${name}.html`, html);
  const page = await browser.newPage({ viewport: { width, height } });
  await page.goto(`file://${shotsDir}/${name}.html`, { waitUntil: "load" });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${shotsDir}/${name}.jpg`, type: "jpeg", quality: 88 });
  await page.close();
  rmSync(`${shotsDir}/${name}.html`);
};
for (const theme of ["dark", "light"]) {
  await sheet(`compare-${theme}`, ids.map((id) => `<img src="file://${shotsDir}/${id}-${theme}.jpg" style="display:block;width:1200px;height:712px;margin-bottom:10px">`).join(""), 1200, 712 * 3 + 10);
  // 3D 面板：方案 B 的面板间距/标题栏更大，裁切起点不同
  await sheet(`compare-3d-${theme}`, `<div style="display:flex;gap:10px;padding:10px;width:2210px;box-sizing:border-box">${ids.map((id) => `<div style="width:730px;height:300px;overflow:hidden;position:relative;flex:none"><img src="file://${shotsDir}/${id}-${theme}.jpg" style="position:absolute;left:-60px;top:-${id === "air" ? 240 : 228}px"></div>`).join("")}</div>`, 2210, 320);
}
await browser.close();
console.log(errors.length ? `FAIL\n${errors.slice(0, 6).join("\n")}` : "OK 样张已更新：docs/design/mockups/shots/");
process.exit(errors.length ? 1 : 0);
