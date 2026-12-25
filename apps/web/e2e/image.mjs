/** Image 面板 e2e：默认布局下自动绑定 image_color（ROS Image）→ 切到 CompressedImage（rear，png）→ 浏览器原生解码渲染。 */
import { waitForVideos } from "./lib/video.mjs";
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text();
  // 过滤 react-mosaic 库内部的 React 19 兼容警告，非应用错误
  if (t.includes("element.ref") || t.includes('unique "key" prop')) return;
  errors.push("C: " + t.slice(0, 150));
});
// 图像面板要露出来：随包布局把 image 面板收进标签组，这里强制默认规则布局
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark&layout=default", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
const shown = await waitForVideos(page);
await page.waitForTimeout(1500);

const state = await page.evaluate(async () => {
  // 只统计图像面板已绘制的帧，支持原生图片和 GPU 合成画布
  const img = document.querySelector('[data-panel-type="image"] [data-media-kind="image"][data-pts-us]');
  const auto = {
    found: !!img,
    loaded: img ? (img instanceof HTMLCanvasElement ? img.width > 0 : img.complete && img.naturalWidth > 0) : false,
    w: img?.naturalWidth ?? img?.width ?? 0,
    h: img?.naturalHeight ?? img?.height ?? 0,
  };
  // 切到 CompressedImage 通道（drive：/sensors/cameras/rear/image_color/compressed，png）
  const sel = document.querySelector("[data-image-channel]");
  if (!sel) return { auto, switched: false };
  const opt = Array.from(sel.querySelectorAll("option")).find((o) => o.textContent === "/sensors/cameras/rear/image_color/compressed");
  if (!opt) return { auto, switched: false };
  const value = opt.value;
  sel.value = value;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
  return { auto, switched: true };
});
// 等 png 帧解码出来
const compressed = await page.evaluate(async () => {
  for (let i = 0; i < 40; i++) {
    const img = document.querySelector('[data-panel-type="image"] [data-media-kind="image"][data-pts-us]');
    const label = Array.from(document.querySelectorAll("span"))
      .map((s) => s.textContent)
      .find((t) => t && / · png · /.test(t));
    if (img && (img instanceof HTMLCanvasElement ? img.width > 0 : img.complete && img.naturalWidth > 0) && label) {
      return { loaded: true, w: img.naturalWidth ?? img.width, h: img.naturalHeight ?? img.height, label };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return { loaded: false, w: 0, h: 0, label: null };
});
console.log("Image 状态:", JSON.stringify({ ...state, compressed }));
if (errors.length) console.log("页面错误:", errors.slice(0, 3));
const auto = state.auto ?? {};
const ok =
  shown &&
  auto.found &&
  auto.loaded &&
  state.switched &&
  compressed.loaded &&
  compressed.w >= 160 &&
  compressed.h >= 90 && // drive 的压缩图是 160×90 的 png
  compressed.label &&
  errors.length === 0;
console.log(ok ? "OK Image 面板端到端通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
