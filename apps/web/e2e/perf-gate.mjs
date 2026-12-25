/**
 * 播放性能门禁：防止取数路径再次拖垮主线程。
 *
 * 来由：2026-11 出过一次回归——3D 面板多通道播放时每次查询都解压整块，
 * 主线程被占满，58 通道布局掉到 10fps。当时的 e2e 全部通过，因为它们用的是
 * 默认布局（3D 单通道），复现不出来。这个门禁用真实出过问题的布局做断言。
 *
 * 判据不只用帧率：CI 机器慢、后台浏览器又是软件光栅，帧率会抖。所以主判据是
 * 两个 CPU 型指标（与渲染后端无关，修复前后相差一个数量级以上），帧率类指标
 * 只作兜底。CPU 型指标在慢机器上也会按比例上升，阈值留了约 4–5 倍余量。
 *
 * 用法（需要 dev server；默认用公开样例 /samples/drive 与「全部通道绑 3D」的布局 e2e/fixtures/layout-drive-all.json，
 *       后者由 node e2e/fixtures/make-layout-drive-all.mjs 生成）：
 *   npm run perf:gate
 * 环境变量：
 *   XV_BASE                dev server 地址（默认 http://localhost:5183）
 *   XV_PERF_PKG            数据包路径       XV_PERF_LAYOUT  布局文件
 *   XV_PERF_PLAY_MS        播放时长（默认 6000）   XV_PERF_SETTLE_MS  加载等待（默认 15000）
 *   XV_PERF_GATE_REQUIRED=1  数据不可用时判失败而不是跳过（CI 用，防止门禁被静默跳过）
 */
import { chromium } from "playwright";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { packageAvailable } from "./lib/pkg.mjs";
import { auditDevServer } from "../scripts/audit-devserver.mjs";
import { collectMetrics, installSampler, openScene, playFor } from "./lib/play-perf.mjs";

const BASE = process.env.XV_BASE ?? "http://localhost:5183";
const PKG = process.env.XV_PERF_PKG ?? "/samples/drive";
const LAYOUT = process.env.XV_PERF_LAYOUT ?? "e2e/fixtures/layout-drive-all.json";
const PLAY_MS = Number(process.env.XV_PERF_PLAY_MS ?? 6000);
const SETTLE_MS = Number(process.env.XV_PERF_SETTLE_MS ?? 15000);
const REQUIRED = process.env.XV_PERF_GATE_REQUIRED === "1";

/**
 * 阈值来源（R9d 换到公开样例后重校过）：
 *
 * 主判据是两条 CPU 型指标，与渲染后端无关，取数路径坏掉时差一个数量级以上，阈值留了 4–5 倍余量：
 *   指标                          坏（2026-11 回归，58 通道私有布局）  好（本机实测）   阈值
 *   wasm 取数占播放时长            69–75%                              2.1–2.2%        ≤ 25
 *   长帧内 React 数据周期占比      75–78%                              0–0.4%          ≤ 20
 *
 * 两条渲染类指标只作兜底：无头 Chromium 是软件光栅（SwiftShader），画「39 通道全绑 3D + 4 路视频」
 * 的场景帧率天花板就在 22–24 fps（2026-12-08 连跑 4 次：22.5–24.1 fps、>150ms 帧 1–2 个），
 * 阈值压到实测下方留方差余量，同时仍高于取数路径坏掉时的水平（当时 ~10 fps、约 3 个卡顿帧/秒）：
 *   >150ms 的卡顿帧数              约 3/秒（坏）                       1–2 个/6.5s     ≤ 5
 *   平均帧率                      ~10（坏）                           22.5–24.1       ≥ 15
 * 换 GPU 跑或换布局后值得再校一次。
 */
const LIMITS = [
  { key: "wasmPct", max: 25, label: "wasm 取数占播放时长", unit: "%", before: "69–75" },
  { key: "reactPct", max: 20, label: "长帧内 React 数据周期占比", unit: "%", before: "75–78" },
  { key: "over150", max: 5, label: ">150ms 的卡顿帧数", unit: "个", before: "约 3 个/秒" },
  { key: "avgFps", min: 15, label: "平均帧率", unit: "fps", before: "~10" },
];
const f1 = (x) => Math.round(x * 10) / 10;

const home = await fetch(`${BASE}/`).catch(() => null);
if (!home || !home.ok) {
  console.log(`FAIL dev server 不可访问：${BASE}（启动：pnpm dev --port 5183 --strictPort）`);
  process.exit(1);
}
// 开发服务器提供的模块必须与磁盘源码一致：它的文件监听偶尔会漏掉一次写入，之后一直给旧代码，
// 对着旧代码测出来的通过和失败都不可信（2026-11-26 实际发生过：Plot 的一个修复提交后，服务器仍在给修复前的模块）
{
  const served = await auditDevServer(fileURLToPath(new URL("../src", import.meta.url)), BASE);
  if (served.unchecked >= served.total) {
    console.log("注：服务器不按模块提供源码（不是 vite 开发服务器），跳过模块一致性审计");
  } else if (served.stale.length || served.unreachable.length) {
    for (const s of served.stale) console.log(`  过期模块 ${s}`);
    for (const s of served.unreachable) console.log(`  取不到 ${s}`);
    console.log(`FAIL 开发服务器提供的模块与磁盘源码不一致（${served.stale.length + served.unreachable.length}/${served.total}）。先跑 npm run check:devserver，按提示处理后重试`);
    process.exit(1);
  }
}
const pkgOk = await packageAvailable(BASE, PKG);
if (!pkgOk || !fs.existsSync(LAYOUT)) {
  const why = !pkgOk ? `数据包 ${PKG} 不可访问` : `布局文件 ${LAYOUT} 不存在`;
  if (REQUIRED) {
    console.log(`FAIL 门禁要求执行，但${why}`);
    process.exit(1);
  }
  console.log(`SKIP 播放性能门禁：${why}。这只是跳过，不是通过。`);
  process.exit(0);
}

