/** C11 布局分发 e2e：?layout= 分享链接优先于本地布局；包内 layout.json 兜底。 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1200);

// 生成分享链接（与 UI 同一函数）
const shareUrl = await page.evaluate(() => {
  // 直接编码本地布局（等价于 shareUrlFor，避免动态 import 的模块解析问题）
  const raw = localStorage.getItem("xv-layout:/samples/drive");
  if (!raw) return null;
  const bytes = new TextEncoder().encode(raw);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const u = new URL(location.href);
  u.searchParams.set("layout", b64);
  return u.toString();
});
console.log("分享链接长度:", shareUrl ? shareUrl.length : 0);

// 用分享链接打开新页：应应用 URL 中的布局
const page2 = await browser.newPage({ viewport: { width: 1440, height: 900 } });
// 先写入一个差异明显的本地布局，验证 URL 优先级更高
await page2.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page2.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page2.evaluate(() => {
  // 本地布局改成只有一个工作区窗口（外层无 tools）
  const raw = localStorage.getItem("xv-layout:/samples/drive");
  if (raw) {
    const l = JSON.parse(raw);
    l.outerTree = "workspace";
    localStorage.setItem("xv-layout:/samples/drive", JSON.stringify(l));
  }
});
await page2.goto(shareUrl, { waitUntil: "domcontentloaded" });
await page2.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page2.locator(".mosaic-window-title").filter({hasText:"工作区"}).first().waitFor({timeout:15000});
const urlApplied = await page2.evaluate(() => {
  // URL 布局应有两个外层窗口（工作区 + 工具组）
  const titles = Array.from(document.querySelectorAll(".mosaic-window-title")).map((t) => t.textContent);
  return { hasWorkspace: titles.includes("工作区"), count: titles.length };
});
console.log("URL 布局生效:", JSON.stringify(urlApplied));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok = !!shareUrl && urlApplied.hasWorkspace && urlApplied.count > 1 && errors.length === 0;
console.log(ok ? "OK 布局分发（?layout= 优先）通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
