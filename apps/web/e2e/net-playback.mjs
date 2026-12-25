/**
 * N1 弱网回放回归：在一条整形的链路上量回放——
 *   打开首帧、暂停态 seek、播放中 seek、预取在途时 seek、seek 风暴、
 *   连续播放（带宽够 / 不够）、高倍速。
 *
 * 链路由本脚本自起的整形代理模拟：页面仍由 vite 提供，包数据经绝对 URL 指向代理。代理把请求
 * 排进一条共享管道——固定时延 + 总带宽上限，先来后到依次放行，字节按线性节奏发送；客户端断开
 * 即停发并让出管道。每个请求的到达 / 首字节 / 结束 / 实发字节都记下来，断言直接对着请求轨迹写。
 * 不用 xvdata serve --bandwidth：那是按连接限速的，多路相机时代表不了一条上行链路。
 *
 * 样例 /samples/drive（随库发布）：29.98 秒、4 路相机（640×360 @15fps，合计 ≈ 0.6 Mbps）、GOP 2 秒。不在时跳过。
 * 只跑部分会话：NET_ONLY=A,E,F,B,C,D（默认全跑）。
 * 断言分两档：「≤」的是回归门槛（现状留了余量），「·」开头的是量测值——N2–N5 把门槛逐条收紧。
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { startShaper } from "./lib/net-shaper.mjs";

const APP = process.env.APP_URL ?? "http://localhost:5183";
const PKG = "/samples/drive";
const LAT = 30;
/** 只跑指定会话（开发时用）：NET_ONLY=A,E,F,B,C,D */
const ONLY = (process.env.NET_ONLY ?? "A,E,F,B,C,D").split(",");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(path.join("public", PKG, "index.bin"))) {
  console.log(`SKIP 弱网回放：样例 ${PKG} 不在本机（不入库）`);
  process.exit(0);
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};
const note = (msg) => console.log(`     · ${msg}`);
const sec = (ms) => (ms === null || ms === undefined ? "没等到" : `${(ms / 1000).toFixed(2)}s`);
const MB = (b) => `${(b / 1e6).toFixed(2)}MB`;

const browser = await chromium.launch();

/** 默认布局（不节流，直接走开发服）：后面从里面挑 N 路视频面板。 */
async function loadDefaultLayout() {
  const context = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  const page = await context.newPage();
  await page.goto(`${APP}/?pkg=${PKG}&theme=dark`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("轨道") || document.body.innerText.includes("Tracks"), null, { timeout: 120_000 });
  await page.waitForTimeout(1500);
  const layout = await page.evaluate((k) => JSON.parse(localStorage.getItem(`xv-layout:${k}`)), PKG);
  await context.close();
  if (!layout?.inner?.windows) throw new Error("读不到默认布局（localStorage 里没有 xv-layout）");
  return layout;
}

/** 默认布局裁出 N 路视频面板，一行平铺。 */
function layoutFor(base, cams) {
  const layout = structuredClone(base);
  const videos = Object.entries(layout.inner.windows).filter(([, w]) => w.type === "video").slice(0, cams);
  if (videos.length < cams) throw new Error(`默认布局里只有 ${videos.length} 路视频面板，要 ${cams} 路`);
  const ids = videos.map(([id]) => id);
  const each = Math.floor(1000 / ids.length) / 10;
  layout.inner = {
    ...layout.inner,
    windows: Object.fromEntries(videos),
    tree: ids.length === 1 ? ids[0] : { type: "split", direction: "row", children: ids, splitPercentages: ids.map(() => each) },
  };
  return Buffer.from(JSON.stringify(layout)).toString("base64url");
}

/**
 * 开一个会话：新浏览器上下文（缓存是冷的）+ 一个整形代理，打开包并等每一路都出首帧。
 * 页面句柄、代理、样例的时间基准和一组量测函数交给 run()。
 */
