/**
 * 播放性能诊断：找出播放时主线程被谁占满，并按「占播放时长的比例」排序。
 *
 * 背景：「渲染信息」浮层的 FPS 是 rAF 计数——掉到个位数说明主线程被同步工作阻塞。
 * 本脚本用 Long Animation Frames API 找出长帧，再给 wasm 包方法 / 场景存储 /
 * Canvas 调用打计时补丁，量出每类调用的总耗时和占比。纯只读测量。
 *
 * 注意：布局不同结论完全不同——同一个包，3D 面板绑定 1 个通道时满帧，
 * 全部通道都绑上去时取数占比明显上升。诊断真实卡顿必须带上出问题的布局。
 *
 * 用法（需要 dev server）：
 *   node e2e/diag-play-perf.mjs [包路径] [布局 JSON 文件]
 *   XV_PLAY_MS=8000 node e2e/diag-play-perf.mjs /samples/drive /tmp/layout.json
 *
 * 布局 JSON = localStorage 里 "xv-layout:<pkgUrl>" 的值（应用「分享布局」导出的同一份）。
 * e2e/fixtures/layout-drive-all.json 是 /samples/drive 的「全部通道绑 3D + 4 路视频」布局
 * （node e2e/fixtures/make-layout-drive-all.mjs 生成），对应真实使用中掉到 ~10fps 的那种场景；
 * 默认布局（3D 单通道）复现不出来。
 *
 *   XV_PROFILE=1 npm run e2e:diag:play -- /samples/drive e2e/fixtures/layout-drive-all.json
 *
 * XV_PROFILE=1 追加 CPU 采样剖析（函数级自身耗时，不依赖补丁）。
 * 只想做通过/不通过判断的话用 perf-gate.mjs（同一个测量模块）。
 */
import { chromium } from "playwright";
import { packageAvailable } from "./lib/pkg.mjs";
import { collectMetrics, installSampler, openScene, playFor } from "./lib/play-perf.mjs";

const BASE = process.env.XV_BASE ?? "http://localhost:5183";
const PKG = process.argv[2] ?? "/samples/drive";
const LAYOUT_FILE = process.argv[3] ?? "";
const PLAY_MS = Number(process.env.XV_PLAY_MS ?? 8000);

if (!(await packageAvailable(BASE, PKG))) {
  console.log(`SKIP 播放性能诊断：${PKG} 不可访问`);
  process.exit(0);
}

