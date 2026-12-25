/** Variables 面板 e2e：创建变量 → 存储 → 注入过滤表达式（xv-query 生效）。 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1200);

// 打开"变量"单例窗
await page.locator('[data-window-switch="panels"]').click();
await page.waitForTimeout(200);
await page.locator('[data-panel-tool="variables"]').click();
await page.waitForTimeout(600);
const hasVars = await page.evaluate(() => Array.from(document.querySelectorAll(".mosaic-window-title")).some((t) => t.textContent === "变量"));

// 创建变量
const filled = await page.evaluate(() => {
  const nameIn = Array.from(document.querySelectorAll("input")).find((i) => i.placeholder === "名称");
  const valIn = Array.from(document.querySelectorAll("input")).find((i) => i.placeholder === "值");
  if (!nameIn || !valIn) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(nameIn, "阈值"); nameIn.dispatchEvent(new Event("input", { bubbles: true }));
  setter.call(valIn, "489600"); valIn.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
});
await page.evaluate(() => { Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "添加").click(); });
await page.waitForTimeout(400);
const stored = await page.evaluate(() => (localStorage.getItem("xv-vars:/samples/drive") ?? "").includes("阈值"));

// 变量注入过滤表达式（同一代码路径：substituteVariables → numeric_series）
// 通道 12（/vehicle/state，20Hz→600 条，每条仅 152–233B）：阈值 489600 高于所有消息大小 → 过滤后应为 0
const injected = await page.evaluate(async () => {
  const { loadXvModule } = await import("/src/wasm.ts");
  const { openXvpDirPackage, ensurePack } = await import("/src/loader.ts");
  const { substituteVariables } = await import("/src/variables.ts");
  const g = await loadXvModule();
  const lp = await openXvpDirPackage("/samples/drive", g.XvpPackage);
  for (const p of lp.packPaths) { try { await ensurePack(lp, "/samples/drive", p); } catch {} }
  const expr = substituteVariables("size > $阈值", [{ name: "阈值", value: "489600", kind: "number" }]);
  const all = JSON.parse(lp.pkg.numeric_series(12, lp.info.startNs, lp.info.endNs, "__size", "")).count;
  const filtered = JSON.parse(lp.pkg.numeric_series(12, lp.info.startNs, lp.info.endNs, "__size", expr)).count;
  return { expr, all, filtered };
});

console.log("变量窗:", hasVars, "填入:", filled, "存储:", stored);
console.log("注入过滤:", JSON.stringify(injected));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok = hasVars && filled && stored && injected.expr === "size > 489600" && injected.all === 600 && injected.filtered === 0 && errors.length === 0;
console.log(ok ? "OK Variables + 过滤注入通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
