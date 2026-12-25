/** 轨迹图 + 查询面板 e2e（公开样例 /samples/drive：/map/lane_lines 车道线 + 查询表达式过滤）。 */
import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--enable-unsafe-webgpu"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text();
  if (t.includes("element.ref") || t.includes('unique "key" prop') || t.includes("VideoFrame")) return;
  errors.push("C: " + t.slice(0, 140));
});
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(2500);

const openPanel = async (label) => {
  if (!await page.locator('[data-panel-dock]').isVisible()) await page.locator('[data-window-switch="panels"]').click();
  await page.waitForTimeout(200);
  const ok = await page.evaluate((l) => {
    const item = Array.from(document.querySelectorAll(".xv-dock-add")).find((b) => b.textContent === l);
    if (!item) return false;
    item.click();
    return true;
  }, label);
  await page.waitForTimeout(900);
  return ok;
};

// 1) 轨迹图
const t1 = await openPanel("轨迹图");
const traj = await page.evaluate(() => {
  const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
    t.querySelector(":scope > .xv-tile-frame > .xv-panel-kind--trajectory"),
  );
  if (!tile) return { found: false };
  const sel = tile.querySelector("select");
  const opt = Array.from(sel.options).find((o) => o.textContent?.includes("lane_lines"));
  if (opt) { sel.value = opt.value; sel.dispatchEvent(new Event("change", { bubbles: true })); }
  return { found: true, picked: opt?.value ?? null };
});
await page.waitForTimeout(1200);
const trajPx = await page.evaluate(() => {
  const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
    t.querySelector(":scope > .xv-tile-frame > .xv-panel-kind--trajectory"),
  );
  const c = tile?.querySelector("canvas");
  if (!c) return null;
  const ctx = c.getContext("2d");
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  let colored = 0;
  for (let i = 0; i < d.length; i += 400) {
    if (d[i] > 60 || d[i + 1] > 60 || d[i + 2] > 60) colored++;
  }
  return { colored, text: tile.textContent?.match(/(\d+) 点 · (\d+) 框/)?.[0] ?? null };
});
console.log("轨迹图:", JSON.stringify(traj), JSON.stringify(trajPx));

// 2) 查询面板
const t2 = await openPanel("查询");
const query = await page.evaluate(async () => {
  const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
    t.querySelector(".mosaic-window-title")?.textContent === "查询",
  );
  if (!tile) return { found: false };
  const sel = tile.querySelector("select");
  const opt = Array.from(sel.options).find((o) => o.textContent === "/perception/stats");
  if (!opt) return { found: true, noChannel: true };
  sel.value = opt.value;
  sel.dispatchEvent(new Event("change", { bubbles: true }));

  const { loadXvModule } = await import("/src/wasm.ts");
  const { openXvpDirPackage, ensurePack } = await import("/src/loader.ts");
  const g = await loadXvModule();
  const lp = await openXvpDirPackage("/samples/drive", g.XvpPackage);
  for (const p of lp.packPaths) { try { await ensurePack(lp, "/samples/drive", p); } catch {} }
  // 通道 18 = /perception/stats（json，2 Hz × 30 s = 60 条）；表达式按数据过滤：
  // objects_static 恒为 4（生成器里写死）→ == 4 全中、== 99 一条不中
  const all = JSON.parse(lp.pkg.query_messages(18, lp.info.startNs, lp.info.endNs, "", 500));
  const hit = JSON.parse(lp.pkg.query_messages(18, lp.info.startNs, lp.info.endNs, "objects_static == 4", 500));
  const filtered = JSON.parse(lp.pkg.query_messages(18, lp.info.startNs, lp.info.endNs, "objects_static == 99", 500));
  // 通道 8 = /map/lane_lines：数组下标后面还能接字段（entities.0.lines.1.thickness）。
  // 词法器曾把下标后面的小数点吞进数字里（`0.lines` → `0.` + `lines`），这种路径解析不了
  const { startNs: s0, endNs: e0 } = lp.info;
  const q = (f) => JSON.parse(lp.pkg.query_messages(8, s0, e0, f, 500)).matched;
  const laneTotal = JSON.parse(lp.pkg.query_messages(8, s0, e0, "", 500)).total;
  return {
    found: true, all: all.matched, hit: hit.matched, filtered: filtered.matched, total: all.total,
    // 生成器里 4 条车道的 thickness 都是 0.12
    laneTotal, laneAll: q(""), laneHit: q("entities.0.lines.1.thickness == 0.12"), laneMiss: q("entities.0.lines.1.thickness == 0.99"),
    laneZero: q("entities.0.lines.0.thickness == 0.12"), laneCmp: q("entities.0.lines.0.thickness <= entities.0.lines.3.thickness"),
    laneDeep: q("entities.0.lines.2.color.r > 0.5"),
  };
});
console.log("查询:", JSON.stringify(query));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok =
  t1 && traj.found && trajPx && trajPx.colored > 0 &&
  t2 && query.found && !query.noChannel && query.all === 60 && query.hit === 60 && query.filtered === 0 && query.total === 60 &&
  query.laneTotal > 0 && query.laneAll === query.laneTotal && query.laneHit === query.laneTotal && query.laneMiss === 0 &&
  query.laneZero === query.laneTotal && query.laneCmp === query.laneTotal && query.laneDeep === query.laneTotal &&
  errors.length === 0;
console.log(ok ? "OK 轨迹图 + 查询面板通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
