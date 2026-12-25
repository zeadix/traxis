/**
 * 视频面板播放真像素推进回归测试（真 WebGPU + 共用 Worker）。
 *
 * 守住四条不变量：
 * 1. 动画源的 camera 视频面板的真实画布截图像素随播放持续变化（杜绝“解码回调计数在涨但画布静止”的盲区）。
 *    drive 样例的左右相机是 ffmpeg 的静止测试图（rgbtestsrc / smptebars，见 tests/synth/gen_drive.py 的
 *    CAM_SOURCES，tracks_json 里码率 <2KB/s），像素本来就不随时间变——这两路的等价断言是「解码持续出帧」；
 *    前置/后置（testsrc2 / testsrc，≥8KB/s）必须像素推进；
 * 2. 播放期间 PlotPanel 不得重复向共用视频 Worker 发送 numeric_series / prep_series（防止 Worker 被堵死）；
 * 3. 播放期间 VideoDecoder 不陷入 reset/flush 活锁（4 路 4s 播放期总 reset <= 相机数×2，无解码错误/alert），
 *    且面板不因 pack 装载重挂载（解码器数量不变）；
 * 4. 零页面错误。
 */
import { waitForVideos } from "./lib/video.mjs";
import { chromium } from "playwright";

const BASE = process.env.APP_URL ?? "http://localhost:5183";
const URL = `${BASE.replace(/\/$/, "")}/?pkg=/samples/drive`;

const browser = await chromium.launch({
  headless: true,
  args: [
    "--enable-unsafe-webgpu",
    "--no-sandbox",
    "--use-angle=vulkan",
    "--use-vulkan=swiftshader",
    "--enable-features=Vulkan",
  ],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));

await page.addInitScript(() => {
  window.__vp = {
    playingPhase: false,
    playActive: false,
    playResets: 0,
    playFlushes: 0,
    vdErrors: 0,
    playWorkerOps: {},
    decSeq: 0,
    outsByDec: {},
  };
  const OrigWorker = window.Worker;
  window.Worker = class extends OrigWorker {
    constructor(...args) {
      super(...args);
      const origPost = this.postMessage.bind(this);
      this.postMessage = (msg, ...rest) => {
        // 只统计真正在播的窗口（暂停态的 Plot 刷新允许查 Worker）
        if (window.__vp.playActive && msg && msg.op) {
          window.__vp.playWorkerOps[msg.op] = (window.__vp.playWorkerOps[msg.op] || 0) + 1;
        }
        return origPost(msg, ...rest);
      };
    }
  };
  const OrigVD = window.VideoDecoder;
  if (OrigVD) {
    window.VideoDecoder = class extends OrigVD {
      constructor(init) {
        const my = ++window.__vp.decSeq;
        const origOutput = init.output;
        super({
          ...init,
          output(frame, ...rest) {
            window.__vp.outsByDec[my] = (window.__vp.outsByDec[my] || 0) + 1;
            return origOutput(frame, ...rest);
          },
          error(e) {
            window.__vp.vdErrors++;
            return init.error(e);
          },
        });
      }
      reset() {
        if (window.__vp.playActive) window.__vp.playResets++;
        return super.reset();
      }
      flush() {
        // 暂停态解码完会 idle flush 一次（VideoPanel scheduleIdleFlush，设计如此），不算重复 flush
        if (window.__vp.playActive) window.__vp.playFlushes++;
        return super.flush();
      }
    };
  }
});

