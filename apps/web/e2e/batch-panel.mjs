/** C15 批量转换面板 e2e（Web 环境应显示桌面端提示 + 命令行等价）。 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1200);
await page.locator('[data-shell-menu="工具"]').click();
await page.waitForTimeout(200);
await page.evaluate(() => { Array.from(document.querySelectorAll(".xv-menu-item")).find((b) => b.textContent === "批量转换").click(); });
await page.waitForTimeout(600);
const r = await page.evaluate(() => {
  const tiles = Array.from(document.querySelectorAll(".mosaic-tile")).filter((t) =>
    t.querySelector(".mosaic-window-title")?.textContent === "批量转换",
  );
  const txt = tiles[0]?.textContent ?? "";
  return { found: tiles.length > 0, desktopHint: txt.includes("桌面端"), cliHint: txt.includes("convert-batch") };
});
console.log("批量转换窗:", JSON.stringify(r));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok = r.found && r.desktopHint && r.cliHint && errors.length === 0;
console.log(ok ? "OK 批量转换面板通过（Web 提示桌面端 + CLI 等价）" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
