/** C12 预计算数值摘要 e2e：manifest summaries → wasm 透出 → Plot 图例即时预览。 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1500);

// wasm 链路：channels_json 含 summaries（预计算数据可直接用）
const viaWasm = await page.evaluate(async () => {
  const { loadXvModule } = await import("/src/wasm.ts");
  const { openXvpDirPackage } = await import("/src/loader.ts");
  const g = await loadXvModule();
  const lp = await openXvpDirPackage("/samples/drive", g.XvpPackage);
  const ch = JSON.parse(lp.pkg.channels_json());
  const withSum = ch.filter((c) => Array.isArray(c.summaries) && c.summaries.length > 0);
  const sample = withSum[0]?.summaries?.[0] ?? null;
  return { count: withSum.length, sample };
});
console.log("wasm summaries:", JSON.stringify(viaWasm));

// UI 链路：Plot 图例出现"预计算 min/max"
const inUi = await page.evaluate(() => document.body.innerText.includes("预计算"));
console.log("UI 预计算文案:", inUi);
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok = viaWasm.count > 0 && viaWasm.sample && typeof viaWasm.sample.min === "number" && typeof viaWasm.sample.max === "number" && errors.length === 0;
console.log(ok ? "OK 预计算数值摘要链路通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