const browser = await chromium.launch({ args: ["--no-sandbox"], headless: true });
const page = await browser.newPage({ viewport: { width: 1117, height: 1062 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push((e.stack || String(e)).slice(0, 300)));

const scene = await openScene(page, { base: BASE, pkg: PKG, layoutFile: LAYOUT_FILE });
const installed = await installSampler(page);
if (!installed.ok) {
  console.log("FAIL 诊断补丁自检失败：", installed.err);
  await browser.close();
  process.exit(1);
}

// 可选：CPU 采样剖析（函数级自耗时，不依赖任何补丁）。XV_PROFILE=1 开启。
let client = null;
if (process.env.XV_PROFILE === "1") {
  client = await page.context().newCDPSession(page);
  await client.send("Profiler.enable");
  await client.send("Profiler.setSamplingInterval", { interval: 100 });
  await client.send("Profiler.start");
}
await playFor(page, PLAY_MS);
let cpu = null;
if (client) cpu = summarizeProfile((await client.send("Profiler.stop")).profile);
const out = await collectMetrics(page);
if (out.wasmCalls === 0) console.log("警告：没有采到任何 wasm 调用，下面的 wasm/场景存储占比不可信（生产构建下模块已打包，补丁打不上）");

const f1 = (x) => Math.round(x * 10) / 10;
const pctOf = (ms) => f1((ms / Math.max(1, out.span)) * 100);
console.log(`场景: ${scene.scene}（渲染后端 ${scene.backend}）| ${scene.tiles}`);
console.log(
  `播放 ${f1(out.span / 1000)}s：平均 ${f1(out.avgFps)} fps，帧间隔 p50 ${f1(out.p50)}ms / p90 ${f1(out.p90)}ms / 最大 ${f1(out.max)}ms；>50ms ${out.over50} 帧，>200ms ${out.over200} 帧`,
);
console.log(
  `长帧: ${out.loafCount} 个，中位 ${f1(out.loafMedian)}ms，最大 ${f1(out.loafMax)}ms；触发来源（占播放时长）：${out.loafByInvoker.join("，") || "无"}`,
);
console.log(`wasm 取数合计 ${f1(out.wasmMs)}ms（${pctOf(out.wasmMs)}%，${out.wasmCalls} 次调用）   React 数据周期（长帧内）${f1(out.reactMs)}ms（${pctOf(out.reactMs)}%）`);
console.log("wasm 调用（占播放时长的比例）:");
for (const w of out.wasm) {
  if (w.ms >= 1) {
    console.log(
      `  ${f1(w.pct).toString().padStart(6)}%  ${f1(w.ms).toString().padStart(8)}ms  n=${String(w.n).padStart(6)}  单次 ${Math.round(w.avgUs).toString().padStart(6)}µs  ${w.name}${w.caller ? "    ← " + w.caller : ""}`,
    );
  }
}
console.log(
  `场景存储(EntityStore): ${f1(out.storeMs)}ms（${pctOf(out.storeMs)}%）  ` +
    out.store.map((v) => `${v.name}×${v.n} ${f1(v.ms)}ms`).join("，"),
);
console.log(
  `JSON.parse: ${out.json.n} 次 ${f1(out.json.ms)}ms（${pctOf(out.json.ms)}%）   Canvas 调用: ${out.canvasN} 次 ${f1(out.canvasMs)}ms（${pctOf(out.canvasMs)}%）`,
);
if (out.trace.length) {
  console.log("最慢的几次调用:");
  for (const t of out.trace) console.log(`  ${String(t.ms).padStart(7)}ms  ${t.name.padEnd(30)} ${t.caller}`);
}
if (cpu) {
  console.log(`CPU 采样（${cpu.total} 个样本，按归属的自身耗时占比）: ${cpu.groups.map(([k, v]) => `${k} ${v.toFixed(1)}%`).join("，")}`);
  console.log("自身耗时最高的函数:");
  for (const [k, v] of cpu.top) console.log(`  ${v.toFixed(1).padStart(5)}%  ${k.slice(0, 120)}`);
}
console.log("页面错误:", pageErrors.length ? "\n" + pageErrors.slice(0, 2).join("\n---\n") : "无");
await browser.close();

/** 把 V8 CPU profile 按"函数自身耗时"聚合，并按归属分组。 */
function summarizeProfile(profile) {
  const byFn = new Map();
  let total = 0;
  for (const n of profile.nodes) {
    if (!n.hitCount) continue;
    total += n.hitCount;
    const f = n.callFrame;
    const url = (f.url || "").replace(/^https?:\/\/[^/]+/, "").replace(/[?&](v|t)=[\w]+/, "");
    const key = `${f.functionName || "(anonymous)"}  ${url ? url + ":" + (f.lineNumber + 1) : ""}`;
    byFn.set(key, (byFn.get(key) ?? 0) + n.hitCount);
  }
  const group = (key) => {
    const [name, loc = ""] = key.split("  ");
    if (/\(idle\)/.test(name)) return "空闲";
    if (/\(garbage collector\)/.test(name)) return "GC";
    if (/\(program\)|^wasm|\(wasm/.test(name) || /wasm-function/.test(name)) return "wasm 执行";
    if (/node_modules\/\.vite\/deps\/react|\/scheduler|react-reconciler/.test(loc)) return "React 运行时";
    if (/\/src\/wasm-pkg\/xv_wasm\.js/.test(loc)) return "wasm 胶水层";
    const m = loc.match(/\/src\/([^:]+)/);
    if (m) return `应用 ${m[1]}`;
    if (!loc) return `内置 API：${name}`;
    return "其他";
  };
  const byGroup = new Map();
  for (const [k, v] of byFn) byGroup.set(group(k), (byGroup.get(group(k)) ?? 0) + v);
  return {
    total,
    groups: [...byGroup.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, (v / total) * 100]),
    top: [...byFn.entries()].sort((a, b) => b[1] - a[1]).slice(0, 28).map(([k, v]) => [k, (v / total) * 100]),
  };
}
