/**
 * E6 缓冲前沿可视化 e2e：稀疏模式播放后，时间轴轨道带里出现随播放增长的
 * 覆盖条（成功色半透明像素）。对照打开时（只有各轨开头几个 GOP）像素显著更多。
 * 样本 /samples/drive：看的是打开时覆盖最少的那条视频轨。
 */
import { chromium } from "playwright";
import { shownVideoCanvases, waitForVideos } from "./lib/video.mjs";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

/**
 * 时间轴轨道带里每条视频轨的覆盖条像素数（成功色半透明）。几何与 Timeline.tsx 画覆盖条的口径一致：
 * 标尺 14px 之下 3px 起，每轨一行 2px、行距 3px（RULER_H=14、TRACK_H=20）。返回 null = 页面上没有时间轴。
 */
const coverageRows = () =>
  page.evaluate(() => {
    const c = document.querySelector("canvas.xv-timeline");
    if (!c) return null;
    const ctx = c.getContext("2d");
    const dpr = c.width / c.clientWidth;
    const rows = [];
    const nVideo = JSON.parse(window.__xvPkg.tracks_json()).filter((t) => t.kind === "video" || t.kind === "image").length;
    for (let ti = 0; ti < nVideo; ti++) {
      const y = 17 + ti * 3;
      const d = ctx.getImageData(0, Math.floor(y * dpr), c.width, Math.max(1, Math.floor(2 * dpr))).data;
      let cnt = 0;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        // 成功色（深绿）半透明叠在底色上：绿色分量显著高于红/蓝
        if (g > r + 8 && g > b + 8 && g > 40) cnt++;
      }
      rows.push(cnt);
    }
    return rows;
  });

try {
  await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  const shown = await waitForVideos(page);
  await page.waitForTimeout(1800);
  const freshRows = (await coverageRows()) ?? [];
  check("视频出画面（稀疏模式，按 GOP 拉取）", shown && (await shownVideoCanvases(page)) >= 4, `${await shownVideoCanvases(page)} 块相机画布`);

  // 盯着打开时覆盖最少的那一轨看增长：小轨（合成画面压得极小）一两个页请求就整条装满，
  // 在它上面看不出「随播放增长」；最大的那轨才是按 GOP 一段一段往前铺的（覆盖条只按视频轨画，行数取自包的轨表）
  const watched = freshRows.reduce((best, n, i) => (n < freshRows[best] ? i : best), 0);
  const fresh = freshRows[watched] ?? -1;

  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
  // Measure six seconds of decoded playback, including on software renderers.
  await page.waitForFunction(() => {
    const frames = [...document.querySelectorAll("[data-xv-video] canvas[data-pts-us]")];
    return frames.length === 4 && frames.every(c => Number(c.dataset.ptsUs) >= 1700000006000000);
  }, null, {timeout: 30000});
  await page.evaluate(() => document.querySelector('button[aria-label="暂停"]')?.click());
  await page.waitForTimeout(1300); // 覆盖条 1Hz 采样
  const afterRows = (await coverageRows()) ?? [];
  const after = afterRows[watched] ?? -1;
  check("覆盖条随播放增长", fresh >= 0 && after > Math.max(20, fresh * 2), `第 ${watched + 1} 轨：打开 ${fresh}px → 播放 6s 后 ${after}px（各轨 ${freshRows.join("/")} → ${afterRows.join("/")}）`);

  console.log("页面错误:", errors.length ? errors.slice(0, 2) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 缓冲前沿可视化：${failed} 项未通过` : `OK 缓冲前沿可视化全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
