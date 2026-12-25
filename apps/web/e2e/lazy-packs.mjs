/** C13 按需加载 e2e：只下载布局绑定面板所需轨道 pack（非全量）。 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
const fetched = [];
page.on("request", (r) => {
  const u = r.url();
  if (/tracks\/.*pack.*\.bin/.test(u)) fetched.push(u.split("/").pop());
});
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
// 预置一个"只开 Plot 面板"的布局，验证视频 pack 不被下载
await page.addInitScript(() => {
  const layout = {
    version: 2,
    outerWindows: { workspace: { id: "workspace", title: "工作区" } },
    outerTree: "workspace",
    inner: {
      version: 1,
      windows: { "plot-999": { id: "plot-999", type: "plot", bindId: null, title: "Plot" } },
      tree: "plot-999",
    },
  };
  localStorage.setItem("xv-layout:/samples/drive", JSON.stringify(layout));
});
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(3000);
const total = await page.evaluate(async () => {
  const { loadXvModule } = await import("/src/wasm.ts");
  const { openXvpDirPackage } = await import("/src/loader.ts");
  const g = await loadXvModule();
  const lp = await openXvpDirPackage("/samples/drive", g.XvpPackage);
  return lp.packPaths.length;
});
const unique = [...new Set(fetched)];
console.log(`总 pack 数: ${total}，实际下载: ${unique.length}`, JSON.stringify(unique.slice(0, 6)));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
// Plot 面板用不到视频轨 → 下载量应显著少于全量（Plot 自动播种首通道 ego_car，位于 state 轨）
const ok = unique.length > 0 && unique.length < total && errors.length === 0;
console.log(ok ? `OK 按需加载生效（${unique.length}/${total} pack）` : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
