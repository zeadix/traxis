/** 启动自检：页面加载 + 面板 + 数据包 + 零错误。 */
import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--enable-unsafe-webgpu", "--use-angle=swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 150)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text();
  if (t.includes("element.ref") || t.includes('unique "key" prop') || t.includes("VideoFrame")) return;
  errors.push("C: " + t.slice(0, 140));
});
const t0 = Date.now();
await page.goto(process.env.APP_URL || "http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
const loadMs = Date.now() - t0;
await page.waitForTimeout(3000);
const st = await page.evaluate(() => {
  const text = document.body.innerText;
  return {
    header: (text.match(/轨道 \d+ · 通道 \d+ · 消息 [\d,]+/) || [null])[0],
    canvases: document.querySelectorAll("canvas").length,
    tiles: new Set(Array.from(document.querySelectorAll(".mosaic-window-title")).map((t) => t.textContent)).size,
    menubar: !!document.querySelector(".xv-menubar"),
    scene3d: document.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") || null,
    img: (() => { const i = document.querySelector('img[alt="CompressedImage"]'); return i ? `${i.naturalWidth}x${i.naturalHeight}` : null; })(),
  };
});
console.log(JSON.stringify({ loadMs, ...st }, null, 1));
console.log("JS 错误:", errors.length ? errors.slice(0, 3) : "无");
await browser.close();
process.exit(errors.length === 0 && st.canvases > 0 ? 0 : 1);
