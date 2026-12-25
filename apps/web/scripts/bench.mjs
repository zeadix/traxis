#!/usr/bin/env node
/**
 * 公开性能基准（V1）：在公开样例 /samples/drive 上，经弱网链路（整形代理：固定时延 + 共享带宽）量——
 *   - 打开：从地址栏回车到第一路相机出画面 / 四路都出画面（冷缓存，N 次取 p50 / p95），以及这之前传了多少字节；
 *   - seek：暂停时点到任意时刻，到画面落在目标时刻（±0.25 s）为止（N 次取 p50 / p95），每次传了多少字节；
 *   - 拖 10 秒：1× 播放 10 秒的传输量、播放头实际走了多少、出现「缓冲中」提示的次数；
 *   - 内存与帧率：这 10 秒里的 JS 堆峰值、包常驻峰值、每秒帧数的中位数与最低值。
 * 带宽档位默认 5 / 20 / 50 Mbps，时延 30 ms。结果出 JSON，并能由 JSON 生成文档页里的表（--markdown）。
 *
 *   node scripts/bench.mjs                      跑，JSON 写到 docs/perf/bench-<日期>.json
 *   node scripts/bench.mjs --quick              少跑几次（开发时看量有没有通）
 *   node scripts/bench.mjs --markdown <json>    由 JSON 打印文档页用的表（英文）
 *
 * 数字只在同一台机器、同一个浏览器下可比：JSON 里带着方法与机器信息，文档页写明日期与环境。
 * 无头 Chromium 多半是软件光栅（SwiftShader），帧率只说明主线程有没有被取数占满，不代表真机的渲染帧率。
 * 页面本身（HTML / 模块）不经整形代理，只有包的数据经过它：量的是「打开一个远程包」，不含页面引导。
 */
import { chromium } from "playwright";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startShaper } from "../e2e/lib/net-shaper.mjs";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** 仓库根（bench 结果的 docs/perf/ 在那里；apps/ 的上一级） */
const repo = path.resolve(webRoot, "..", "..");
const APP = process.env.APP_URL ?? "http://localhost:5183";
const PKG = "/samples/drive";
const LATENCY_MS = 30;
const QUICK = process.argv.includes("--quick");
const BANDWIDTHS = (process.env.BENCH_MBPS ?? "5,20,50").split(",").map(Number);
const N_OPEN = Number(process.env.BENCH_OPEN ?? (QUICK ? 3 : 7));
const N_SEEK = Number(process.env.BENCH_SEEK ?? (QUICK ? 6 : 20));
const SCRUB_S = 10;

const mdAt = process.argv.indexOf("--markdown");
if (mdAt >= 0) {
  const json = JSON.parse(fs.readFileSync(process.argv[mdAt + 1], "utf8"));
  process.stdout.write(markdownOf(json));
  process.exit(0);
}

const home = await fetch(`${APP}/`).catch(() => null);
if (!home || !home.ok) {
  console.error(`FAIL 开发服务器不可访问：${APP}（启动：pnpm dev --port 5183 --strictPort）`);
  process.exit(1);
}
if (!fs.existsSync(path.join(webRoot, "public", PKG, "index.bin"))) {
  console.error(`FAIL 找不到公开样例 public${PKG}`);
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (xs, p) => {
  const s = [...xs].filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)]) : null;
};
const stats = (xs) => ({ n: xs.length, p50: pct(xs, 50), p95: pct(xs, 95), max: xs.length ? Math.round(Math.max(...xs)) : null });

/** 页面里：包一遍 VideoDecoder，记下每一路解码器每一帧出画面的时刻与时间戳（与弱网回放用例同一个办法） */
const FRAME_RECORDER = () => {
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
          if (rec.outs.length > 4000) rec.outs.splice(0, 1000);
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
};

const browser = await chromium.launch({ args: ["--enable-precise-memory-info"] });

/**
 * 开一个会话：新浏览器上下文（缓存是冷的）+ 一个整形代理；打开包、等四路相机都出过画面。
 */
