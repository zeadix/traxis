/** C14 多包对比 e2e：同包载入两次（A/B）→ 对比窗曲线叠加 + Δmean。 */
import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--enable-unsafe-webgpu"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text();
  if (t.includes("element.ref") || t.includes('unique "key" prop')) return;
  if (t.includes("VideoFrame was garbage collected")) return; // 视频解码 GC 噪音
  errors.push("C: " + t.slice(0, 140));
});
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(2000);

// 载入对比包（同 demo 包，验证链路）；顶栏对比输入默认折叠，先展开
await page.locator("#xv-open-menu").click();
await page.locator("[data-open-compare]").click();
await page.waitForTimeout(300);
await page.evaluate(() => {
  const input = Array.from(document.querySelectorAll("input")).find((i) => i.placeholder?.includes("对比包"));
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, "/samples/drive");
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
await page.waitForTimeout(300);
await page.evaluate(() => { Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("载入"))?.click(); });
await page.waitForTimeout(6000);
const loaded = await page.evaluate(() => {
  // 载入后按钮处于按下态（图标是对勾）；读状态而不是读文字，图标怎么画都不影响
  const btn = Array.from(document.querySelectorAll("button")).find((b) => b.title?.includes("对比包"));
  return btn?.getAttribute("aria-pressed") ?? null;
});
console.log("对比包载入:", JSON.stringify(loaded));

// 打开对比窗
await page.keyboard.press("Escape");
if (!await page.locator("[data-panel-dock]").isVisible()) await page.locator('[data-window-switch="panels"]').click();
await page.locator('[data-panel-tool="compare"]').click();
await page.waitForTimeout(800);

// 选通道 + 路径（公开样例：/vehicle/state 的车速曲线）
const picked = await page.evaluate(() => {
  const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
    t.querySelector(".mosaic-window-title")?.textContent === "多包对比",
  );
  if (!tile) return { found: false };
  const sels = tile.querySelectorAll("select");
  const chSel = sels[0];
  const opt = Array.from(chSel.options).find((o) => o.textContent === "state");
  if (!opt) return { found: true, noChannel: true };
  chSel.value = opt.value;
  chSel.dispatchEvent(new Event("change", { bubbles: true }));
  return { found: true, topic: opt.value };
});
await page.waitForTimeout(600);
const withPath = await page.evaluate(() => {
  const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
    t.querySelector(".mosaic-window-title")?.textContent === "多包对比",
  );
  const pathSel = tile.querySelectorAll("select")[1];
  const opt = Array.from(pathSel.options).filter((o) => o.value)[0];
  if (!opt) return { noPath: true };
  pathSel.value = opt.value;
  pathSel.dispatchEvent(new Event("change", { bubbles: true }));
  return { path: opt.value };
});
await page.waitForTimeout(1200);

// 断言：画布有两条曲线（A 蓝 + B 橙）+ Δmean 显示
const result = await page.evaluate(() => {
  const c = document.querySelector('canvas[data-compare="1"]');
  if (!c) return { noCanvas: true };
  const ctx = c.getContext("2d");
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  let blue = 0;
  let orange = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 2] > 180 && d[i] < 140) blue++;
    if (d[i] > 200 && d[i + 1] > 120 && d[i + 1] < 200 && d[i + 2] < 120) orange++;
  }
  const text = document.body.innerText;
  // 两包同源时曲线完全重合（B 覆盖 A）→ 至少一条可见 + 两侧计数均有值
  return {
    blue,
    orange,
    hasDelta: !!document.querySelector("[data-delta-mean]"),
    // B 标签为包名（对比包 URL 的最后一段 = drive），两包同源时两侧计数均有值
    bothCounts: /A: \d+ 点/.test(text) && /drive: \d+ 点/.test(text),
    deltaZero: /均值差 0\.0000/.test(text),
  };
});
const dbg = await page.evaluate(() => {
  const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
    t.querySelector(".mosaic-window-title")?.textContent === "多包对比",
  );
  return { footer: tile?.textContent?.slice(-80) ?? null };
});
console.log("对比结果:", JSON.stringify(result), "footer:", JSON.stringify(dbg), "选取:", JSON.stringify(picked), JSON.stringify(withPath));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok =
  loaded === "true" &&
  picked.found &&
  !picked.noChannel &&
  (result.blue > 0 || result.orange > 0) &&
  result.hasDelta &&
  result.bothCounts &&
  result.deltaZero &&
  errors.length === 0;
console.log(ok ? "OK 多包对比（双曲线叠加 + Δ统计）通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
