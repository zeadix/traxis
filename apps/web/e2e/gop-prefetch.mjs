/**
 * E3 / N4 按轨预取 e2e：稀疏模式下连续播放，当前 GOP 之后的页在播放头到达前就已装载
 * （missing 为空 = 零等待）。对照：刚打开未播放时，未来 GOP 是缺失的。
 * 窗口按媒体时间算：1× 是 4 秒、4× 是 16 秒。
 * drive 样例：轨 0 = camera 0（front），640×360 @15fps，GOP 2 秒。
 */
import { waitForVideos } from "./lib/video.mjs";
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));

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
  await page.waitForTimeout(1000);

  /** 未来时刻（相对当前播放头 +offsetSec 秒）对应的视频帧所属 GOP 是否已装载 */
  const futureResident = (offsetSec) =>
    page.evaluate(async (off) => {
      const pkg = window.__xvPkg;
      if (!pkg) return null;
      // 播放头：读高频时间源不可得，用第一条视频轨当前已解码帧近似 —— 从 canvas 数量推不出现帧号，
      // 改用 DOM：视频面板的 frameIndex 不在 DOM 上。退而求其次：扫帧表找「播放头 + off」的帧。
      // 播放头从 .xv-player__time 读（相对秒）。
      const tText = document.querySelector(".xv-player__time")?.textContent ?? "0s";
      const headRel = parseFloat(tText) * 1e9;
      const track = { first: pkg.frame_first(0), n: pkg.frame_count(0) }; // 轨 0 = camera 0（front）
      // D2：帧 pts / GOP 区间 / 缺页在 worker 侧（经 __xvWorkerRpc）
      const wcall = (op, payload) => window.__xvWorkerRpc(op, payload);
      const t0 = await wcall("frame_pts", { frameIndex: track.first });
      let hit = -1;
      for (let i = track.first; i < track.first + track.n; i++) {
        if ((await wcall("frame_pts", { frameIndex: i })) >= t0 + headRel + off * 1e9) {
          hit = i;
          break;
        }
      }
      if (hit < 0) return null;
      const loc = JSON.parse(await wcall("gop_range_for_frame", { frameIndex: hit }));
      if (!loc.path) return null;
      const missing = JSON.parse(await wcall("missing_pages", { path: loc.path, offset: loc.offset, len: loc.length }));
      return { hit, missing: missing.length, path: loc.path };
    }, offsetSec);

  // 刚打开（播放头 0）：播放头之后 ~8s 的 GOP 应该还是缺的（预取只看 2 个 GOP）
  const farBefore = await futureResident(8);
  check("打开后远端 GOP 尚未装载（预取窗口有限）", farBefore === null || farBefore.missing > 0, JSON.stringify(farBefore));

  // 播放 6 秒：预取应让「播放头 +2s」的 GOP 已装载
  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
  await page.waitForTimeout(6000);
  await page.evaluate(() => document.querySelector('button[aria-label="暂停"]')?.click());
  await page.waitForTimeout(400);
  const nearAfter = await futureResident(0.5);
  const midAfter = await futureResident(2);
  check("播放后当前 GOP 已装载", nearAfter !== null && nearAfter.missing === 0, JSON.stringify(nearAfter));
  check("播放头 +2s 的 GOP 已被预取装载", midAfter !== null && midAfter.missing === 0, JSON.stringify(midAfter));

  // N4：窗口按媒体时间算——4 秒 × 倍速，夹在 4–20 秒。1× 时窗口 4 秒，播放头 +8s 的 GOP 不在预取范围内；
  // 4× 时窗口 16 秒，+8s 的 GOP 在范围内（开发服在本机，链路不是瓶颈）
  const far1x = await futureResident(8);
  check("1× 的预取窗口是 4 秒：播放头 +8s 的 GOP 没有预取", far1x === null || far1x.missing > 0, JSON.stringify(far1x));
  await page.locator(".xv-seg [role=radio]", { hasText: "4×" }).click();
  await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
  await page.waitForTimeout(1500);
  await page.evaluate(() => document.querySelector('button[aria-label="暂停"]')?.click());
  await page.waitForTimeout(700); // 窗口每 500ms 核对一次
  const far4x = await futureResident(8);
  check("4× 的预取窗口是 16 秒：播放头 +8s 的 GOP 已被预取装载", far4x !== null && far4x.missing === 0, JSON.stringify(far4x));

  console.log("页面错误:", errors.length ? errors.slice(0, 2) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL GOP 预取：${failed} 项未通过` : `OK GOP 预取全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
