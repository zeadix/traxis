/**
 * E1 原型量测：视频 pack 按 GOP 级 Range 拉取（远程包默认开启）。
 * 对比稠密（?sparse=0）与按块取数（默认）两种打开方式：
 *   - 首帧前 track-*.bin 的传输字节（performance resource 条目）
 *   - 稀疏模式的常驻内存 / pack 总长（__xvPackStats）
 *   - seek 到远端 GOP 后的增量传输
 * 验收口径（原型）：稀疏传输 < 稠密的 60%；常驻内存 < 总长 60%。
 */
import { chromium } from "playwright";
import { waitForVideos } from "./lib/video.mjs";

const browser = await chromium.launch();

/** 等到相机面板出画面（画过帧的画布尺寸才不是浏览器默认的 300×150，见 lib/video.mjs） */
const firstFrame = (page) => waitForVideos(page);

const trackBytes = (page) =>
  page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter((e) => /tracks\/.+\.bin/.test(e.name))
      .reduce((a, e) => a + (e.transferSize || 0), 0),
  );

const run = async (url) => {
  // 先清持久缓存：本测断言的是网络行为（E4 的缓存命中会让传输归零，属于 E4 的正确性）
  const cleaner = await browser.newPage();
  await cleaner.goto('http://localhost:5183/favicon.ico', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await cleaner.evaluate(async () => {
    for (const name of await caches.keys()) await caches.delete(name);
  });
  await cleaner.close();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const t0 = Date.now();
  await firstFrame(page);
  const firstFrameMs = Date.now() - t0;
  await page.waitForTimeout(1500);
  const bytes = await trackBytes(page);
  const stats = await page.evaluate(() => (window.__xvPackStats ? window.__xvPackStats() : null));
  await page.close();
  return { firstFrameMs, bytes, stats, errors };
};

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  // ---- 稠密基线 ----
  const dense = await run("http://localhost:5183/?pkg=/samples/drive&theme=dark&sparse=0");
  check("稠密基线打开无错误", dense.errors.length === 0, dense.errors.slice(0, 2).join(" | "));
  console.log(`稠密：首帧 ${dense.firstFrameMs}ms，track 传输 ${(dense.bytes / 1e6).toFixed(1)}MB`);

  // ---- 稀疏 ----
  const sparse = await run("http://localhost:5183/?pkg=/samples/drive&theme=dark");
  check("稀疏打开无错误", sparse.errors.length === 0, sparse.errors.slice(0, 2).join(" | "));
  console.log(`稀疏：首帧 ${sparse.firstFrameMs}ms，track 传输 ${(sparse.bytes / 1e6).toFixed(1)}MB`);

  // E3 预取上线后，量测窗内会多载前视 2 个 GOP（每轨）——阈值从 60% 放宽到 70%；
  // 「显著少于稠密」的本意不变
  // D2：视频取数在 worker 里（其请求不进主线程 performance 时间线）——
  // 用 worker 常驻内存对比：稀疏（GOP 页）vs 稠密（整包）。
  // 按块取数之后 worker 里还有 Plot 曲线轨的页（视口覆盖整段录制时就是那一轨的全部数据），
  // 所以两边都只算视频轨：videoResident vs videoDenseBytes
  const sv = sparse.stats?.videoResident ?? 0;
  const dv = dense.stats?.videoDenseBytes ?? 0;
  check(
    "视频稀疏常驻显著少于稠密（<30%）",
    sv > 0 && dv > 0 && sv < dv * 0.3,
    `视频稀疏常驻 ${(sv / 1e6).toFixed(1)}MB vs 视频整包 ${(dv / 1e6).toFixed(1)}MB；按块取回的页 ${(sparse.stats?.blockResident / 1e6).toFixed(1)}MB`,
  );
  const st = sparse.stats?.videoTotal ?? 0;
  check(
    "视频常驻内存 < 视频 pack 总长 60%",
    st > 0 && sv < st * 0.6,
    sparse.stats ? `视频稀疏常驻 ${(sv / 1e6).toFixed(1)}MB / 视频 pack 总长 ${(st / 1e6).toFixed(1)}MB (${((sv / st) * 100).toFixed(0)}%)；按块取回 ${(sparse.stats.blockResident / 1e6).toFixed(1)}MB；稠密 ${((sparse.stats.denseBytes || 0) / 1e6).toFixed(1)}MB` : "no stats",
  );

  // ---- seek 到远处 GOP：worker 常驻增量远小于整包（GOP 级页） ----
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => { for (const n of await caches.keys()) await caches.delete(n); });
  await page.reload({ waitUntil: "domcontentloaded" });
  await firstFrame(page);
  await page.waitForTimeout(1500);
  const residentTotal = () =>
    page.evaluate(() =>
      window.__xvPackStats
        ? window.__xvPackStats().then((s) => s.resident)
        : Promise.resolve(-1),
    );
  const before = await residentTotal();
  await page.evaluate(() => {
    const c = document.querySelector(".xv-player")?.parentElement?.querySelector("canvas");
    const r = c.getBoundingClientRect();
    c.dispatchEvent(new PointerEvent("pointerdown", { clientX: r.left + r.width * 0.9, clientY: r.top + r.height / 2, bubbles: true }));
  });
  await page.waitForTimeout(2500);
  const after = await residentTotal();
  const seekDelta = after - before;
  check("远端 GOP 常驻增量 < 20MB（GOP 级页，不是整包）", seekDelta > 0 && seekDelta < 20e6, `seek 常驻增量 ${(seekDelta / 1e6).toFixed(2)}MB`);
  await page.close();
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL E1 原型：${failed} 项未通过` : `OK E1 原型全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
