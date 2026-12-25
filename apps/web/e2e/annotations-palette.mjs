/** B10 标注 + Ctrl+K 命令面板 e2e。 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1200);

// 1) Ctrl+K 打开命令面板并执行"打开视图：标注"
await page.keyboard.press("Control+k");
await page.waitForTimeout(300);
const paletteOpen = await page.evaluate(() => !!document.querySelector('input[placeholder*="搜索面板"]'));
await page.keyboard.type("标注");
await page.waitForTimeout(300);
await page.keyboard.press("Enter");
await page.waitForTimeout(600);
const annotWindow = await page.evaluate(() => Array.from(document.querySelectorAll(".mosaic-window-title")).some((t) => t.textContent === "标注"));

// 2) 打一个标注点
await page.evaluate(() => {
  const input = Array.from(document.querySelectorAll("input")).find((i) => i.placeholder?.includes("备注"));
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, "泊车完成点");
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
await page.evaluate(() => { Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "打点").click(); });
await page.waitForTimeout(400);
const stored = await page.evaluate(() => {
  const raw = localStorage.getItem("xv-annots:/samples/drive");
  const list = raw ? JSON.parse(raw) : [];
  return { count: list.length, note: list[0]?.note ?? null, hasTime: typeof list[0]?.timeNs === "number" };
});
console.log("命令面板:", paletteOpen, "标注窗:", annotWindow, "标注存储:", JSON.stringify(stored));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok = paletteOpen && annotWindow && stored.count === 1 && stored.note === "泊车完成点" && stored.hasTime && errors.length === 0;
console.log(ok ? "OK 标注 + 命令面板通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
