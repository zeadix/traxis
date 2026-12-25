/**
 * 按块懒加载回归（远程目录包的默认打开方式）：普通消息轨不再整包下载，查询读到哪一块取哪一块。
 *
 *  - 打开：主线程没有任何整包装载的普通消息 pack；普通消息轨的传输量少于稠密基线；
 *  - 面板有数据：Raw 面板有消息、Plot 有曲线；全程不出现底层错误「pack 数据未装载」
 *    （数据没到时面板拿到的是「数据取回中…」，取回后自动重查），稳态没有任何错误；
 *  - 播放 + 远距离 seek：面板不出错误，主线程稀疏页受预算约束、确实发生回收；
 *  - 换包：A → B → A 之后视频照常出画面。回归：稀疏加载器与「已声明」记忆按 pack 路径记，
 *    而各包的 pack 同名（tracks/track-000-…），第二个包的页永远装不进来。
 *
 * 预算用 ?videoBudgetMB=8 压小，逼出回收。传输量按响应体计，排除 HEAD（它的 content-length
 * 是整个文件的长度，不是传输量）。样本：/samples/drive（4 路视频 + 2 条普通消息轨，共 6.4 MB），
 * 布局见 RAW_ONLY / PLOT_ONLY（读多少块由布局决定）。
 */
import { chromium } from "playwright";
import fs from "node:fs";
import { packageAvailable } from "./lib/pkg.mjs";
import { shownVideoCanvases, waitForVideos } from "./lib/video.mjs";

const BASE = process.env.APP_URL || "http://localhost:5183";
const PKG = "/samples/drive";
const PKG_B = "/ros-samples/markers-ros2";
/** 稀疏页预算压到 1 MiB，逼出回收（公开样例整包才 6.4 MB，默认预算下永远不会回收） */
const BUDGET_MB = 1;
/**
 * 布局决定读多少块，所以两份布局都从公开样例随包布局里派生（只换工作区里面这一层）：
 *  - RAW_ONLY：Raw + 4 路视频。面板只读播放头附近的块，按块取回的传输量才少于整包；
 *  - PLOT_ONLY：只有 Plot。曲线画的是整段，这条轨每一块都要读——按块取回的传输量与整包相当，
 *    这是预期行为，单独验它「有曲线、不整包装载、不出错」。
 */
const bundled = JSON.parse(fs.readFileSync(new URL("../public/samples/drive/layout.json", import.meta.url), "utf8"));
const withInner = (windows, tree) => JSON.stringify({ ...bundled, inner: { version: 1, windows, tree } });
const W = bundled.inner.windows;
const RAW_ONLY = withInner(
  Object.fromEntries(["video-0", "video-1", "video-2", "video-3", "raw-4"].map((k) => [k, W[k]])),
  { type: "split", direction: "column", children: [{ type: "split", direction: "row", children: ["video-0", "video-1", "video-2", "video-3"] }, "raw-4"], splitPercentages: [70, 30] },
);
const PLOT_ONLY = withInner({ "plot-2": W["plot-2"] }, "plot-2");
const MIB = 1024 * 1024;

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

if (!(await packageAvailable(BASE, PKG)) || !(await packageAvailable(BASE, PKG_B))) {
  console.log(`SKIP 按块懒加载：样本 ${PKG} / ${PKG_B} 不在本机`);
  process.exit(0);
}

const browser = await chromium.launch();