const browser = await chromium.launch({ args: ["--no-sandbox"], headless: true });
const page = await browser.newPage({ viewport: { width: 1117, height: 1062 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push((e.stack || String(e)).slice(0, 200)));
let code = 1;
try {
  code = await run();
} finally {
  await browser.close();
}
process.exit(code);

async function run() {
  const fail = (why) => {
    console.log(`FAIL ${why}`);
    return 1;
  };

  const scene = await openScene(page, { base: BASE, pkg: PKG, layoutFile: LAYOUT, settleMs: SETTLE_MS });
  console.log(`场景: ${scene.scene}（渲染后端 ${scene.backend}）| 面板 ${scene.tiles.split(" | ").length} 个`);
  if (scene.scene === "(无 3D 面板)") {
    return fail(`场景未按预期加载：3D 面板状态「${scene.sceneRaw}」${pageErrors.length ? `；页面错误：${pageErrors[0].split("\n")[0]}` : ""}`);
  }

  const installed = await installSampler(page);
  if (!installed.ok) return fail(`采样补丁自检失败：${installed.err}`);
  if (!installed.loaf) return fail("浏览器不支持 Long Animation Frames API，无法判定长帧指标");
  if (installed.wrapped.wm === 0 || installed.wrapped.st === 0) return fail(`采样补丁没有包装到任何方法（wasm ${installed.wrapped.wm}，场景存储 ${installed.wrapped.st}）`);

  // Sample intermediate positions so a loop boundary cannot look like a stall.
  await page.evaluate(() => {
    const duration = parseFloat(document.querySelector(".xv-player__dur")?.textContent.replace("/", "").trim());
    const head = () => parseFloat(document.querySelector(".xv-player__time")?.textContent ?? "");
    let previous = head(), advance = 0;
    const tick = () => {
      const now = head();
      advance += now - previous + (now < previous - duration / 2 ? duration : 0);
      previous = now;
    };
    const timer = setInterval(tick, 250);
    window.finishAdvance = () => {clearInterval(timer); tick(); return advance;};
  });
  await playFor(page, PLAY_MS);
  const advance = await page.evaluate(() => window.finishAdvance());
  console.log("1× playback", advance.toFixed(2), "s /", PLAY_MS / 1000, "s");
  if (!Number.isFinite(advance) || advance < 0.85 * PLAY_MS / 1000) return fail("Playback advanced less than 85% of wall time");
  const m = await collectMetrics(page);
  // 测量本身要成立：确实播放了一段时间
  if (m.frames < 30 || m.span < PLAY_MS * 0.7) return fail(`测量不成立：${m.span.toFixed(0)}ms 内只采到 ${m.frames} 帧`);
  // 播放期间一定有 wasm 调用（推进播放头就会查视频帧）。一次都没采到说明补丁没打在应用
  // 实际用的模块实例上，此时「wasm 占比 0%」是假的，不能当通过。
  if (m.wasmCalls === 0) return fail("采样补丁未生效：没有采到任何 wasm 调用（需要 dev server；生产构建下模块已打包，无法打补丁）");

  console.log(
    `播放 ${f1(m.span / 1000)}s：平均 ${f1(m.avgFps)} fps，帧间隔 p50 ${f1(m.p50)}ms / p90 ${f1(m.p90)}ms / 最大 ${f1(m.max)}ms；>150ms ${m.over150} 帧`,
  );
  console.log(`${"指标".padEnd(30)}${"实测".padStart(8)}  ${"阈值".padStart(6)}  ${"修复前".padStart(10)}  判定`);
  const bad = [];
  for (const l of LIMITS) {
    const v = f1(m[l.key]);
    const ok = l.min !== undefined ? v >= l.min : v <= l.max;
    if (!ok) bad.push(`${l.label} ${v}${l.unit}（要求${l.min !== undefined ? " ≥ " + l.min : " ≤ " + l.max}）`);
    console.log(
      `${l.label.padEnd(30)}${String(v).padStart(8)}  ${`${l.min !== undefined ? "≥" : "≤"} ${l.min ?? l.max}`.padStart(6)}  ${l.before.padStart(10)}  ${ok ? "OK" : "超限"}`,
    );
  }
  if (pageErrors.length) bad.push(`页面错误 ${pageErrors.length} 个：${pageErrors[0].split("\n")[0]}`);
  for (const b of bad) console.log(`  - ${b}`);
  console.log(bad.length ? "FAIL 播放性能门禁未通过。定位用：npm run e2e:diag:play" : `OK 播放性能门禁通过（${PKG} 全通道布局，播放期主线程未被取数占满）`);
  return bad.length ? 1 : 0;
}