async function openSession(mbps, { layout = "default" } = {}) {
  const shaper = await startShaper({ upstream: APP, latencyMs: LATENCY_MS, mbps });
  const context = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  await context.addInitScript(FRAME_RECORDER);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  const shaped = `http://127.0.0.1:${shaper.port}${PKG}`;
  const t0 = Date.now();
  await page.goto(`${APP}/?pkg=${encodeURIComponent(shaped)}&theme=dark&layout=${layout}`, { waitUntil: "domcontentloaded" });
  // 页面时钟上导航完成的时刻（首帧的毫秒数从这里算起）
  const navPerf = await page.evaluate(() => performance.now());
  const tNav = Date.now();
  // Observe actual presentation on both WebGPU and Canvas2D, including skipped decoder outputs.
  await page.waitForFunction(() => document.querySelector("[data-xv-video] canvas[data-pts-us]") !== null,
    null, {timeout:120_000});
  const first = await page.evaluate(() => performance.now());
  const firstBytes = shaper.bytesSince(0);
  await page.waitForFunction(() => new Set(Array.from(document.querySelectorAll("[data-xv-video] canvas[data-pts-us]"),
    c => c.closest("[data-xv-video]").dataset.xvVideo)).size >= 4, null, {timeout:120_000});
  const tAll = Date.now();
  // 播放头时间（相对起始，秒）
  const base = await page.evaluate(async () => {
    const m = /(\d+\.\d+)s\s*\/\s*(\d+\.\d+)s/.exec(document.body.innerText);
    return { startNs: window.__xvPkg?.start_time_ns?.() ?? 0, durationS: m ? Number(m[2]) : 0 };
  });
  return {
    shaper,
    context,
    page,
    errors,
    navMs: tNav - t0,
    firstFrameMs: first !== null ? Math.round(first - navPerf) : null,
    allFramesMs: tAll - tNav,
    firstBytes,
    base,
    outs: () => page.evaluate(() => window.__vd.decs.map((d) => d.outs)),
    cams: () => page.evaluate(() => window.__vd.decs.length),
    async close() {
      await context.close();
      await shaper.close().catch(() => {});
    },
  };
}

/** 暂停时点时间轴跳到 targetSec：等每一路都在点击之后出了一帧落在目标 ±tol 的画面。返回毫秒数（超时 null）。 */
async function seekOnce(S, targetSec, tolSec = 0.25) {
  const box = await S.page.evaluate(() => {
    const r = document.querySelector("canvas.xv-timeline").getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width };
  });
  const n0 = S.shaper.log.length;
  const mark = await S.page.evaluate(() => performance.now());
  const targetUs = S.base.startNs / 1000 + targetSec * 1e6;
  await S.page.mouse.click(box.x + box.w * (targetSec / S.base.durationS), box.y + 22);
  const until = Date.now() + 20_000;
  for (;;) {
    const outs = await S.outs();
    const ok = outs.length > 0 && outs.every((d) => d.some(([t, pts]) => t >= mark && Math.abs(pts - targetUs) <= tolSec * 1e6));
    if (ok) {
      // 每一路各自满足条件的那一帧
      const times = outs.map((d) => d.find(([t, pts]) => t >= mark && Math.abs(pts - targetUs) <= tolSec * 1e6)[0]);
      return { ms: Math.round(Math.max(...times) - mark), bytes: S.shaper.bytesSince(n0) };
    }
    if (Date.now() > until) return { ms: null, bytes: S.shaper.bytesSince(n0) };
    await sleep(40);
  }
}

const results = { open: {}, seek: {}, scrub: {}, runtime: {} };