/** 给页面装上「错误闪现」记录器：任何时刻出现过的 alert 文字、含「未装载」/「数据取回中」的新节点都记下。 */
async function installFlashRecorder(page) {
  await page.addInitScript(() => {
    const w = window;
    w.__flash = { alerts: [], unloaded: 0, pending: 0 };
    const note = (text) => {
      if (!text) return;
      if (/未装载/.test(text)) w.__flash.unloaded += 1;
      if (/数据取回中/.test(text)) w.__flash.pending += 1;
    };
    const scan = (node) => {
      if (node.nodeType !== 1) return;
      const el = node;
      if (el.matches?.('[role="alert"]')) {
        const t = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
        if (t && !w.__flash.alerts.includes(t)) w.__flash.alerts.push(t);
      }
      note(el.textContent?.slice(0, 2000));
      for (const a of el.querySelectorAll?.('[role="alert"]') ?? []) {
        const t = (a.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
        if (t && !w.__flash.alerts.includes(t)) w.__flash.alerts.push(t);
      }
    };
    const start = () => {
      new MutationObserver((muts) => {
        for (const m of muts) for (const n of m.addedNodes) scan(n);
      }).observe(document.documentElement, { childList: true, subtree: true });
    };
    if (document.documentElement) start();
    else document.addEventListener("DOMContentLoaded", start);
  });
}

/** 传输记账：tracks/*.bin 的响应体（排除 HEAD），按 pack 前缀归类。 */
function trackTransfer(page, pkgPath) {
  const byPrefix = new Map();
  page.on("response", async (r) => {
    if (r.request().method() === "HEAD") return;
    const m = new RegExp(`${pkgPath.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}/tracks/(track-\\d+)-pack-\\d+\\.bin`).exec(r.url());
    if (!m) return;
    let len = Number(r.headers()["content-length"]);
    if (!Number.isFinite(len)) {
      try {
        len = (await r.body()).length;
      } catch {
        return; // 页面已离开
      }
    }
    byPrefix.set(m[1], (byPrefix.get(m[1]) ?? 0) + len);
  });
  return byPrefix;
}

const flashOf = (page) => page.evaluate(() => window.__flash ?? { alerts: [], unloaded: 0, pending: 0 });
const resetFlash = (page) => page.evaluate(() => {
  window.__flash.alerts.length = 0;
  window.__flash.unloaded = 0;
  window.__flash.pending = 0;
});
const alertsNow = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="alert"]')].map((n) => (n.textContent ?? "").replace(/\s+/g, " ").slice(0, 90)).filter(Boolean),
  );
/** 任何面板里的错误文字（alert 之外的错误展示也带上） */
const stuckPending = (page) => page.evaluate(() => document.body.innerText.includes("数据取回中"));
const timeOf = async (page) => {
  const m = /(\d+\.\d+)s\s*\/\s*(\d+\.\d+)s/.exec(await page.evaluate(() => document.body.innerText));
  return m ? [+m[1], +m[2]] : [NaN, NaN];
};
/** 主线程包的常驻（视频在 worker 时才带 worker 的那份；没有视频轨的包没有 worker，形状相同、不带 main）。 */
const stats = (page) => page.evaluate(async () => { const raw = await window.__xvPackStats(); return raw.main ? raw : { ...raw, main: raw }; });
const mb = (n) => `${(n / 1e6).toFixed(2)}MB`;
const clearCaches = (page) => page.evaluate(async () => { for (const n of await caches.keys()) await caches.delete(n); });

/** 把一份布局存成本地布局（应用的「本地 > 包内」优先级：存了就用它，不用 ?layout= 参数——换包时参数会跟着走） */
const seedLayout = (page, pkg, layout) => page.evaluate(([k, v]) => localStorage.setItem(`xv-layout:${k}`, v), [pkg, layout]);

