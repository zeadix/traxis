/**
 * H6 长稳测试：公开样例 /samples/drive 用随包布局（3D 绑 7 个通道 + 4 路视频 + Plot）循环回放 1 小时，采样 JS 堆与 worker 常驻。
 *
 * 验收（阶段二退出标准）：内存零增长、零卡顿。
 * 断言方式：把 1 小时切成 12 个 5 分钟窗口，线性回归斜率 < 阈值（趋势为零增长，
 * 允许首窗口的合理爬升——解码器/缓存的首次分配），窗口内 >150ms 长帧 = 0。
 * XV_STABILITY_MIN=1 时跑 1 小时；默认 5 分钟（CI/本地快速回归，验收以 1 小时档为准）。
 */
import { chromium } from "playwright";
import { angleRenderer, gpuLaunchOptions } from "./lib/native-gpu.mjs";
import { waitForVideos } from "./lib/video.mjs";

const REQUIRED = process.env.XV_STABILITY_MIN === "1";
/** 验收档 60 分钟（12 窗口）；快速档 5 分钟（1 窗口） */
const MINUTES = REQUIRED ? 60 : 5;
const URL = process.env.APP_URL || "http://localhost:5183/?pkg=/samples/drive&theme=dark";

const gpu = process.env.XV_NATIVE_GPU === "1" || process.argv.includes("--gpu");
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

console.log(`长稳测试：${MINUTES} 分钟（${REQUIRED ? "验收档" : "快速档，XV_STABILITY_MIN=1 跑验收档"}）`);
try {
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  check("视频出画面", await waitForVideos(page));
  await page.waitForTimeout(3000);
  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());

  longFrames = 0;
  await page.evaluate(() => {
    let last = performance.now();
    window.gaps = { count: 0, max: 0 };
    const tick = (now) => {
      const dt = now - last;
      if (dt > 150) window.gaps.count++;
      window.gaps.max = Math.max(window.gaps.max, dt);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const samples = [];
  const duration = await page.evaluate(() =>
    parseFloat(document.querySelector(".xv-player__dur")?.textContent?.replace("/", "").trim() ?? ""),
  );
  const windows = MINUTES / 5;
  for (let w = 0; w < windows; w++) {
    // 5 分钟窗口：每 10s 采一次
    const t0 = Date.now();
    const win = [];
    while (Date.now() - t0 < 5 * 60_000) {
      const s = await page.evaluate(async () => {
        const mem = performance.memory;
        const stats = window.__xvPackStats ? await window.__xvPackStats() : null;
        return {
          pts: [...document.querySelectorAll("[data-xv-video] canvas")].map((c) => Number(c.dataset.ptsUs)),
          gaps: window.gaps,
          heap: mem ? mem.usedJSHeapSize : 0,
          workerResident: stats ? stats.resident + stats.denseBytes : 0,
          head: parseFloat(document.querySelector(".xv-player__time")?.textContent ?? ""),
          t: Date.now(),
        };
      });
      const previous = win.at(-1) ?? samples.at(-1);
      if (previous && duration > 15) {
        if (s.pts.length !== 4 || s.pts.some((p, i) => !Number.isFinite(p) || p === previous.pts[i]))
          check("Camera progress", false, String(s.pts));
        const advance = (s.head - previous.head + duration) % duration;
        if (!(advance > (0.9 * (s.t - previous.t)) / 1000)) check("Playback progress", false, String(advance));
      }
      if (REQUIRED || process.env.XV_STABILITY_LOG==="1") console.log(JSON.stringify(s));
      win.push(s);
      await page.waitForTimeout(10_000);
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
    console.log(
      `窗口 ${w + 1}/${windows}: 堆 ${(my / 1e6).toFixed(1)}MB，斜率 ${(slope / 1e6).toFixed(3)}MB/min，worker 常驻 ${(win[win.length - 1].workerResident / 1e6).toFixed(1)}MB`,
    );
    if (w >= 1 && Math.abs(slope) > 2e6) {
      // 首窗口豁免；之后每分钟增长 > 2MB 判内存泄漏
      check(`窗口 ${w + 1} 无泄漏趋势`, false, `斜率 ${(slope / 1e6).toFixed(3)}MB/min`);
    }
  }

  if (REQUIRED) {
    const gaps = await page.evaluate(() => window.gaps);
    check("Long frames", gaps.count === 0 && longFrames === 0, JSON.stringify({ gaps, longFrames }));
    check("Samples", samples.length >= 350 && samples.every((s) => Number.isFinite(s.head) && s.heap > 0));
  }
  const playing = await page.evaluate(() => !!document.querySelector('button[aria-label="暂停"]'));
  check("回放全程保持播放", playing);
  check("零页面错误", errors.length === 0, errors.slice(0, 3).join(" | "));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 长稳测试：${failed} 项未通过` : `OK 长稳测试通过（${MINUTES} 分钟，${MINUTES / 5} 窗口）`);
process.exit(failed ? 1 : 0);