for (const mbps of BANDWIDTHS) {
  console.log(`\n== ${mbps} Mbps / ${LATENCY_MS} ms`);
  // ---- 打开 ----
  const firsts = [];
  const alls = [];
  const bytesToFirst = [];
  const bytesToAll = [];
  for (let i = 0; i < N_OPEN; i++) {
    const S = await openSession(mbps);
    const bytes = S.shaper.log.reduce((a, r) => a + r.sent, 0);
    if (S.firstFrameMs !== null) firsts.push(S.firstFrameMs);
    alls.push(S.allFramesMs);
    bytesToAll.push(bytes);
    bytesToFirst.push(S.firstBytes);
    console.log(`   打开 ${i + 1}/${N_OPEN}：首帧 ${S.firstFrameMs ?? "?"} ms，四路 ${S.allFramesMs} ms，${(bytes / 1e6).toFixed(2)} MB${S.errors.length ? `，页面错误 ${S.errors.length}` : ""}`);
    if (i === 0) {
      // ---- seek（在第一个会话里接着做）----
      const seeks = [];
      const seekBytes = [];
      let seed = 11;
      const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      for (let k = 0; k < N_SEEK; k++) {
        // 目标避开头尾，也不刻意对齐关键帧（GOP 2 s）
        const target = 2 + rnd() * (S.base.durationS - 4);
        const r = await seekOnce(S, target);
        if (r.ms !== null) seeks.push(r.ms);
        seekBytes.push(r.bytes);
        await sleep(150);
      }
      console.log(`   seek ×${N_SEEK}：p50 ${pct(seeks, 50)} ms，p95 ${pct(seeks, 95)} ms，中位每次 ${(pct(seekBytes, 50) / 1e3).toFixed(0)} KB`);
      results.seek[mbps] = { ...stats(seeks), timeouts: N_SEEK - seeks.length, bytesMedian: pct(seekBytes, 50) };
      await S.close();
    } else await S.close();
  }
  results.open[mbps] = { firstFrameMs: stats(firsts), allFramesMs: stats(alls), bytesToFirstFrameMedian: pct(bytesToFirst, 50), bytesToAllFramesMedian: pct(bytesToAll, 50) };

  // ---- 播放 10 秒 + 内存 + 帧率 ----
  const S = await openSession(mbps);
  await S.page.evaluate(() => {
    window.__bench = { tips: 0, fps: [] };
    new MutationObserver(() => {
      if (/缓冲中/.test(document.body.innerText)) window.__bench.tips++;
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    let n = 0;
    let last = performance.now();
    const tick = () => {
      n++;
      const now = performance.now();
      if (now - last >= 1000) {
        window.__bench.fps.push(Math.round((n * 10000) / (now - last)) / 10);
        n = 0;
        last = now;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const head = () => S.page.evaluate(() => parseFloat(document.querySelector(".xv-player__time")?.textContent ?? "NaN"));
  const n0 = S.shaper.log.length;
  const head0 = await head();
  await S.page.locator('button[aria-label="播放"], button[aria-label="Play"]').first().click();
  let heapPeak = 0;
  let residentPeak = 0;
  const until = Date.now() + SCRUB_S * 1000;
  while (Date.now() < until) {
    await sleep(500);
    const m = await S.page.evaluate(async () => {
      const heap = performance.memory?.usedJSHeapSize ?? 0;
      let resident = 0;
      try {
        const s = await window.__xvPackStats?.();
        resident = (s?.resident ?? 0) + (s?.denseBytes ?? 0) + (s?.main?.resident ?? 0) + (s?.main?.denseBytes ?? 0);
      } catch {
        /* ignore */
      }
      return { heap, resident };
    });
    heapPeak = Math.max(heapPeak, m.heap);
    residentPeak = Math.max(residentPeak, m.resident);
  }
  await S.page.locator('button[aria-label="暂停"], button[aria-label="Pause"]').first().click();
  const head1 = await head();
  const bench = await S.page.evaluate(() => ({ tips: window.__bench.tips, fps: window.__bench.fps }));
  results.scrub[mbps] = { seconds: SCRUB_S, bytes: S.shaper.bytesSince(n0), headAdvanceS: Math.round((head1 - head0) * 100) / 100, bufferTips: bench.tips };
  results.runtime[mbps] = { jsHeapPeakBytes: heapPeak, packResidentPeakBytes: residentPeak, fpsMedian: pct(bench.fps, 50), fpsMin: bench.fps.length ? Math.min(...bench.fps) : null };
  console.log(`   播放 ${SCRUB_S} s：${(results.scrub[mbps].bytes / 1e6).toFixed(2)} MB，播放头走了 ${results.scrub[mbps].headAdvanceS} s，缓冲提示 ${bench.tips} 次；堆峰值 ${(heapPeak / 1e6).toFixed(0)} MB，常驻 ${(residentPeak / 1e6).toFixed(1)} MB，帧率中位 ${pct(bench.fps, 50)} / 最低 ${results.runtime[mbps].fpsMin}${S.errors.length ? `，页面错误 ${S.errors.length}` : ""}`);
  await S.close();
}
const browserVersion = browser.version();
await browser.close();

// ---- 转换：两分钟的四路相机合成录制（tests/synth/gen_drive.py 现做，与公开样例同一个生成器）→ xvdata convert --video ----
// 要有编好的 xvdata、ffmpeg 与 python（rosbags、mcap、numpy）；缺哪样就跳过，JSON 里写明原因
let convert = null;
const cli = process.env.XV_CLI ?? ["target/release/xvdata", "target/debug/xvdata"].map((p) => path.join(repo, p)).find((p) => fs.existsSync(p));
if (!cli) convert = { skipped: "没有编好的 xvdata（设 XV_CLI 指向它）" };
else {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "xv-bench-convert-"));
  try {
    const gen = spawnSync("python3", [path.join(repo, "tests", "synth", "gen_drive.py"), path.join(work, "drive.mcap"), "--seconds", "120"], { encoding: "utf8", timeout: 600_000 });
    if (gen.status !== 0) convert = { skipped: `合成录制没做出来：${(gen.stderr || "").trim().slice(0, 160)}` };
    else {
      const t0 = Date.now();
      const r = spawnSync(cli, ["convert", path.join(work, "drive.mcap"), "-o", path.join(work, "pkg"), "--video", "--codec", "avc"], { encoding: "utf8", timeout: 600_000 });
      const wallMs = Date.now() - t0;
      if (r.status !== 0) convert = { error: (r.stderr || r.stdout || "").trim().slice(0, 200) };
      else {
        let bytes = 0;
        const walk = (d) => {
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else bytes += fs.statSync(p).size;
          }
        };
        walk(path.join(work, "pkg"));
        convert = { input: "synthetic drive recording, 120 s, four cameras", inputBytes: fs.statSync(path.join(work, "drive.mcap")).size, outputBytes: bytes, wallMs, recordingSeconds: 120 };
      }
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

const out = {
  schema: 1,
  date: new Date().toISOString().slice(0, 10),
  method: {
    sample: PKG,
    latencyMs: LATENCY_MS,
    bandwidthsMbps: BANDWIDTHS,
    opensPerBandwidth: N_OPEN,
    seeksPerBandwidth: N_SEEK,
    scrubSeconds: SCRUB_S,
    seekToleranceS: 0.25,
    layout: "default",
    viewport: "1600x950",
    pageBootIncluded: false,
  },
  environment: {
    platform: `${os.type()} ${os.release()} ${os.arch()}`,
    cpu: os.cpus()[0]?.model?.trim() ?? "",
    logicalCpus: os.cpus().length,
    memoryGb: Math.round(os.totalmem() / 1e9),
    node: process.version,
    browser: browserVersion,
  },
  convert,
  results,
};

const dir = path.join(repo, "docs", "perf");
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `bench-${out.date}.json`);
fs.writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
console.log(`\n写入 ${path.relative(repo, file)}`);
console.log(`文档页用的表：node scripts/bench.mjs --markdown ${path.relative(repo, file)}`);

/** 文档页用的表（英文）：由 JSON 生成，数字照抄，不带臆测 */
function markdownOf(j) {
  const r = j.results;
  const ms = (s) => (s?.p50 == null ? "—" : `${s.p50} / ${s.p95}`);
  const mb = (b) => (b == null ? "—" : `${(b / 1e6).toFixed(2)} MB`);
  const kb = (b) => (b == null ? "—" : `${(b / 1e3).toFixed(0)} KB`);
  const bw = j.method.bandwidthsMbps;
  const row = (label, cell) => `| ${label} | ${bw.map(cell).join(" | ")} |`;
  const lines = [
    `Measured on ${j.date} with the public sample \`samples/drive\` (30 s, four H.264 cameras 640×360 at 15 fps, 6.4 MB), ${j.method.latencyMs} ms latency, cold cache.`,
    "",
    `| | ${bw.map((b) => `${b} Mbit/s`).join(" | ")} |`,
    `| --- | ${bw.map(() => "---").join(" | ")} |`,
    row("Open: first camera frame, p50 / p95 (ms)", (b) => ms(r.open[b]?.firstFrameMs)),
    row("Open: all four cameras, p50 / p95 (ms)", (b) => ms(r.open[b]?.allFramesMs)),
    row("Transferred until all four are showing (median)", (b) => mb(r.open[b]?.bytesToAllFramesMedian ?? r.open[b]?.bytesToFirstFrameMedian)),
    row(`Seek to any time, picture on target, p50 / p95 (ms)`, (b) => ms(r.seek[b])),
    row("Transferred per seek (median)", (b) => kb(r.seek[b]?.bytesMedian)),
    row(`Play ${j.method.scrubSeconds} s at 1×: transferred`, (b) => mb(r.scrub[b]?.bytes)),
    row(`Playhead advanced in those ${j.method.scrubSeconds} s (s)`, (b) => (r.scrub[b] ? String(r.scrub[b].headAdvanceS) : "—")),
    row("“Buffering” hints", (b) => (r.scrub[b] ? String(r.scrub[b].bufferTips) : "—")),
    row("JS heap peak", (b) => mb(r.runtime[b]?.jsHeapPeakBytes)),
    row("Package data resident, peak", (b) => mb(r.runtime[b]?.packResidentPeakBytes)),
    row("Frames per second, median / lowest", (b) => (r.runtime[b]?.fpsMedian == null ? "—" : `${r.runtime[b].fpsMedian} / ${r.runtime[b].fpsMin}`)),
  ];
  return `${lines.join("\n")}\n`;
}
