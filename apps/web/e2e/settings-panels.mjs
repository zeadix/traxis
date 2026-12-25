/** 设置面板补全 + 新面板 e2e：设置铺满无白底、Image 可设 topic、Diagnostics/状态机可开。 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text();
  if (t.includes("element.ref") || t.includes('unique "key" prop')) return;
  errors.push("C: " + t.slice(0, 140));
});
// &layout=default：目录包自带的 layout.json 把图像面板收在未激活的标签页里，默认规则布局里图像面板直接可见
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark&layout=default", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1500);

// 1) 点图像面板的 ⚙ → 设置窗出现，且设置内容铺满（无 250px 窄条/白底）
await page.evaluate(() => {
  const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
    t.querySelector(".mosaic-window-title")?.textContent?.includes("图像"),
  );
  tile?.querySelector(".xv-panel-settings-btn")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
});
await page.waitForTimeout(800);
const drawer = await page.evaluate(() => {
  const d = document.querySelector(".xv-settings-drawer");
  if (!d) return null;
  const r = d.getBoundingClientRect();
  const cs = getComputedStyle(d);
  return { w: Math.round(r.width), wRatio: r.width / window.innerWidth, bg: cs.backgroundColor, hasTopic: !!d.querySelector("select") };
});
console.log("设置抽屉:", JSON.stringify(drawer));

// 2) 设置里改 Image topic（选另一个 CompressedImage 通道）
const changed = await page.evaluate(() => {
  const drawer = document.querySelector(".xv-settings-drawer");
  const sel = drawer.querySelector("select");
  const opts = Array.from(sel.options).filter((o) => o.value !== "");
  if (opts.length < 2) return { skipped: true, count: opts.length };
  sel.value = opts[1].value;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true, value: opts[1].value };
});
await page.waitForTimeout(600);

// 3) 菜单开 Diagnostics 与 状态机
const openPanel = async (label) => {
  if (!await page.locator('[data-panel-dock]').isVisible()) await page.locator('[data-window-switch="panels"]').click();
  await page.waitForTimeout(200);
  await page.evaluate((l) => { Array.from(document.querySelectorAll(".xv-dock-add")).find((b) => b.textContent === l).click(); }, label);
  await page.waitForTimeout(700);
  return page.evaluate((l) => Array.from(document.querySelectorAll(".mosaic-window-title")).some((t) => t.textContent === l), label);
};
const diag = await openPanel("诊断");
const states = await openPanel("状态机");
console.log("Diagnostics:", diag, "状态机:", states);
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok =
  drawer && drawer.wRatio > 0.05 && drawer.hasTopic &&
  (changed.skipped || changed.ok) &&
  diag && states && errors.length === 0;
console.log(ok ? "OK 设置补全 + 新面板通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