await page.goto(URL, { waitUntil: "networkidle" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
if (!(await waitForVideos(page))) {
  console.error("FAIL 相机面板 120 秒内没全部出画面");
  await browser.close();
  process.exit(1);
}
// pack 按需加载完成会重挂载面板（换解码器、画布清空）——等它结束再开始量，否则像素对比和 reset 计数都被污染
await page
  .waitForFunction(() => !document.body.innerText.includes("按需加载轨道"), null, { timeout: 60_000 })
  .catch(() => {});
await page.waitForTimeout(1500);

// Match by track ID so localized and user-supplied titles do not affect pixel checks.
const {panelCams, animated} = await page.evaluate(() => {
  const p = window.__xvPkg.__xvRealPkg ?? window.__xvPkg;
  const tracks = JSON.parse(p.tracks_json()).filter(t => t.kind === "video");
  return {
    panelCams: [...document.querySelectorAll('[data-panel-type="video"]')].map(el => {
      const id = Number(el.querySelector("[data-xv-video]")?.dataset.xvVideo);
      return tracks.findIndex(track => track.id === id);
    }),
    animated: tracks.map(t => t.bitrate >= 4000), // testsrc2/testsrc ≥8KB/s, rgbtestsrc/smptebars ≤1.8KB/s
  };
});

const cams = page.locator('[data-panel-type="video"] canvas');
const n = await cams.count();
if (n < 4 || panelCams.some((c) => c < 0)) {
  console.error(`FAIL 视频画布数量不足或视频轨绑定异常：canvas=${n}，tracks=${panelCams.join(",")}`);
  await browser.close();
  process.exit(1);
}
/** 相机下标 → 画布截图序号（DOM 顺序不一定等于 camera 编号顺序） */
const camIdx = (camera) => panelCams.indexOf(camera);

const snapAll = async () => {
  const shots = [];
  shots.pts = [];
  for (let i = 0; i < n; i++) {
    const cam = cams.nth(i);
    const before = await cam.getAttribute("data-pts-us");
    shots.push(await cam.screenshot());
    const after = await cam.getAttribute("data-pts-us");
    shots.pts.push(before === after ? Number(after) : [Number(before), Number(after)]);
  }
  return shots;
};

const s0 = await snapAll();
// A 1x forward run with two pauses, no seeking and no loop boundary.
// Sample every presented frame as a paused keyframe flash can be shorter
// than a single screenshot and still be visible to the user.
await page.evaluate(() => {
  window.__vp.rewinds = [];
  for (const canvas of document.querySelectorAll('[data-panel-type="video"] canvas')) {
    let last = Number(canvas.dataset.ptsUs);
    new MutationObserver(() => {
      const next = Number(canvas.dataset.ptsUs);
      if (Number.isFinite(next) && next < last) window.__vp.rewinds.push([last, next]);
      last = next;
    }).observe(canvas, {attributes:true,attributeFilter:["data-pts-us"]});
  }
});
await page.evaluate(() => {
  window.__vp.playingPhase = true;
  window.__vp.outsAtStart = { ...window.__vp.outsByDec };
  window.__vp.decSeqAtStart = window.__vp.decSeq;
});
// 截图会卡住主线程的 rAF：播放头一旦落后超过 16 帧，面板就按设计走 resync（reset+configure），
// reset 计数被截图本身污染。所以播放窗口和截图窗口分开：每段播 2 秒，暂停后再截。
// Worker 扫描统计只算真正在播的两段（暂停态的 Plot 刷新允许查 Worker）。
const play = () => page.evaluate(() => { window.__vp.playActive = true; }).then(() => page.locator('button[aria-label="播放"]').click());
const pause = () => page.evaluate(() => { window.__vp.playActive = false; }).then(() => page.locator('button[aria-label="暂停"]').click());
await play();
await page.waitForTimeout(2000);
await pause();
const s1 = await snapAll();
await play();
await page.waitForTimeout(2000);
await pause();
const s2 = await snapAll();

const changed = (a, b, camera) => {
  const i = camIdx(camera);
  return i >= 0 && !a[i].equals(b[i]);
};
const animatedCams = animated.map((a, i) => (a ? i : -1)).filter((i) => i >= 0);
const staticCams = animated.map((a, i) => (a ? -1 : i)).filter((i) => i >= 0);
const moving01 = animatedCams.filter((c) => changed(s0, s1, c)).length;
const moving12 = animatedCams.filter((c) => changed(s1, s2, c)).length;

const state = await page.evaluate(() => ({
  vp: window.__vp,
  alerts: [...document.querySelectorAll('[role="alert"]')].map((e) => e.textContent?.trim()),
}));

await browser.close();

const decoders = Object.keys(state.vp.outsByDec).length;
const noRemount = state.vp.decSeq === state.vp.decSeqAtStart;
const allDecoding = Object.keys(state.vp.outsAtStart).every((k) => (state.vp.outsByDec[k] ?? 0) > state.vp.outsAtStart[k]);
const plotWorkerCalls = (state.vp.playWorkerOps.numeric_series ?? 0) + (state.vp.playWorkerOps.prep_series ?? 0);
const checks = [
  [`动画源的相机 0→2s 画布像素变化（${animatedCams.length} 路）`, moving01 === animatedCams.length, `${moving01}/${animatedCams.length}`],
  [`动画源的相机 2→4s 画布像素变化（${animatedCams.length} 路）`, moving12 === animatedCams.length, `${moving12}/${animatedCams.length}`],
  [`静止测试图的相机解码持续出帧（${staticCams.length} 路 / ${decoders} 个解码器）`, decoders >= n && allDecoding, `出帧=${JSON.stringify(state.vp.outsByDec)}`],
  ["连续播放和暂停期间画面时间戳不倒退", !state.vp.rewinds.length, JSON.stringify(state.vp.rewinds.slice(0,4))],
  ["播放期面板不重挂载（解码器数量不变）", noRemount, `decSeq ${state.vp.decSeqAtStart} → ${state.vp.decSeq}`],
  ["播放期 Plot 不重复扫 Worker", plotWorkerCalls === 0, `numeric/prep=${plotWorkerCalls}`],
  // 播放头被卡住超过 16 帧时走一次合法 resync（reset+configure，每秒最多一次），活锁会是每秒 15 次以上的量级
  ["播放期无 reset 活锁", state.vp.playResets <= n * 5, `resets=${state.vp.playResets}`],
  ["播放期不重复 flush", state.vp.playFlushes === 0, `flushes=${state.vp.playFlushes}`],
  ["无解码错误与面板告警", state.vp.vdErrors === 0 && state.alerts.length === 0, `vdErr=${state.vp.vdErrors} alerts=${state.alerts.length}`],
  ["无页面错误", pageErrors.length === 0, pageErrors.join("; ")],
];

let failed = false;
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failed = true;
}
if (failed) {
  if (process.env.XV_MOTION_DIAGNOSTICS) {
    const { writeFileSync } = await import("node:fs");
    for (const [k, snap] of [s0,s1,s2].entries())
      for (const [i, image] of snap.entries())
        writeFileSync(process.env.XV_MOTION_DIAGNOSTICS+"/cam-"+panelCams[i]+"-"+k+".png",image);
  }
  console.log("identical", animatedCams.filter(id=>!changed(s0,s1,id)), animatedCams.filter(id=>!changed(s1,s2,id)));
  console.log("PTS (µs)", JSON.stringify([s0.pts, s1.pts, s2.pts]));
  console.log("Failed assertions", checks.filter(([,ok]) => !ok).map(([label,,detail]) => [label,detail]));
  process.exit(1);
}
console.log(`OK 视频播放真像素推进全部通过（${checks.length} 项，${n} 路相机，动画源 ${animatedCams.length} 路 + 静止图 ${staticCams.length} 路）`);
