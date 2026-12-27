/**
 * 默认四路 /samples/drive，--cameras=9 使用 XV_NINE 指定的九路原画与 3D 混合场景。
 * --smoke 只检查采集链路，不可作为一小时档的验收证据。
 *
 * 验收（阶段二退出标准）：内存零增长、零卡顿。
 * 断言方式：把 1 小时切成 12 个 5 分钟窗口，线性回归斜率 < 阈值（趋势为零增长，
 * 允许首窗口的合理爬升——解码器/缓存的首次分配），窗口内 >150ms 长帧 = 0。
 * XV_STABILITY_MIN=1 时跑 1 小时；默认 5 分钟（CI/本地快速回归，验收以 1 小时档为准）。
 */
import { observeMedia, observeProgress, sampleProgress, stabilityTarget } from "./lib/stability.mjs";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { angleRenderer, gpuLaunchOptions } from "./lib/native-gpu.mjs";
import { waitForVideos } from "./lib/video.mjs";

const REQUIRED = process.env.XV_STABILITY_MIN === "1";
/** 验收档 60 分钟（12 窗口）；快速档 5 分钟（1 窗口） */
const MINUTES = REQUIRED ? 60 : 5;
const { values } = parseArgs({options: {
  cameras:{ type:"string", default:"4" }, smoke:{ type:"boolean" }, gpu:{ type:"boolean" },
}});
if (values.smoke && REQUIRED) throw Error("--smoke cannot be combined with XV_STABILITY_MIN=1");
const cameras = Number(values.cameras);
const target = stabilityTarget(process.env.APP_URL || "http://localhost:5183", cameras, process.env.XV_NINE);
const interval = values.smoke ? 2000 : 10000;
const windowMs = values.smoke ? 12000 : 300000;

const gpu = process.env.XV_NATIVE_GPU === "1" || values.gpu === true;
const browser = await chromium.launch(gpuLaunchOptions(["--enable-precise-memory-info"], gpu));
if (gpu) console.log(browser.version(),await angleRenderer(browser));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
let longFrames = 0;
page.on("console", (m) => {
  const t = m.text();
  if (t.includes("长帧")) longFrames += 1;
});

