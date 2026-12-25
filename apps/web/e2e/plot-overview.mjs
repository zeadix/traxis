/**
 * Plot 的抽块概览：窗口里的块又多又大时，曲线只读均匀抽取的一部分块（虚线 + 标注「抽样 K/N 块」），
 * 打开包不再整轨下载；「加载全部」按需取回整段（断点续算，窗口比内存预算大也取得完）。
 *
 * 断言（worker 取数与主线程取数各跑一遍）：
 *  - 整段可见时标注的块数与按窗口数据量算出来的一致（块的平均大小定抽几块：总量不超过约 8MB，4–16 块）；
 *  - 这条轨只读了抽出来的块（远小于整个 pack）——相隔远的区间没有被并成一整段；
 *  - 「加载全部」：标注消失、点数多于抽样、整条轨读完；
 *  - 没有页面错误。
 *
 * 样本：/samples/drive（本机；不在时跳过）。用只含 Plot 面板的布局打开——这条轨就只有 Plot 在读，
 * 传输量才归得到它头上。抽块通道用 /sensors/cameras/front/image_color（id 38）：公开样例里唯一
 * 触发抽块的通道——独占一条轨（30 块、每块约 8.5KB → 算式抽 16 块 < 30）；其余轨都只有 16 块
 * （midrate 4.08MB 均摊每块 255KB，抽块算式给 k=16，不小于块数 → 不抽）。
 * 注意公开样例的 pack 都不足一页（256KB）：抽样读任何一块都会拉进整页，「只读抽出的块」改为断言
 * 传输不超出「抽块算式的上限」且不牵连别的 pack（≤ 本 pack + 一页）。
 */
import { chromium } from "playwright";
import { existsSync, statSync } from "node:fs";

const BASE = process.env.APP_URL || "http://localhost:5183";
const PKG = "/samples/drive";
const PAGE_BYTES = 256 * 1024;

if (!existsSync(`public${PKG}/index.bin`)) {
  console.log(`SKIP Plot 抽块概览：样例 ${PKG} 不在本机`);
  process.exit(0);
}

const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};
const waitOpened = (page) => page.waitForFunction(() => document.body.innerText.includes("轨道"), null, { timeout: 120_000 });
const plotState = (page) =>
  page.evaluate(() => {
    const c = document.querySelector('canvas[data-plot="1"]');
    return { sampled: c?.dataset.plotSampled ?? null, count: c?.closest(".xv-plot")?.querySelector("[data-plot-count]")?.dataset.plotCount ?? "" };
  });
/** 抽几块：与 PlotPanel 的 overviewBlocks 同一个算式 */
const overviewBlocks = ({ blocks, bytes }) => {
  if (blocks < 2) return 0;
  const avg = Math.max(1, bytes / blocks);
  const k = Math.min(16, Math.max(4, Math.floor((8 * 1024 * 1024) / avg)));
  return blocks > k ? k : 0;
};

