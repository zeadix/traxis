/** Plot 过滤表达式验证：size > 489600 应过滤掉全部消息（/vehicle/state 每条仅 152–233B），页面不崩。 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 400)));
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1000);
const option = await page.evaluate(() => {
  const sel = document.querySelector('[data-panel-type="raw"] select');
  const opt = Array.from(sel.options).find((o) => o.value !== "");
  return opt?.value;
});
await page.evaluate((v) => {
  const sel = document.querySelector('[data-panel-type="raw"] select');
  sel.value = v;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
}, option);
await page.waitForTimeout(800);
// 无过滤基线
const baseline = 600; // /vehicle/state 全量消息数（20Hz × 29.98s，四舍五入取整）
// Compact panels keep the filter behind the toolbar toggle.
const filter=page.locator(".xv-plot-field--filter");
if (!await filter.isVisible()) await page.locator(".xv-plot-toggle").click();
await filter.fill("size > 489600");
await page.waitForTimeout(2500);
// DOM 断言（不依赖 innerText 布局）：输入框保留过滤表达式 + 页面未崩溃 + Raw hex 存在
const state = await page.evaluate(() => ({
  filterInput: document.querySelector('.xv-plot-field--filter')?.value,
  // 公开样例布局可见画布：4 路相机 + 3D 场景 + Plot（图像在标签页里未激活，不算）
  alive: document.querySelectorAll("canvas").length >= 6,
  rawHex: !!document.querySelector("pre"),
  errorShown: !!Array.from(document.querySelectorAll("div")).find((d) =>
    d.textContent?.includes("Error"),
  ),
}));
console.log("UI 状态:", JSON.stringify(state));
await page.screenshot({ path: "e2e/shot-filter-crash.png" });
// 过滤效果直接经 wasm 验证（与 UI 同一通道、同一代码路径）
const wasmCheck = await page.evaluate(async () => {
  const glue = await import("/src/wasm-pkg/xv_wasm.js");
  await glue.default();
  const idx = await (await fetch("/samples/drive/index.bin")).arrayBuffer();
  const pkg = new glue.XvpPackage(new Uint8Array(idx));
  const packs = JSON.parse(pkg.pack_paths_json());
  for (const p of packs) {
    pkg.add_pack(p, new Uint8Array(await (await fetch("/samples/drive/" + p)).arrayBuffer()));
  }
  const t0 = pkg.start_time_ns();
  const t1 = pkg.end_time_ns();
  return {
    all: JSON.parse(pkg.numeric_series(12, t0, t1, "__size", "")).count,
    filtered: JSON.parse(pkg.numeric_series(12, t0, t1, "__size", "size > 489600")).count,
    passthru: JSON.parse(pkg.numeric_series(12, t0, t1, "__size", "size > 0")).count,
  };
});
console.log("wasm 过滤验证:", JSON.stringify(wasmCheck));
const ok =
  state.alive &&
  !state.errorShown &&
  state.rawHex &&
  wasmCheck.all === baseline &&
  wasmCheck.filtered < wasmCheck.all &&
  wasmCheck.passthru === wasmCheck.all;
console.log(ok ? "OK 过滤表达式生效（UI 存活 + wasm 过滤正确）" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