async function session({ layout, mbps, cams, run }) {
  const shaper = await startShaper({ upstream: APP, latencyMs: LAT, mbps });
  const context = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  await context.addInitScript(() => {
    window.__vd = { decs: [], errors: 0 };
    const recMap = new WeakMap();
    const OrigVD = window.VideoDecoder;
    if (!OrigVD) return;
    window.VideoDecoder = class extends OrigVD {
      constructor(init) {
        const rec = { outs: [], fed: 0 };
        window.__vd.decs.push(rec);
        super({
          ...init,
          output(frame) {
            rec.outs.push([performance.now(), frame.timestamp]);
            init.output(frame);
          },
          error(e) {
            window.__vd.errors++;
            init.error(e);
          },
        });
        recMap.set(this, rec);
      }
      decode(chunk) {
        recMap.get(this).fed++;
        return super.decode(chunk);
      }
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  /** 播放头（秒）与每一路最新一帧的时间（微秒，绝对） */
  const sample = () =>
    page.evaluate(() => ({
      head: Number(document.querySelector(".xv-player__time")?.textContent?.replace("s", "") ?? "NaN"),
      pts: window.__vd.decs.map((d) => d.outs.at(-1)?.[1] ?? 0),
    }));
  const outs = () => page.evaluate(() => window.__vd.decs.map((d) => d.outs));
  const headSec = async () => (await sample()).head;
  const box = () =>
    page.evaluate(() => {
      const r = document.querySelector("canvas.xv-timeline").getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width };
    });
  const clickAt = async (frac, b) => page.mouse.click(b.x + b.w * frac, b.y + 22);
  const play = () => page.locator('button[aria-label="播放"], button[aria-label="Play"]').first().click();
  const pause = () => page.locator('button[aria-label="暂停"], button[aria-label="Pause"]').first().click();
  const setSpeed = async (v) => {
    if ([0.5, 1, 2, 4].includes(v)) await page.locator(".xv-seg [role=radio]", { hasText: `${v}×` }).click();
    else await page.selectOption(".xv-player__speed", String(v));
  };
  /** 等每一路都在 mark 之后出了一帧满足 hit(pts, 相机下标) 的画面；返回 [[点击后毫秒, pts], …]，超时返回 null */
  const waitFrames = async (mark, hit, timeoutMs = 15_000) => {
    const t0 = Date.now();
    for (;;) {
      const o = await outs();
      const got = o.map((d, k) => d.find(([t, pts]) => t >= mark && hit(pts, k)) ?? null);
      if (got.length > 0 && got.every(Boolean)) return got.map(([t, pts]) => [t - mark, pts]);
      if (Date.now() - t0 > timeoutMs) return null;
      await sleep(40);
    }
  };
  /** 等网络静止：代理里没有在传 / 排队 / 被压住的请求，且连续 quietMs 没有新请求到达 */
  const idle = async (quietMs = 1500) => {
    const t0 = Date.now();
    let lastBusy = Date.now();
    let seen = shaper.log.length;
    for (;;) {
      await sleep(120);
      if (shaper.busy() || shaper.log.length !== seen) {
        lastBusy = Date.now();
        seen = shaper.log.length;
      }
      if (!shaper.busy() && Date.now() - lastBusy >= quietMs) return;
      if (Date.now() - t0 > 90_000) throw new Error("网络 90 秒内没有静止");
    }
  };

  let failure = null;
  try {
    await page.goto(`${APP}/?pkg=${encodeURIComponent(`http://127.0.0.1:${shaper.port}${PKG}`)}&theme=dark&layout=${layout}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.body.innerText.includes("轨道") || document.body.innerText.includes("Tracks"), null, { timeout: 120_000 });
    await page.waitForFunction((n) => window.__vd.decs.length >= n && window.__vd.decs.every((d) => d.outs.length > 0), cams, { timeout: 120_000 });
    const meta = await page.evaluate(() => {
      const p = window.__xvPkg.__xvRealPkg ?? window.__xvPkg;
      return { startUs: p.start_time_ns() / 1000, duration: (p.end_time_ns() - p.start_time_ns()) / 1e9 };
    });
    const firstFrameMs = Math.max(...(await outs()).map((o) => o[0][0]));
    // N5：样例 4 条视频轨（3–6）全部关键帧的时间戳（微秒）——「只出关键帧」的断言用
    const keyPts = await page.evaluate(() => {
      const p = window.__xvPkg.__xvRealPkg ?? window.__xvPkg;
      const set = new Set();
      for (const trackId of [3, 4, 5, 6]) {
        const first = p.frame_first(trackId);
        const n = p.frame_count(trackId);
        for (let i = first; i < first + n; i++) if (p.frame_is_keyframe(i)) set.add(Math.trunc(p.frame_pts(i) / 1000));
      }
      return [...set];
    });
    await run({ page, shaper, sample, outs, headSec, box, clickAt, play, pause, setSpeed, waitFrames, idle, cams, firstFrameMs, keyPts, ...meta });
  } catch (e) {
    // 场景中途抛错（网络一直不静止、等不到控件……）要变成一条失败，不能让会话看起来是好的
    failure = String(e?.message ?? e).slice(0, 200);
  } finally {
    const vdErrors = await page.evaluate(() => window.__vd.errors).catch(() => -1);
    // 收尾自身出错（比如浏览器已经没了）不能盖掉场景里原来的错误
    await context.close().catch(() => {});
    await shaper.close().catch(() => {});
    return { pageErrors: errors, vdErrors, failure };
  }
}

/** 暂停态 seek：点到 frac，量到每一路显示出目标附近的帧为止的时间。 */
async function pausedSeek(S, frac) {
  const { shaper, box, clickAt, waitFrames, idle, startUs, duration } = S;
  await idle();
  const n0 = shaper.log.length;
  const targetUs = startUs + frac * duration * 1e6;
  const mark = await S.page.evaluate(() => performance.now());
  await clickAt(frac, await box());
  // 暂停态闸门不介入：等帧期间状态栏不该出现「缓冲中」
  let tipped = false;
  for (let i = 0; i < 8; i++) {
    await sleep(50);
    if (await S.page.evaluate(() => !!document.querySelector(".xv-statusbar__buffer"))) tipped = true;
  }
  // 先出的是目标附近的关键帧（N5），随后才是精确的目标帧（目标前半帧以内）
  const near = await waitFrames(mark, (pts) => Math.abs(pts - targetUs) < 2.2e6);
  const exact = await waitFrames(mark, (pts) => targetUs - pts >= -1e4 && targetUs - pts < 2e5);
  return {
    ms: near ? Math.max(...near.map(([t]) => t)) : null,
    exactMs: exact ? Math.max(...exact.map(([t]) => t)) : null,
    bytes: shaper.bytesSince(n0),
    tipped,
  };
}

/**
 * 播放中 seek：停在 from，等网络静止，播放 1 秒后拖到 to。
 * 量：点击后多久显示出目标帧、那一帧落在目标之后多远、出画那一刻播放头在目标之后多远。
 * 关键帧到目标之间的输出只用于重建解码状态、不显示，不算「出现」。
 */
async function seekDuringPlay(S, to, from) {
  const { page, shaper, outs, box, clickAt, waitFrames, idle, play, pause, sample, startUs, duration } = S;
  await clickAt(from, await box());
  await idle();
  await play();
  await sleep(1000);
  const inflight = shaper.busy();
  const base = (await outs()).map((o) => o.at(-1)?.[1] ?? 0);
  const targetSec = to * duration;
  const targetUs = startUs + targetSec * 1e6;
  const dir = targetUs > base[0] ? 1 : -1;
  const mark = await page.evaluate(() => performance.now());
  const n0 = shaper.log.length;
  await clickAt(to, await box());
  // 目标帧：朝目标方向离开了点击前的位置（在途的旧帧不算），且落在目标 ±0.2s 内。
  // 后退 seek 先出的是目标前一个关键帧（drive GOP 2 秒），也算「离开了原位置」，但要等到解码追到目标才算出画。
  const got = await waitFrames(mark, (pts, k) => (pts - base[k]) * dir > 1e6 && (pts - targetUs) * dir >= -8e4 && Math.abs(pts - targetUs) < 2e5, 20_000);
  const headOverSec = got ? (await sample()).head - targetSec : null;
  await sleep(1500);
  await pause();
  return { firstMs: got ? Math.max(...got.map(([t]) => t)) : null, overSec: got ? (got[0][1] - targetUs) / 1e6 : null, headOverSec, inflight, bytes: shaper.bytesSince(n0) };
}

/**
 * 连续播放 seconds 秒：每一路的帧数 / 空档 / 起播延迟，播放头领先最慢一路多少，
 * 以及状态栏出现过哪些缓冲提示（N3 / W1：等帧时写明在等哪一路相机）。
 */
async function playFor(S, seconds) {
  const { page, outs, sample, play, pause, startUs, duration, shaper } = S;
  const keySet = S.keyPts ? new Set(S.keyPts) : null;
  const n0 = shaper.log.length;
  await play();
  const tPlay = await page.evaluate(() => performance.now());
  let maxLag = 0;
  let lagAtSec = 0;
  let advance = 0;
  let prev = null;
  const buffered = new Set();
  let badge = false;
  const trace = [];
  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    await sleep(200);
    const tip = await page.evaluate(() => {
      const el = document.querySelector(".xv-statusbar__buffer");
      return el && el.textContent ? el.textContent : null;
    });
    if (tip) buffered.add(tip);
    if (await page.evaluate(() => !!document.querySelector(".xv-video__keyonly"))) badge = true;
    const s = await sample();
    if (Number.isNaN(s.head) || s.pts.some((p) => !p)) continue;
    // 播到头会绕回开头：前进量按包长取模
    if (prev !== null) advance += (s.head - prev + duration) % duration;
    prev = s.head;
    if (process.env.NET_DEBUG) trace.push(`${((Date.now() - t0) / 1000).toFixed(1)}s 头${s.head.toFixed(2)} 画面${s.pts.map((p) => ((p - startUs) / 1e6).toFixed(2)).join(",")} 传输中${shaper.busy() ? 1 : 0}`);
    const lag = s.head - (Math.min(...s.pts) - startUs) / 1e6;
    if (lag > maxLag) {
      maxLag = lag;
      lagAtSec = (Date.now() - t0) / 1000;
    }
  }
  await pause();
  const perCam = (await outs()).map((d) => {
    const rows = d.filter(([t]) => t >= tPlay);
    const ts = rows.map(([t]) => t);
    const gaps = ts.slice(1).map((t, i) => t - ts[i]).filter((g) => g > 320);
    return {
      frames: ts.length,
      startMs: ts.length ? ts[0] - tPlay : null,
      gaps: gaps.length,
      gapMs: gaps.reduce((a, b) => a + b, 0),
      maxGap: gaps.length ? Math.max(...gaps) : 0,
      // N5：不是关键帧的输出数（只出关键帧的模式下应为 0）
      nonKey: keySet ? rows.filter(([, pts]) => !keySet.has(pts)).length : null,
    };
  });
  // 被客户端中止的请求已经发出去的字节：预取抢了带宽又被播放头让路取消，白传的部分（N4 要压它）
  const aborted = shaper.log.slice(n0).filter((r) => r.aborted && shaper.isVideo(r));
  return {
    perCam,
    maxLagSec: maxLag,
    lagAtSec,
    headAdvance: advance,
    buffered: [...buffered],
    badge,
    trace,
    bytes: shaper.bytesSince(n0),
    requests: shaper.log.length - n0,
    aborted: aborted.length,
    wasted: aborted.reduce((a, r) => a + r.sent, 0),
  };
}

/** 调试（NET_DEBUG=1）：整形代理里视频请求的到达时刻（相对第一条，毫秒）、页区间与实发量 */
const shaperLogText = (S) => {
  const rows = S.shaper.log.filter((r) => S.shaper.isVideo(r));
  const t0 = rows[0]?.tReq ?? 0;
  return rows
    .map((r) => {
      const m = /track-(\d+)/.exec(r.path);
      const [a, b] = r.range.replace("bytes=", "").split("-").map(Number);
      return `${(r.tReq - t0).toFixed(0).padStart(6)}ms 轨${m ? m[1] : "?"} 页${Math.floor(a / 262144)}-${Math.floor(b / 262144)} 发${(r.sent / 1e3).toFixed(0)}KB${r.aborted ? " 中止" : ""}`;
    })
    .join("\n");
};

const camLine = (perCam) => perCam.map((c, i) => `相机${i} ${c.frames}帧${c.startMs !== null ? `（起播后${Math.round(c.startMs)}ms出第一帧）` : ""} 空档${c.gaps}个${c.gaps ? `（合计${(c.gapMs / 1000).toFixed(1)}s，最长${c.maxGap}ms）` : ""}`).join("；");

/**
 * 预取在途时 seek（单独开会话：前面的场景预取过的区间还留在内存里，得从没碰过的位置起播）。
 * 停在 50%，等网络静止；压住播放后到达的第一个视频轨请求（预取），再 seek。
 * 看：点击后 600ms 内目标请求有没有发出、被压住的预取有没有被客户端取消、放行后多久出画。
 *
 * drive 的目录包一条轨一个 pack 文件（256KB 一页 ≈ 4 秒）：压住的那一发预取的页如果盖住了 seek
 * 目标所在的页，产品按「要的页正在路上」等待而不取消（sparsePack ensureSpan 的 overlaps 规则），
 * 场景就不成立了——所以 to 要落在起播点预取窗口（4 秒 × 倍速）之外的远处。
 * 会话是单路（camera 0 = 轨 0），只压 track-000 的请求，别把别的轨（state/midrate）算进来。
 */
async function seekBehindPrefetch(S, to) {
  const { page, shaper, outs, box, clickAt, play, pause, waitFrames, idle, startUs, duration } = S;
  const isTrack0 = (rec) => /\/tracks\/track-000-.*\.bin$/.test(rec.path);
  await clickAt(0.5, await box());
  await idle();
  shaper.hold(isTrack0);
  await play();
  const t0 = Date.now();
  while (!shaper.log.some((r) => r.held)) {
    if (Date.now() - t0 > 15_000) {
      shaper.release();
      await pause();
      return { error: "播放 15 秒内没有视频请求可压" };
    }
    await sleep(40);
  }
  const heldRec = shaper.log.find((r) => r.held);
  const base = (await outs()).map((o) => o.at(-1)?.[1] ?? 0);
  const targetUs = startUs + to * duration * 1e6;
  const dir = targetUs > base[0] ? 1 : -1;
  const mark = await page.evaluate(() => performance.now());
  const clickDate = Date.now();
  const n0 = shaper.log.length;
  await clickAt(to, await box());
  await sleep(600);
  const target = shaper.log.slice(n0).find(isTrack0);
  // 放行之前的状态先记下来：放行后压住的请求会被传完
  const state = { heldAborted: heldRec.aborted, heldSent: heldRec.sent, heldBytes: heldRec.bytes };
  shaper.release();
  // 等的是目标帧显示出来（不只是新位置的第一个输出）
  const got = await waitFrames(mark, (pts, k) => (pts - base[k]) * dir > 1e6 && (pts - targetUs) * dir >= -8e4, 20_000);
  await pause();
  return {
    targetArriveMs: target ? target.tReq - clickDate : null,
    ...state,
    frameMs: got ? Math.max(...got.map(([t]) => t)) : null,
  };
}

/** seek 风暴：每 100ms 点一下（10 次/秒），量最后一次点击到落点的画面出现为止的时间。 */
async function seekStorm(S, n = 14) {
  const { page, box, waitFrames, startUs, duration } = S;
  const b = await box();
  const fracs = Array.from({ length: n }, (_, i) => [0.9, 0.1, 0.7, 0.3, 0.55, 0.15, 0.85, 0.4][i % 8]);
  const n0 = S.shaper.log.length;
  const t0 = Date.now();
  let mark = 0;
  for (const [i, f] of fracs.entries()) {
    if (i > 0) await sleep(100);
    // 计时起点取在最后一次点击之前：数据已在内存里时，落点的帧几十毫秒就出来了
    if (i === fracs.length - 1) mark = await page.evaluate(() => performance.now());
    await page.mouse.click(b.x + b.w * f, b.y + 22);
  }
  const stormMs = Date.now() - t0;
  const targetUs = startUs + fracs.at(-1) * duration * 1e6;
  const got = await waitFrames(mark, (pts) => Math.abs(pts - targetUs) < 2.2e6, 40_000);
  const since = S.shaper.log.slice(n0);
  return {
    stormMs,
    frameMs: got ? Math.max(...got.map(([t]) => t)) : null,
    rate: n / (stormMs / 1000),
    requests: since.length,
    bytes: since.reduce((x, r) => x + r.sent, 0),
    aborted: since.filter((r) => r.aborted).length,
  };
}

/** 会话收尾的三个检查：场景跑完、页面没有未捕获的错误、解码器没有报错。 */
const health = (tag, { pageErrors, vdErrors, failure }) => {
  check(`${tag} 场景跑完`, failure === null, failure ?? "");
  check(`${tag} 无页面错误`, pageErrors.length === 0, pageErrors.slice(0, 2).join(" | "));
  check(`${tag} 无解码错误`, vdErrors === 0, `${vdErrors}`);
};

const base = await loadDefaultLayout();
try {
  // ---- A：单路 @ 6Mbps——打开、暂停态 seek、播放中 seek、预取在途 ----
  let a;
  if (ONLY.includes("A")) a = await session({ layout: layoutFor(base, 1), mbps: 6, cams: 1, async run(S) {
    note(`A 单路 @ 6Mbps / ${LAT}ms：首帧 ${sec(S.firstFrameMs)}`);
    check("单路 @ 6Mbps：首帧 ≤ 3s", S.firstFrameMs <= 3000, sec(S.firstFrameMs));
    await S.idle();
    note(`打开阶段传输 ${MB(S.shaper.bytesSince(0))}（${S.shaper.log.length} 个请求）`);

    const fwd = await pausedSeek(S, 0.8);
    const bwd = await pausedSeek(S, 0.2);
    note(`暂停态 seek：前进 ${sec(fwd.ms)} 出关键帧、${sec(fwd.exactMs)} 出目标帧（${MB(fwd.bytes)}），后退 ${sec(bwd.ms)} 出关键帧、${sec(bwd.exactMs)} 出目标帧（${MB(bwd.bytes)}）`);
    check("暂停态 seek ≤ 2s（前进 / 后退）", fwd.exactMs !== null && bwd.exactMs !== null && fwd.exactMs <= 2000 && bwd.exactMs <= 2000, `${sec(fwd.exactMs)} / ${sec(bwd.exactMs)}`);
    // N5：先出关键帧——整个 GOP 在弱网上要一秒多，近似画面要先出来
    // 关键帧占 GOP 字节的一半上下（落在页边界上时两页都要取，等于整个 GOP），省得有限：只断言不比整 GOP 慢
    check("暂停态 seek 先出关键帧（不比整 GOP 慢）", fwd.ms !== null && bwd.ms !== null && fwd.ms < fwd.exactMs && bwd.ms < bwd.exactMs, `关键帧 ${sec(fwd.ms)} / ${sec(bwd.ms)}`);
    check("暂停态等帧时状态栏不出现缓冲提示（闸门不管暂停态）", !fwd.tipped && !bwd.tipped);

    const sf = await seekDuringPlay(S, 0.75, 0.25);
    note(`播放中 seek 前进（7.5s → 22.5s）：${sec(sf.firstMs)}显示出目标帧，那帧落在目标后 ${sf.overSec?.toFixed(2)}s，出画时播放头在目标后 ${sf.headOverSec?.toFixed(2)}s；点击时${sf.inflight ? "有" : "没有"}请求在途；传输 ${MB(sf.bytes)}`);
    check("播放中 seek（前进）：出画时间与暂停态持平（≤ 2.1s）", sf.firstMs !== null && sf.firstMs <= 2100, sec(sf.firstMs));
    check("播放中 seek（前进）：显示的就是目标帧（偏差 < 0.2s）", sf.overSec !== null && Math.abs(sf.overSec) < 0.2, sec(sf.overSec * 1000));
    // N3：出画那一刻播放头在目标之后不多（N2 之前 0.80s）
    check("播放中 seek（前进）：出画时播放头没有跑远（目标后 < 0.2s）", sf.headOverSec !== null && sf.headOverSec < 0.2, sec(sf.headOverSec * 1000));
    const sb = await seekDuringPlay(S, 0.1, 0.25);
    note(`播放中 seek 后退（7.5s → 3s）：${sec(sb.firstMs)}显示出目标帧，那帧落在目标后 ${sb.overSec?.toFixed(2)}s，出画时播放头在目标后 ${sb.headOverSec?.toFixed(2)}s；传输 ${MB(sb.bytes)}`);
    check("播放中 seek（后退）：出画时间与暂停态持平（≤ 2.1s）", sb.firstMs !== null && sb.firstMs <= 2100, sec(sb.firstMs));
    check("播放中 seek（后退）：显示的就是目标帧（偏差 < 0.2s）", sb.overSec !== null && Math.abs(sb.overSec) < 0.2, sec(sb.overSec * 1000));
    check("播放中 seek（后退）：出画时播放头没有跑远（目标后 < 0.2s）", sb.headOverSec !== null && sb.headOverSec < 0.2, sec(sb.headOverSec * 1000));
  } });
  if (a) health("A", a);

  // ---- E：单路 @ 6Mbps——预取在途时 seek ----
  let e;
  if (ONLY.includes("E")) e = await session({ layout: layoutFor(base, 1), mbps: 6, cams: 1, async run(S) {
    // 15s 起播，预取窗口 4 秒；seek 到 90%（27s），目标页与被压住的预取页隔开足够远
    const sp = await seekBehindPrefetch(S, 0.9);
    if (sp.error) check("预取在途时 seek：场景成立", false, sp.error);
    else {
      note(`E 预取在途时 seek @ 6Mbps：点击后 600ms 内目标请求${sp.targetArriveMs === null ? "没有发出" : `发出（+${Math.round(sp.targetArriveMs)}ms）`}；被压住的预取${sp.heldAborted ? "被取消" : "没有被取消"}（实发 ${MB(sp.heldSent)} / ${MB(sp.heldBytes)}）；点击后 ${sec(sp.frameMs)}出画`);
      check("预取在途时 seek：目标请求 100ms 内发出", sp.targetArriveMs !== null && sp.targetArriveMs <= 100, sp.targetArriveMs === null ? "没有发出" : `${Math.round(sp.targetArriveMs)}ms`);
      check("预取在途时 seek：在途的预取被取消（传了一半都不到）", sp.heldAborted && sp.heldSent < sp.heldBytes / 2, sp.heldAborted ? `实发 ${MB(sp.heldSent)} / ${MB(sp.heldBytes)}` : "没有被取消");
      check("预取在途时 seek：点击后 2.5 秒内出画", sp.frameMs !== null && sp.frameMs <= 2500, sec(sp.frameMs));
    }
  } });
  if (e) health("E", e);

  // ---- F：单路 @ 20Mbps——16× 只取关键帧的传输量（单独开会话：位置都没取过才量得出）----
  let f;
  if (ONLY.includes("F")) f = await session({ layout: layoutFor(base, 1), mbps: 20, cams: 1, async run(S) {
    await S.clickAt(0.1, await S.box());
    await S.idle();
    await S.setSpeed(16);
    const p = await playFor(S, 3);
    // 逐帧取的话播放头走过的每一秒视频都要整个 GOP：drive 的 camera 0 轨 ≈ 1.9MB / 30s ≈ 63KB/s
    const whole = p.headAdvance * 63e3;
    note(`16 倍速 @ 20Mbps（没取过的位置）：播放头前进 ${p.headAdvance.toFixed(1)}s，${camLine(p.perCam)}，传输 ${MB(p.bytes)}（${p.requests} 个请求）；逐帧取约需 ${MB(whole)}`);
    check("16 倍速：视频只出关键帧", p.perCam[0].nonKey === 0, `${p.perCam[0].frames} 帧输出，其中非关键帧 ${p.perCam[0].nonKey}`);
    check("16 倍速：传输量不到逐帧取的一半", p.bytes < whole * 0.5, `${MB(p.bytes)} / 约 ${MB(whole)}`);
    if (process.env.NET_DEBUG) note(shaperLogText(S));
    check("16 倍速：面板标出「仅关键帧」", p.badge);
    // N4：预取按 GOP 分开请求，播放头要的页最多等一个 GOP（并成一大发时空档 1.4 秒）
    check("16 倍速：没有超过 1 秒的空档", p.perCam.every((c) => c.maxGap < 1000), camLine(p.perCam));
    // 降回 1×：逐帧恢复、徽标消失
    await S.clickAt(0.1, await S.box());
    await S.idle();
    await S.setSpeed(1);
    const p1 = await playFor(S, 2);
    check("从 16× 降回 1×：恢复逐帧、徽标消失", p1.perCam[0].nonKey > 0 && !p1.badge, `${p1.perCam[0].frames} 帧，其中非关键帧 ${p1.perCam[0].nonKey}`);
  } });
  if (f) health("F", f);

  // ---- B：4 路 @ 12Mbps（带宽够）——连续播放零空档 ----
  let b;
  if (ONLY.includes("B")) b = await session({ layout: layoutFor(base, 4), mbps: 12, cams: 4, async run(S) {
    note(`B 4 路 @ 12Mbps：首帧 ${sec(S.firstFrameMs)}`);
    check("4 路 @ 12Mbps：首帧 ≤ 4s", S.firstFrameMs <= 4000, sec(S.firstFrameMs));
    await S.clickAt(0.25, await S.box());
    await S.idle();
    const p = await playFor(S, 12);
    note(`连续播放 12 秒：${camLine(p.perCam)}；播放头前进 ${p.headAdvance.toFixed(1)}s，最多领先画面 ${p.maxLagSec.toFixed(2)}s（起播后 ${p.lagAtSec.toFixed(1)}s 时）；状态栏缓冲提示 ${p.buffered.length ? p.buffered.join(" / ") : "没出现"}`);
    check("带宽够时没有超过 1 秒的空档", p.perCam.every((c) => c.maxGap < 1000), camLine(p.perCam));
    check("带宽够时播放头紧跟着画面（领先 < 0.5s）", p.maxLagSec < 0.5, `${p.maxLagSec.toFixed(2)}s`);
  } });
  if (b) health("B", b);

  // ---- C：4 路 @ 0.4Mbps（带宽不够：4 路合计码率 ≈ 0.6Mbps）——播放头跟不跟画面 ----
  let c;
  if (ONLY.includes("C")) c = await session({ layout: layoutFor(base, 4), mbps: 0.4, cams: 4, async run(S) {
    note(`C 4 路 @ 0.4Mbps：首帧 ${sec(S.firstFrameMs)}`);
    // 0.4Mbps 的管子上开包是按字节算的（索引 + 外部数据 + 首个 GOP ≈ 0.6MB 要十几秒），
    // 门槛只防退化（比如重复下载、首帧前把整个 pack 拉完）
    check("4 路 @ 0.4Mbps：首帧 ≤ 20s", S.firstFrameMs <= 20000, sec(S.firstFrameMs));
    await S.clickAt(0.25, await S.box());
    await S.idle();
    const p = await playFor(S, 10);
    note(`带宽不够，连续播放 10 秒：${camLine(p.perCam)}；播放头前进 ${p.headAdvance.toFixed(1)}s，最多领先画面 ${p.maxLagSec.toFixed(2)}s（起播后 ${p.lagAtSec.toFixed(1)}s 时）；状态栏缓冲提示 ${p.buffered.length ? p.buffered.join(" / ") : "没出现"}；传输 ${MB(p.bytes)}（${p.requests} 个请求，中止 ${p.aborted} 个、白传 ${MB(p.wasted)}）`);
    // N3：播放头跟着画面走（N2 之前领先 3.05s）
    check("带宽不够时播放头不跑到画面前面（领先 < 0.6s）", p.maxLagSec < 0.6, `${p.maxLagSec.toFixed(2)}s`);
    // 等帧时播放头停着，恢复之后不跳帧：每一路出的帧数对得上播放头走过的时长（drive 15 fps）
    const want = Math.floor(p.headAdvance * 15) - 2;
    check("带宽不够时恢复后不跳帧（每一路 ≥ 播放头前进时长应有的帧数）", p.perCam.every((c) => c.frames >= want), `应有约 ${Math.round(p.headAdvance * 15)} 帧，要求 ≥ ${want}`);
    if (process.env.NET_DEBUG) {
      note(shaperLogText(S));
      note(p.trace.join("\n"));
    }
    // W1：等帧时状态栏写明在等哪一路相机
    check("带宽不够时状态栏提示在等哪一路相机", p.buffered.length > 0 && p.buffered.every((t) => /在等\s+\S+/.test(t)), p.buffered.join(" / ") || "没出现");
  } });
  if (c) health("C", c);

  // ---- D：单路 @ 20Mbps——seek 风暴、4 倍速、16 倍速 ----
  let d;
  if (ONLY.includes("D")) d = await session({ layout: layoutFor(base, 1), mbps: 20, cams: 1, async run(S) {
    // 风暴排在最前：高倍速跑过一遍之后整条轨都在内存里，再点就没有网络请求了
    const storm = await seekStorm(S);
    note(`seek 风暴 @ 20Mbps：${storm.rate.toFixed(0)} 次/秒，最后一次点击后 ${sec(storm.frameMs)}落到目标（风暴期间 ${storm.requests} 个请求 / ${MB(storm.bytes)}，中止 ${storm.aborted} 个）`);
    check("seek 风暴：最后一次点击后 0.8 秒内落到目标", storm.frameMs !== null && storm.frameMs <= 800, sec(storm.frameMs));
    check("seek 风暴：过期的请求被取消（实发不到 4.5MB，至少 3 个被中止）", storm.bytes < 4.5e6 && storm.aborted >= 3, `${MB(storm.bytes)}，中止 ${storm.aborted} 个`);
    await S.idle();
    await S.clickAt(0.1, await S.box());
    await S.idle();
    await S.setSpeed(4);
    const p4 = await playFor(S, 10);
    note(`4 倍速 @ 20Mbps：${camLine(p4.perCam)}；播放头前进 ${p4.headAdvance.toFixed(1)}s`);
    check("4 倍速：没有超过 3 秒的空档", p4.perCam.every((c) => c.maxGap < 3000), camLine(p4.perCam));
    check("4 倍速：仍逐帧取（不进「仅关键帧」）", p4.perCam[0].nonKey > 0 && !p4.badge, `${p4.perCam[0].frames} 帧，其中非关键帧 ${p4.perCam[0].nonKey}`);
    await S.clickAt(0.1, await S.box());
    await S.idle();
    await S.setSpeed(16);
    const p16 = await playFor(S, 8);
    note(`16 倍速 @ 20Mbps：${camLine(p16.perCam)}；播放头前进 ${p16.headAdvance.toFixed(1)}s`);
    check("16 倍速：没有超过 5 秒的空档", p16.perCam.every((c) => c.maxGap < 5000), camLine(p16.perCam));
    // N5：只出关键帧，播放头照常按倍速走（时间轴不漂移）
    check("16 倍速：视频只出关键帧", p16.perCam[0].nonKey === 0, `${p16.perCam[0].frames} 帧输出，其中非关键帧 ${p16.perCam[0].nonKey}`);
    check("16 倍速：播放头按倍速走（8 秒 ≈ 128 秒）", Math.abs(p16.headAdvance - 128) < 8, `前进 ${p16.headAdvance.toFixed(1)}s`);
    check("16 倍速：面板标出「仅关键帧」", p16.badge);
  } });
  if (d) health("D", d);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 弱网回放：${failed} 项未通过` : `OK 弱网回放全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