console.log(`Stability cameras=${cameras} browser=${browser.version()} gpuBytes=unavailable`);
console.log(values.smoke ? "Stability smoke (12 s)" : `长稳测试：${MINUTES} 分钟（${REQUIRED ? "验收档" : "快速档，XV_STABILITY_MIN=1 跑验收档"}）`);
try {
  await page.addInitScript(observeMedia);
  await page.goto(target, { waitUntil: "domcontentloaded" });
  const ready = cameras === 4 ? await waitForVideos(page) : await page.waitForFunction(() => {
    const tiles = Array.from(document.querySelectorAll("[data-camera] canvas[data-pts-us]"));
    return tiles.length === 9 && tiles.every(c => c.width === 1920 && c.height === 1080) &&
      Number(document.querySelector("[data-scene-points]")?.dataset.scenePoints) > 0 &&
      document.querySelector("[data-plot]") && document.querySelector("[data-panel-type=image] img")?.naturalWidth > 0 &&
      document.querySelector("[data-panel-type=raw]")?.innerText.includes("speed_kph");
  }, null, { timeout: values.smoke ? 20000 : 120000 }).then(() => true, () => false);
  check("视频出画面", ready);
  if (!ready) throw Error("Expected camera layout is not ready");
  await page.waitForTimeout(3000);
  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
  longFrames = 0;
  const samples = [];
  const duration = await page.evaluate(() =>
    parseFloat(document.querySelector(".xv-player__dur")?.textContent?.replace("/", "").trim() ?? ""),
  );
  if (!(duration > 0)) throw Error("Missing recording duration");
  await page.evaluate(observeProgress, duration);
  // Switching from the still frame to playback clears data-pts-us until
  // the first decoded frame. Keep the long-frame observer active throughout.
  await page.waitForFunction(count => document.querySelectorAll("[data-xv-video] canvas[data-pts-us]").length === count,
    cameras, {timeout:10000});
  const windows = MINUTES / 5;
  for (let w = 0; w < windows; w++) {
    // 5 分钟窗口：每 10s 采一次
    const t0 = Date.now();
    const win = [];
    while (Date.now() - t0 < windowMs) {
      const s = await page.evaluate(async () => {
        const mem = performance.memory;
        const stats = window.__xvPackStats ? await window.__xvPackStats() : null;
        const views = [...document.querySelectorAll("[data-xv-video] canvas")];
        return {
          pts: views.map(c => Number(c.dataset.ptsUs)),
          ids: views.map(c => c.closest("[data-xv-video]").dataset.xvVideo),
          sizes: views.map(c => [c.width,c.height]),
          updates: window.updates, laps: window.laps,
          ...window.mediaStats, gpuBytes: null,
          gaps: window.gaps,
          heap: mem ? mem.usedJSHeapSize : 0,
          workerResident: stats?.main ? stats.resident + stats.denseBytes : null,
          head: parseFloat(document.querySelector(".xv-player__time")?.textContent ?? ""),
          t: Date.now(),
        };
      });
      const previous = win.at(-1) ?? samples.at(-1);
      const progress = sampleProgress(s, previous, cameras, duration);
      if (!progress.cameras || (cameras === 9 && s.sizes.some(([w,h]) => w !== 1920 || h !== 1080)))
        check("Camera progress", false, String(s.pts));
      if (!progress.playback) check("Playback progress", false, String(s.head));
      if (REQUIRED || values.smoke || process.env.XV_STABILITY_LOG==="1") console.log(JSON.stringify(s));
      win.push(s);
      await page.waitForTimeout(interval);
    }
    samples.push(...win);
    // 窗口内线性斜率（字节/分钟）
    const n = win.length;
    const xs = win.map((s) => s.t / 60_000);
    const ys = win.map((s) => s.heap);
    const mx = xs.reduce((a, b) => a + b) / n;
    const my = ys.reduce((a, b) => a + b) / n;
    const slope =
      xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / (xs.reduce((a, x) => a + (x - mx) ** 2, 0) || 1);
    const worker = win.at(-1).workerResident;
    console.log(
      `窗口 ${w + 1}/${windows}: 堆 ${(my / 1e6).toFixed(1)}MB，斜率 ${(slope / 1e6).toFixed(3)}MB/min，worker 常驻 ${worker == null ? "unavailable" : (worker / 1e6).toFixed(1) + "MB"}`,
    );
    if (w >= 1 && Math.abs(slope) > 2e6) {
      // 首窗口豁免；之后每分钟增长 > 2MB 判内存泄漏
      check(`窗口 ${w + 1} 无泄漏趋势`, false, `斜率 ${(slope / 1e6).toFixed(3)}MB/min`);
    }
  }

  if (REQUIRED || values.smoke) {
    const gaps = await page.evaluate(() => window.gaps);
    check("Long frames", gaps.count === 0 && longFrames === 0, JSON.stringify({ gaps, longFrames }));
  }
  if (REQUIRED) {
    check("Samples", samples.length >= 350 && samples.every((s) => Number.isFinite(s.head) && s.heap > 0));
  }
  const playing = await page.evaluate(() => !!document.querySelector('button[aria-label="暂停"]'));
  check("回放全程保持播放", playing);
  check("零页面错误", errors.length === 0, errors.slice(0, 3).join(" | "));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(values.smoke ? (failed ? "FAIL stability smoke" : "OK stability smoke") : failed ? `FAIL 长稳测试：${failed} 项未通过` : `OK 长稳测试通过（${MINUTES} 分钟，${MINUTES / 5} 窗口）`);
process.exit(failed ? 1 : 0);