try {
  // ---- 先拿默认布局，裁成只含 Plot 面板 ----
  const first = await browser.newContext({ viewport: { width: 1600, height: 950 } });
  const p0 = await first.newPage();
  await p0.goto(`${BASE}/?pkg=${PKG}&theme=dark`, { waitUntil: "domcontentloaded" });
  await waitOpened(p0);
  await p0.waitForTimeout(1500);
  const harvested = await p0.evaluate((k) => {
    const layout = JSON.parse(localStorage.getItem(`xv-layout:${k}`));
    const id = Object.entries(layout.inner.windows).find(([, w]) => w.type === "plot")?.[0];
    if (!id) return null;
    layout.inner = { ...layout.inner, windows: { [id]: layout.inner.windows[id] }, tree: id };
    // 曲线绑定换成 /sensors/cameras/front/image_color（id 38）：公开样例里唯一触发抽块的通道
    layout.inner.windows[id].settings = { series: [{ channelId: 38, path: "height", filter: "" }] };
    return layout;
  }, PKG);
  await first.close();
  check("样例的默认布局里有 Plot 面板", !!harvested);

  if (harvested) {
    const b64 = Buffer.from(JSON.stringify(harvested)).toString("base64url");
    /** 跑一遍：extraQuery 区分 worker 取数 / 主线程取数（?worker=0） */
    const run = async (label, extraQuery) => {
      const context = await browser.newContext({ viewport: { width: 1600, height: 950 } });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
      const bytes = new Map();
      page.on("response", async (r) => {
        if (r.request().method() !== "GET" || !new URL(r.url()).pathname.startsWith(`${PKG}/tracks/`)) return;
        let len = Number(r.headers()["content-length"]);
        if (!Number.isFinite(len)) {
          try {
            len = (await r.body()).length;
          } catch {
            return;
          }
        }
        const path = new URL(r.url()).pathname;
        bytes.set(path, (bytes.get(path) ?? 0) + len);
      });
      await page.goto(`${BASE}/?pkg=${PKG}&theme=dark&layout=${b64}${extraQuery}`, { waitUntil: "domcontentloaded" });
      await waitOpened(page);
      // 布局是异步到的：等 Plot 面板挂上、曲线画出来
      await page
        .waitForFunction(() => Number(document.querySelector('canvas[data-plot="1"]')?.closest(".xv-plot")?.querySelector("[data-plot-count]")?.dataset.plotCount) > 0, null, { timeout: 60_000 })
        .catch(() => {});
      await page.waitForTimeout(2500);
      const info = await page.evaluate((pkgUrl) => {
        const pkg = window.__xvPkg.__xvRealPkg ?? window.__xvPkg;
        // 布局就在地址栏里（?layout=，base64url）
        const raw = atob(new URL(location.href).searchParams.get("layout").replace(/-/g, "+").replace(/_/g, "/"));
        const layout = JSON.parse(new TextDecoder().decode(Uint8Array.from(raw, (c) => c.charCodeAt(0))));
        const plot = Object.values(layout.inner.windows).find((w) => w.type === "plot");
        const s = plot?.settings?.series?.[0];
        if (!s) return null;
        const [packPath] = JSON.parse(pkg.pack_paths_for_channels(Uint16Array.from([s.channelId])));
        return {
          channelId: s.channelId,
          packPath,
          stats: JSON.parse(pkg.channel_window_stats_json(s.channelId, pkg.start_time_ns(), pkg.end_time_ns())),
          plots: document.querySelectorAll('canvas[data-plot="1"]').length,
          titles: [...document.querySelectorAll(".mosaic-window-title")].map((n) => n.textContent),
        };
      }, PKG);
      check(`[${label}] 只含 Plot 的布局生效（只有一个 Plot、曲线已画）`, !!info && info.plots === 1, info ? info.titles.join(" | ") : "读不到布局");
      if (!info) {
        await context.close();
        return;
      }
      const pack = `${PKG}/${info.packPath}`;
      const packSize = statSync(`public${pack}`).size;
      const k = overviewBlocks(info.stats);
      const s0 = await plotState(page);
      check(
        `[${label}] 整段可见：块又多又大 → 抽块概览，抽几块与算式一致`,
        k > 0 && s0.sampled === `${k}/${info.stats.blocks}`,
        `标注 ${s0.sampled}，窗口 ${info.stats.blocks} 块 / ${(info.stats.bytes / 1e6).toFixed(1)}MB → 应抽 ${k} 块，count ${s0.count}`,
      );
      // 抽样块经 256KB 页读取：公开样例的 pack 都不足一页，读任何一块都会拉进整页，
      // 所以这里断言「只动了自己的 pack」：传输（所有 /tracks/ 请求之和，只应有本 pack）
      // 不超过抽块算式上限、也不超过整包 + 一页（若把 midrate 4.08MB 那条轨也拖下来，立刻超限）
      const got = [...bytes.values()].reduce((a, b) => a + b, 0);
      const bound = k * (info.stats.bytes / info.stats.blocks + PAGE_BYTES);
      check(
        `[${label}] 这条轨只读了抽出来的块（不牵连别的 pack）`,
        got > 0 && got <= bound && got <= packSize + PAGE_BYTES,
        `传输 ${(got / 1e6).toFixed(2)}MB，上限 ${(bound / 1e6).toFixed(2)}MB，pack ${(packSize / 1e6).toFixed(1)}MB`,
      );

      // ---- 「加载全部」：整条轨读完，标注消失、点数多于抽样 ----
      const loadAll = page.getByRole("button", { name: "加载全部", exact: true });
      const button = await loadAll.elementHandle();
      await loadAll.click();
      await page
        .waitForFunction(
          (min) => {
            const c = document.querySelector('canvas[data-plot="1"]');
            const n = Number(c?.closest(".xv-plot")?.querySelector("[data-plot-count]")?.dataset.plotCount ?? 0);
            return c?.dataset.plotSampled === "" && n > min;
          },
          Number(s0.count),
          { timeout: 180_000 },
        )
        .catch(() => {});
      const s1 = await plotState(page);
      check(`[${label}] 加载后保留原按钮并禁用`, await button.evaluate(el => el.isConnected && el.disabled));
      const gotAll = bytes.get(pack) ?? 0;
      check(`[${label}] 「加载全部」后是完整曲线：标注消失、点数多于抽样`, s1.sampled === "" && Number(s1.count) > Number(s0.count), `标注「${s1.sampled}」，count ${s0.count} → ${s1.count}`);
      // 取完不多读：整条轨读了一遍上下（抽样读过的页不重复下载）
      check(`[${label}] 加载全部 = 这条轨整个读了一遍上下`, gotAll >= packSize * 0.9 && gotAll <= packSize * 1.3, `传输 ${(gotAll / 1e6).toFixed(2)}MB，pack ${(packSize / 1e6).toFixed(1)}MB`);
      check(`[${label}] 无页面错误`, errors.length === 0, errors.slice(0, 2).join(" | "));
      await context.close();
    };
    await run("worker", "");
    await run("主线程", "&worker=0");
  }
} catch (e) {
  check("用例自身执行出错", false, String(e).slice(0, 240));
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL Plot 抽块概览：${failed} 项未通过` : `OK Plot 抽块概览全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