/** 打开一个新页面并清缓存（传输量要从零量起）；`layout` 是这个包的本地布局（见 RAW_ONLY）。 */
async function freshPage(query, layout) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  const errors = [];
  let aborted = 0; // 被浏览器合并中止的 Range 请求数（只记录，不算错误）
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  // 包内资源（索引 / 清单 / pack）读失败才算错误；别的 404（注释 sidecar 之类的可选资源）不算
  page.on("response", (r) => {
    if (r.status() >= 400 && /\/(tracks\/|index\.bin|manifest\.json)/.test(r.url())) errors.push(`HTTP ${r.status()} ${r.url().slice(-60)}`);
  });
  // HEAD 不计：Chromium 对没有响应体可读的 HEAD 请求会在成功结束时报一次 net::ERR_ABORTED。
  const abortedDetail = [];
  const respSeen = new Map();
  page.on("response", (r) => respSeen.set(r.request(), r.status()));
  let abortedAt = Date.now();
  page.on("requestfailed", (r) => {
    if (!/\/tracks\//.test(r.url()) || r.method() === "HEAD") return;
    // 被中止的区间请求：视频预取换方向时会主动取消在途请求，属正常；别的失败原因才算错误
    if (r.failure()?.errorText !== "net::ERR_ABORTED") errors.push(`请求失败 ${r.failure()?.errorText} ${r.url().slice(-60)}`);
    else abortedDetail.push(`+${Date.now() - abortedAt}ms ${r.method()} ${r.url().slice(-30)} ${r.headers()["range"] ?? ""} resp=${respSeen.get(r) ?? "无"}`);
    aborted += 1;
  });
  await page.goto(`${BASE}/favicon.ico`, { waitUntil: "domcontentloaded" }).catch(() => {});
  await clearCaches(page);
  await seedLayout(page, PKG, layout);
  await installFlashRecorder(page);
  await page.goto(`${BASE}/?theme=dark${query}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
  return { page, errors, abortedCount: () => aborted, markAbortClock: () => (abortedAt = Date.now()), abortedDetail };
}

/** 地址栏输入 + 回车（App 的输入框 Enter → 打开）。 */
const openByInput = async (page, url) => {
  await page.keyboard.press("Alt+o");
  const input = page.locator("#xv-address-form .xv-header__source");
  await input.fill(url);
  await input.press("Enter");
};

try {
  // ---- 0. 稠密基线：整包装载（?sparse=0）时普通消息轨下载了多少 ----
  const densePage = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  await densePage.goto(`${BASE}/favicon.ico`, { waitUntil: "domcontentloaded" }).catch(() => {});
  await clearCaches(densePage);
  const denseNet = trackTransfer(densePage, PKG);
  // 稠密基线：显式关掉按块取数（远程包默认是开的）
  await seedLayout(densePage, PKG, RAW_ONLY);
  await densePage.goto(`${BASE}/?pkg=${PKG}&theme=dark&sparse=0`, { waitUntil: "domcontentloaded" });
  await densePage.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
  await densePage.waitForTimeout(4000);
  const tracks = await densePage.evaluate(() => JSON.parse(window.__xvPkg.tracks_json()));
  const videoPrefixes = tracks.filter((t) => t.kind === "video" || t.kind === "image").map((t) => `track-${String(t.id).padStart(3, "0")}`);
  const isVideo = (p) => videoPrefixes.includes(p);
  const sumNonVideo = (m) => [...m].filter(([p]) => !isVideo(p)).reduce((a, [, b]) => a + b, 0);
  const denseNonVideo = sumNonVideo(denseNet);
  const denseStats = await stats(densePage);
  await densePage.close();
  console.log(`稠密基线：普通消息轨整包 ${mb(denseNonVideo)}（主线程稠密 ${mb(denseStats.main.denseBytes)}）`);

  // ---- 1. 按块懒加载：打开（Raw + 视频） ----
  const { page, errors, abortedCount, markAbortClock, abortedDetail } = await freshPage(`&pkg=${PKG}&videoBudgetMB=${BUDGET_MB}`, RAW_ONLY);
  const net = trackTransfer(page, PKG);
  markAbortClock();
  await page.waitForTimeout(4000);
  const s0 = await stats(page);
  const f0 = await flashOf(page);
  const lazyNonVideo = sumNonVideo(net);
  check("按块懒加载已开启", (await page.evaluate(() => window.__xvPkg.block_lazy)) === true);
  check(
    "主线程没有任何整包装载的普通消息 pack",
    s0.main.denseBytes === 0 && s0.main.packs.every((p) => !p.loaded || p.sparse),
    `稠密 ${mb(s0.main.denseBytes)}；稀疏 ${s0.main.packs.filter((p) => p.sparse).length} 个、未装载 ${s0.main.packs.filter((p) => !p.loaded).length} 个`,
  );
  check(
    "普通消息轨的传输量少于整包基线",
    denseNonVideo > 0 && lazyNonVideo < denseNonVideo * 0.95,
    `${mb(lazyNonVideo)} vs 稠密 ${mb(denseNonVideo)}（${((lazyNonVideo / denseNonVideo) * 100).toFixed(0)}%）`,
  );
  check("面板有数据：Raw 面板有消息", await page.evaluate(() => (document.querySelector("pre")?.textContent?.length ?? 0) > 20 && /\d+ 字节/.test(document.body.innerText)));
  check("全程没有出现底层错误「pack 数据未装载」", f0.unloaded === 0, `出现 ${f0.unloaded} 次`);
  check("打开后稳态没有任何错误", (await alertsNow(page)).length === 0 && !(await stuckPending(page)), JSON.stringify(f0.alerts.slice(0, 2)));
  // 上限 3：常见是 1–2 次；开发服刚重启、模块都是冷转换时面板查询赶在数据前面的多一些，会到 3 次。
  // 这条防的是重查风暴（取回没有进展时反复通知重查），那是几十次
  check("首次取回后重查次数很少", (s0.main.lazy?.nudges ?? 99) <= 3, `重查 ${s0.main.lazy?.nudges} 次，后台取回 ${s0.main.lazy?.recovers} 次`);

  // ---- 1b. 只有 Plot 的布局：整段曲线要把这条轨每块都读一遍，同样按块取回、不整包装载 ----
  const plotPage = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  await plotPage.goto(`${BASE}/favicon.ico`, { waitUntil: "domcontentloaded" }).catch(() => {});
  await clearCaches(plotPage);
  await installFlashRecorder(plotPage);
  await seedLayout(plotPage, PKG, PLOT_ONLY);
  const plotNet = trackTransfer(plotPage, PKG);
  await plotPage.goto(`${BASE}/?pkg=${PKG}&theme=dark&videoBudgetMB=${BUDGET_MB}`, { waitUntil: "domcontentloaded" });
  await plotPage.waitForFunction(() => document.body.innerText.includes("视频轨"), null, { timeout: 120_000 });
  await plotPage.waitForTimeout(4000);
  const plot = await plotPage.evaluate(() => {
    const c = document.querySelector('canvas[data-plot="1"]');
    if (!c) return { blue: 0 };
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let blue = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 2] > 180 && d[i] < 150) blue += 1; // #4f9cf9 蓝系
    return { blue };
  });
  const sp = await stats(plotPage);
  const plotAlerts = await alertsNow(plotPage);
  const fp = await flashOf(plotPage);
  check("Plot（按块取数）：有曲线", plot.blue > 200, `蓝色像素 ${plot.blue}`);
  check(
    "Plot（按块取数）：整条轨按块取回、主线程没有整包装载、没有错误",
    sp.main.denseBytes === 0 && sp.main.lazy !== null && plotAlerts.length === 0 && fp.unloaded === 0 && !(await stuckPending(plotPage)),
    `稠密 ${mb(sp.main.denseBytes)}，取回 ${mb(sumNonVideo(plotNet))}（整包 ${mb(denseNonVideo)}），重查 ${sp.main.lazy?.nudges} 次 ${JSON.stringify(plotAlerts.slice(0, 2))}`,
  );
  await plotPage.close();

  // ---- 2. 播放：面板不出错误，内存有界 ----
  const nudges0 = s0.main.lazy?.nudges ?? 0;
  const budget = s0.main.budget.budget;
  const [, dur] = await timeOf(page);
  await page.keyboard.press("Space");
  let maxResident = s0.main.resident;
  const seen = new Map();
  const t0 = Date.now();
  while (Date.now() - t0 < 10_000) {
    await page.waitForTimeout(200);
    maxResident = Math.max(maxResident, (await stats(page)).main.resident);
    for (const a of await alertsNow(page)) seen.set(a, (seen.get(a) ?? 0) + 1);
  }
  await page.keyboard.press("Space");
  const s1 = await stats(page);
  check("播放 10 秒面板没有任何错误", seen.size === 0, [...seen.keys()].slice(0, 2).join(" | ") || "无");
  check(`主线程稀疏页受预算约束（峰值 ≤ 预算 × 1.75 + 1 页）`, budget > 0 && maxResident <= budget * 1.75 + 256 * 1024, `峰值 ${mb(maxResident)}，预算 ${mb(budget)}`);
  check("确实发生了回收", s1.main.budget.evictedBytes > 1e6, `累计回收 ${mb(s1.main.budget.evictedBytes)}`);
  // 预算压到 1 MiB 后播放中回收掉的页再读到要重新取回，重查比打开时多几次是正常的；风暴是几十次
  check("播放期间没有重查风暴", (s1.main.lazy?.nudges ?? 99) <= 20, `重查 ${nudges0} → ${s1.main.lazy?.nudges}`);
  void dur;

  // ---- 3. 远距离 seek ----
  for (const [key, name] of [["End", "末尾"], ["Home", "开头"]]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(3000);
    const seen = await alertsNow(page);
    check(`seek 到${name}后面板没有错误`, seen.length === 0 && !(await stuckPending(page)), seen.slice(0, 2).join(" | ") || "无");
  }
  const [pos, dur2] = await timeOf(page);
  check("回到开头", Math.abs(pos) < 2 && dur2 > 29, `${pos.toFixed(2)}s / ${dur2.toFixed(1)}s`);
  check("无页面错误", errors.length === 0, `${errors.slice(0, 3).join(" | ") || "无"}（被中止的区间请求 ${abortedCount()} 个）`);
  if (process.env.DEBUG_ABORT) for (const d of abortedDetail) console.log(`    中止 ${d}`);

  // ---- 4. 换包：A → B → A（同一页面） ----
  await resetFlash(page);
  await openByInput(page, PKG_B);
  await page.waitForFunction((u) => window.__xvPkg?.info?.url === u, PKG_B, { timeout: 60_000 });
  await page.waitForTimeout(3000);
  const sb = await stats(page);
  const bAlerts = await alertsNow(page);
  check("B 包：同样按块取数、面板没有错误", sb.main.denseBytes === 0 && sb.main.lazy !== null && bAlerts.length === 0, JSON.stringify(bAlerts.slice(0, 2)));
  await openByInput(page, PKG);
  await page.waitForFunction((u) => window.__xvPkg?.info?.url === u, PKG, { timeout: 60_000 });
  // 4 路视频各自的首帧陆续解码出来：等全部到齐（超时按当时的数量计）。
  // 画过帧的画布才被设成帧的显示尺寸；没画过的还是浏览器默认的 300×150
  await waitForVideos(page, 4, 30_000);
  const videoShown = await shownVideoCanvases(page);
  await page.waitForTimeout(1500);
  const sa = await stats(page);
  const aAlerts = await alertsNow(page);
  check("回到 A 包：视频恢复出画面", videoShown >= 4, `${videoShown} 块画过帧的画布`);
  check("回到 A 包：面板没有错误、仍按块取数", aAlerts.length === 0 && sa.main.denseBytes === 0 && sa.main.lazy !== null, JSON.stringify(aAlerts.slice(0, 2)));
  const f2 = await flashOf(page);
  check("换包全程没有出现底层错误", f2.unloaded === 0, `出现 ${f2.unloaded} 次`);
  check("换包后无页面错误", errors.length === 0, errors.slice(0, 3).join(" | "));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 按块懒加载：${failed} 项未通过` : `OK 按块懒加载全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
