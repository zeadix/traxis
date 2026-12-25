/**
 * J2 视频导出 e2e：播放中启动画布录制（MediaRecorder）→ 停止 → 下载 WebM。
 * 断言：下载触发、EBML 魔数（1A 45 DF A3）、体积 > 2KB（有真实帧内容）。
 */
import { chromium } from "playwright";
import { waitForVideos } from "./lib/video.mjs";
import fs from "node:fs";

const browser = await chromium.launch();
const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1600, height: 950 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  const shown = await waitForVideos(page);
  check("相机面板出画面", shown, shown ? "" : "120 秒内没等到全部相机面板出画面");
  await page.waitForTimeout(1500);

  // 播放（录制需要新帧持续画出）
  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());

  // 启动录制
  await page.evaluate(() =>
    Array.from(document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "导出片段 WebM")?.click(),
  );
  await page.waitForTimeout(300);
  const recording = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll("button")).find((x) => x.getAttribute("aria-label") === "停止导出片段");
    return b?.getAttribute("aria-pressed") === "true" || b?.textContent?.includes("录制中");
  });
  check("录制中状态可见", recording);

  // 录 2.5 秒后停止 → 下载
  await page.waitForTimeout(2500);
  const dl = page.waitForEvent("download", { timeout: 30_000 });
  await page.evaluate(() =>
    Array.from(document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "停止导出片段")?.click(),
  );
  const download = await dl;
  const filePath = await download.path();
  const buf = fs.readFileSync(filePath);
  // EBML 魔数：WebM/Matroska 容器
  const magic = [buf[0], buf[1], buf[2], buf[3]];
  check("下载触发且为 WebM（EBML 魔数）", magic[0] === 0x1a && magic[1] === 0x45 && magic[2] === 0xdf && magic[3] === 0xa3, `magic=${magic.map((v) => v.toString(16)).join(" ")}`);
  check("体积 > 2KB（有真实帧内容）", buf.length > 2048, `${(buf.length / 1024).toFixed(1)}KB`);

  // 录制状态复位
  await page.waitForTimeout(500);
  const reset = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll("button")).find((x) => x.getAttribute("aria-label") === "导出片段 WebM");
    return !!b;
  });
  check("停止后恢复导出按钮", reset);

  console.log("页面错误:", errors.length ? errors.slice(0, 2) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await context.close();
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 视频导出：${failed} 项未通过` : `OK 视频导出全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
