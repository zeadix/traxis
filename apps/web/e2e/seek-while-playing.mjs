/**
 * 播放中 seek 续播 e2e。
 *
 * 回归点：播放循环用闭包内的 cur 推进时间；用户点击时间轴 / Plot seek 时，
 * 若循环不消费 seek 信号，下一帧就会把游标拽回原位置（表现为"点了没反应"）。
 * 这里断言：seek 后立即跳到位，且 1.2s 后继续前进（而不是被拉回）。
 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1500);

const nowSec = () =>
  page.evaluate(() => parseFloat(document.querySelector(".xv-player__time")?.textContent ?? "0"));
const totalSec = () =>
  page.evaluate(() => parseFloat((document.querySelector(".xv-player__dur")?.textContent ?? "0").replace(/[^\d.]/g, "")));

const total = await totalSec();

// 播放
await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
await page.waitForTimeout(2500);
const before = await nowSec();

// 1) 播放中点时间轴 60%
await page.evaluate(() => {
  const c = document.querySelector('.xv-player')?.parentElement?.querySelector("canvas");
  const r = c.getBoundingClientRect();
  c.dispatchEvent(
    new PointerEvent("pointerdown", { clientX: r.left + r.width * 0.6, clientY: r.top + r.height / 2, bubbles: true }),
  );
});
await page.waitForTimeout(150);
const afterSeek = await nowSec();
await page.waitForTimeout(1200);
const afterPlay = await nowSec();
console.log(`时间轴: 播到 ${before.toFixed(2)}s → seek → ${afterSeek.toFixed(2)}s → 1.2s 后 ${afterPlay.toFixed(2)}s`);

// 2) 播放中点 Plot 30%
// Plot 面板把指针 x 换算成时间时扣掉了绘图边距（padL 48 / padR 12，见 PlotPanel timeAtPointer），
// 点 30% 的「时间位置」要按同一套边距反推像素 x，点出来才真是全长的 30%
await page.evaluate(() => {
  const PAD_L = 48, PAD_R = 12;
  const c = document.querySelector('canvas[data-plot="1"]');
  const r = c.getBoundingClientRect();
  const x = r.left + PAD_L + (r.width - PAD_L - PAD_R) * 0.3;
  c.dispatchEvent(new MouseEvent("click", { clientX: x, clientY: r.top + 10, bubbles: true }));
});
await page.waitForTimeout(150);
const plotSeek = await nowSec();
await page.waitForTimeout(1200);
const plotPlay = await nowSec();
console.log(`Plot: seek → ${plotSeek.toFixed(2)}s → 1.2s 后 ${plotPlay.toFixed(2)}s`);

// 3) 暂停后 seek 不回跳
await page.evaluate(() => document.querySelector('button[aria-label="暂停"]')?.click());
await page.waitForTimeout(300);
await page.evaluate(() => {
  const c = document.querySelector('.xv-player')?.parentElement?.querySelector("canvas");
  const r = c.getBoundingClientRect();
  c.dispatchEvent(
    new PointerEvent("pointerdown", { clientX: r.left + r.width * 0.2, clientY: r.top + r.height / 2, bubbles: true }),
  );
});
await page.waitForTimeout(600);
const pausedSeek = await nowSec();
console.log(`暂停态 seek → ${pausedSeek.toFixed(2)}s（期望 ≈ ${(total * 0.2).toFixed(2)}）`);

console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
const ok =
  Math.abs(afterSeek - total * 0.6) < 1.5 &&
  afterPlay > afterSeek + 0.8 && // 继续播放，没被拽回
  Math.abs(plotSeek - total * 0.3) < 1.5 &&
  plotPlay > plotSeek + 0.8 &&
  Math.abs(pausedSeek - total * 0.2) < 1.5 &&
  errors.length === 0;
console.log(ok ? "OK 播放中 seek 在新位置续播通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
