/**
 * 3D 面板播放帧率对照：Canvas2D 回退路径 vs WebGPU 主路径。
 *
 * 目标包用真实数据 /samples/drive（含点云/图像/多条曲线），只保留 3D + 时间轴
 * 以外的面板不做裁剪（保持默认布局，贴近用户实际使用）。
 * 输出两边的浮层 FPS 读数和长帧告警数量。
 */
import { chromium } from "playwright";

const BASE = process.env.XV_BASE ?? "http://localhost:5183";
const PKG = "/samples/drive";
const probe = await fetch(`${BASE}${PKG}/manifest.json`).catch(() => null);
if (!probe || !probe.ok) {
  console.log(`SKIP 性能对照：${PKG} 不可访问`);
  process.exit(0);
}

const webgpuArgs = [
  "--enable-unsafe-webgpu",
  "--no-sandbox",
  "--use-angle=vulkan",
  "--use-vulkan=swiftshader",
  "--enable-features=Vulkan",
];

async function measure(name, args, query = "") {
  const browser = await chromium.launch({ args, headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  const longFrames = [];
  page.on("console", (m) => {
    const t = m.text();
    if (t.includes("长帧")) longFrames.push(t.slice(0, 120));
  });
  await page.addInitScript(() => {
    try { localStorage.setItem("xv-render-info", "1"); } catch {}
  });
  await page.goto(`${BASE}/?pkg=${PKG}&theme=dark${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-scene-backend]", { timeout: 30000 });
  await page.waitForFunction(() => document.querySelectorAll("[data-xv-video] canvas[data-pts-us]").length === 4);
  await page.waitForTimeout(1500);

  const backend = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
    );
    return tile?.querySelector("[data-scene-backend]")?.getAttribute("data-scene-backend") ?? null;
  });

  await page.waitForTimeout(800);

  // 播放 6 秒，期间多次采样 FPS 读数
  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
  const samples = [];
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(1000);
    const txt = await page.evaluate(() => {
      const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
        t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
      );
      return tile?.querySelector("pre.xv-3d-info")?.textContent ?? null;
    });
    const n = txt ? Number((txt.match(/FPS\s+(\d+)/) ?? [])[1]) : NaN;
    if (!Number.isNaN(n)) samples.push(n);
  }
  await page.evaluate(() => document.querySelector('button[aria-label="暂停"]')?.click());
  const avg = samples.length ? Math.round(samples.reduce((a, b) => a + b, 0) / samples.length) : NaN;
  const min = samples.length ? Math.min(...samples) : NaN;
  console.log(`${name}: backend=${backend} FPS 采样=${JSON.stringify(samples)} 平均=${avg} 最低=${min} 长帧告警=${longFrames.length}`);
  if (longFrames.length) console.log("  " + longFrames.slice(0, 3).join("\n  "));
  await browser.close();
  return { backend, samples, avg, min, longFrames: longFrames.length };
}

const a = await measure("Canvas2D", ["--disable-gpu"], "&renderer=2d");
const b = await measure("WebGPU", webgpuArgs);
console.log("Observed backends", JSON.stringify([a,b]));
if (a.backend !== "2d" || b.backend !== "webgpu") {
  console.log("Requested backend unavailable. Results describe the observed paths only.");
}
