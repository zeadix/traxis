/**
 * 分割线拖拽全量回归（自研 Dock 引擎）：对布局里的**每一根**未锁定分割线，从干净布局出发
 * 跑多条真实鼠标轨迹，逐步采样边界位置，断言：
 *  - 同一层内手柄矩形两两不相交，每根手柄中心命中的就是它自己（交点处不会抓到另一条线）；
 *    内层手柄伸到宿主边缘时与外层线有少量重叠——那里命中的必须是外层线（线画在那儿且在上层）；
 *  - 沿轴拖动的**每一步**边界都贴着指针（±3px）；超出可动范围时精确停在「最小宽度」夹紧处
 *    （期望位置由手柄自带的几何 + 保存的权重算出，不是写死的常数）；
 *  - 垂直于轴的大幅位移不影响这条线（抓到的线方向正确）；
 *  - 只动被拖的那一个 split；原位往返（位移 0）→ 所有权重完全不变；面板 id 集合守恒。
 * 两套布局各跑一遍：/samples/drive 的默认规则布局加右侧配置窗（内层 7 根 + 外层 2 根可拖，
 * 6 条轨迹），以及用户自己摆出来的形状（四子节点一行 + 页签组参与分割 + 三层嵌套，4 条轨迹）。
 *
 * 回归背景（用户多次报告「一拖就突然变成很大的宽度 / 高度」）：
 *  1. resizeSplit 的参数曾是「第 index 个孩子自身的宽度」，调用方传的却是「边界的累计位置」——
 *     第 2 根及以后的分割线只要触发一次 move（哪怕位移 0）就跳成极端（62.67% / 4%）。
 *     上一版用例只测了第一根线（两者恰好相等）且只看终点位移，没覆盖到。
 *  2. 竖线手柄与横线手柄在交点处矩形重叠，按下会抓到另一条线。
 *  3. 拖出去再拖回起点：曾拿「按下时的树」判断有没有变化，回到起点时反而跳过更新，
 *     界面停在上一步的位置（权重留下 1px 残差）。
 *
 * 用法：node e2e/dock-resize.mjs        （APP_URL=http://localhost:4173 可直接打到生产预览构建）
 */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE = process.env.APP_URL || "http://localhost:5183";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const VIEW = { w: 1600, h: 950 };
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
page.on("console", (m) => { if (m.type() === "error") errors.push("C: " + m.text().slice(0, 160)); });

const KEY = "xv-layout:/samples/drive";
// Seed only on the next full navigation. Late autosaves from the previous
// workspace must not overwrite a fixture that has not been read yet.
await page.addInitScript(key=>{
  const next=sessionStorage.getItem("dock-next-layout");
  if(next){
    sessionStorage.removeItem("dock-next-layout");
    localStorage.setItem(key,next);
  }
},KEY);
const ready = async () => {
  // The drive fixture's lazy device suggestion reduces the workspace height.
  // Wait for it and for ResizeObserver to fit the timeline before sampling
  // pointer positions. A track count alone can precede both updates.
  await page.waitForFunction(() => {
    if (!document.body.innerText.includes("视频轨") ||
        !document.querySelector("[data-device-suggestion]")?.offsetHeight ||
        !document.querySelector(".xv-scene-canvas")?.offsetHeight) return false;
    const tile = document.querySelector('[data-dock-leaf="timeline"].xv-fixed-height-tile');
    const root = tile?.closest(".mosaic-root");
    const frame = tile?.querySelector(".xv-tile-frame");
    const title = tile?.querySelector(".mosaic-window-toolbar");
    const content = tile?.querySelector("[data-fixed-height-content]");
    if (!root || !frame || !title || !content?.querySelector("canvas.xv-timeline")?.offsetHeight) return false;
    const bottom = tile.getBoundingClientRect().bottom + parseFloat(getComputedStyle(tile).marginBottom);
    return content.offsetHeight + title.offsetHeight === frame.offsetHeight &&
      Math.abs(root.getBoundingClientRect().bottom - bottom) < 1;
  });
};
const load = async (url) => { await page.goto(url, { waitUntil: "domcontentloaded" }); await ready(); };
const reload = async () => { await page.reload({ waitUntil: "domcontentloaded" }); await ready(); };

/** 当前基准布局（reset 的恢复目标）：一律以页面落定后的内容为准。 */
let BASE_LAYOUT = null;
const capture = async () => {
  BASE_LAYOUT = await page.evaluate((k) => localStorage.getItem(k), KEY);
  assert.ok(BASE_LAYOUT, "布局应已持久化");
};
/** 换一套内层布局：写入 → reload → 以应用落定后的结果为基准。 */
const adoptLayout = async (innerTree) => {
  await page.evaluate(([k, tree]) => {
    const cur = JSON.parse(localStorage.getItem(k));
    cur.inner.tree = tree;
    sessionStorage.setItem("dock-next-layout", JSON.stringify(cur));
  }, [KEY, innerTree]);
  // &layout=default 每次加载都会强制重建默认布局，会覆盖刚写入的树；
  // 自定义形状必须用普通 URL 走「已保存布局」的加载路径
  await load(`${BASE}/?pkg=/samples/drive&theme=dark`);
  await capture();
};

await load(`${BASE}/?pkg=/samples/drive&theme=dark&layout=default`);
await page.evaluate(() => localStorage.clear());
await reload(); // 让应用生成默认布局
await page.waitForTimeout(1500); // 首次加载：等固定高度量测等异步初始化落定
await capture();

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`); };

const nameOf = (h) => `${h.layer}${h.path}:${h.idx}`;

/** 枚举全部手柄：层 / 路径 / 下标 / 方向 / 是否锁定 / 矩形 / 自带的几何，并做命中与相交检测。 */
const probeHandles = () => page.evaluate(() => {
  const layerOf = (el) => (el.closest(".xv-mosaic--inner") ? "inner" : "outer");
  const els = Array.from(document.querySelectorAll(".mosaic-split"));
  const items = els.map((el) => {
    const r = el.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    const hit = document.elementFromPoint(cx, cy)?.closest(".mosaic-split");
    const dir = el.dataset.splitDir;
    // 手柄绝对定位的容器（padding box）就是百分比换算的基准
    const parent = el.offsetParent;
    return {
      layer: layerOf(el),
      path: el.dataset.splitPath,
      idx: el.dataset.splitIndex,
      dir,
      locked: el.classList.contains("xv-height-locked"),
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
      center: { x: cx, y: cy },
      boundaryAbs: Number(el.dataset.boundaryAbs),
      regionStart: Number(el.dataset.regionStart),
      regionSpan: Number(el.dataset.regionSpan),
      hostLen: dir === "row" ? parent.clientWidth : parent.clientHeight,
      selfHit: !!hit && hit === el,
    };
  });
  const overlaps = [];
  const cross = [];
  for (let a = 0; a < items.length; a++) for (let b = a + 1; b < items.length; b++) {
    const p = items[a].rect, q = items[b].rect;
    const w = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
    const h = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
    if (w <= 0.5 || h <= 0.5) continue;
    if (items[a].layer === items[b].layer) { overlaps.push([items[a], items[b]].map((t) => `${t.layer}${t.path}:${t.idx}`)); continue; }
    // 跨层重叠：内层手柄的端点伸到内层宿主边缘 = 外层磁贴的边，外层线正好画在那里
    const inner = items[a].layer === "inner" ? items[a] : items[b];
    const outer = inner === items[a] ? items[b] : items[a];
    const hit = document.elementFromPoint(Math.max(p.x, q.x) + w / 2, Math.max(p.y, q.y) + h / 2)?.closest(".mosaic-split");
    cross.push({ inner: `${inner.path}:${inner.idx}`, outer: `${outer.path}:${outer.idx}`, outerLocked: outer.locked, hit: hit ? `${hit.dataset.splitPath}:${hit.dataset.splitIndex}` : null });
  }
  return { items, overlaps, cross };
});

/** 拖拽进行中读取某根手柄当前的边界位置（像素，沿轴，相对宿主）。 */
const readBoundary = (h) => page.evaluate((h) => {
  const el = Array.from(document.querySelectorAll(".mosaic-split")).find((n) =>
    n.dataset.splitPath === h.path && n.dataset.splitIndex === h.idx && (n.closest(".xv-mosaic--inner") ? "inner" : "outer") === h.layer);
  if (!el) return null;
  const dir = el.dataset.splitDir;
  const hostLen = dir === "row" ? el.offsetParent.clientWidth : el.offsetParent.clientHeight;
  return Number(el.dataset.boundaryAbs) * hostLen;
}, h);

/** 全部 split 的权重（显式或均分），按路径索引；skip 里的 split 不参与比较（如固定高度适配管辖的 split）。 */
const splitsOf = (tree, skip = []) => {
  const out = {};
  const walk = (n, path) => {
    if (!n || typeof n !== "string" && n.type === "tabs") return;
    if (typeof n !== "string") {
      const nChildren = n.children.length;
      const key = JSON.stringify(path);
      if (!skip.includes(key)) out[key] = (n.splitPercentages ?? Array.from({ length: nChildren }, () => 100 / nChildren)).map((w) => +w.toFixed(2));
      n.children.forEach((c, i) => walk(c, [...path, i]));
    }
  };
  walk(tree, []);
  return out;
};
/** 叶子 id（含 tabs 内的页签）集合——拖分割线绝不能丢面板。 */
const leavesOf = (tree) => {
  const out = [];
  const walk = (n) => {
    if (!n) return;
    if (typeof n === "string") { out.push(n); return; }
    if (n.type === "tabs") { out.push(...n.tabs); return; }
    n.children.forEach(walk);
  };
  walk(tree);
  return out.sort().join(",");
};
const readLayer = (h) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY).then((l) => (h.layer === "inner" ? l.inner.tree : l.outerTree));
const find = (items, h) => items.find((x) => x.layer === h.layer && x.path === h.path && x.idx === h.idx);

/** 从干净布局出发（写回基准 → reload，并校验页面确实恢复了基准）。 */
async function reset() {
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.evaluate(base => sessionStorage.setItem("dock-next-layout",base), BASE_LAYOUT);
    await reload();
    const cur = await probeHandles();
    const base = JSON.parse(BASE_LAYOUT);
    const inner = await readLayer({ layer: "inner" });
    const outer = await readLayer({ layer: "outer" });
    if (JSON.stringify(splitsOf(inner)) === JSON.stringify(splitsOf(base.inner.tree))
      && JSON.stringify(splitsOf(outer)) === JSON.stringify(splitsOf(base.outerTree))) return cur.items;
  }
  throw new Error("布局未能恢复到基准");
}

const TOL = 3;
/** 这条边界在「最小宽度」约束下的可动范围（像素）。 */
function boundsOf(h, weights) {
  const w = weights ?? Array.from({ length: 3 }, () => 100 / 3);
  const index = Number(h.idx);
  const before = w.slice(0, index).reduce((a, b) => a + b, 0);
  const after = w.slice(index + 2).reduce((a, b) => a + b, 0);
  const min = 4; // 与 tree.ts 的 MIN_SPLIT_PERCENT 一致
  return [h.regionStart * h.hostLen + (before + min) / 100 * h.regionSpan * h.hostLen, h.regionStart * h.hostLen + (100 - after - min) / 100 * h.regionSpan * h.hostLen];
}

/**
 * 从干净布局出发，在手柄上按下并逐步移动，每一步都采样边界位置。
 * moves: [dx, dy, steps][]，坐标相对按下点；返回每步的 { expected, actual, clamped } 与前后的树。
 */
async function drag(h, moves, { press = [0, 0] } = {}) {
  const items = await reset();
  const cur = find(items, h);
  assert.ok(cur, `手柄应存在：${nameOf(h)}`);
  // 固定高度适配管辖的 split（带锁定线的那个）权重由像素重算，不属于「用户权重」，不参与比较
  const skip = items.filter((x) => x.locked && x.layer === h.layer).map((x) => x.path);
  const treeBefore = await readLayer(h);
  const before = splitsOf(treeBefore, skip);
  const leavesBefore = leavesOf(treeBefore);
  const start0 = cur.boundaryAbs * cur.hostLen;
  const [lo, hi] = boundsOf(cur, before[h.path]);
  // 鼠标事件坐标是整数：按下点与目标点都截断，期望位移按截断后的实际指针位移算
  const sx = Math.trunc(cur.center.x + press[0]);
  const sy = Math.trunc(cur.center.y + press[1]);
  const samples = [];
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (const [dx, dy, steps] of moves) {
    for (let k = 1; k <= steps; k++) {
      // 目标点夹在视口内（外层靠右的线大幅右拖会出视口）
      const tx = Math.min(Math.max(sx + Math.round(dx * k / steps), 1), VIEW.w - 1);
      const ty = Math.min(Math.max(sy + Math.round(dy * k / steps), 1), VIEW.h - 1);
      await page.mouse.move(tx, ty);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
      const delta = h.dir === "row" ? tx - sx : ty - sy;
      const expected = Math.min(Math.max(start0 + delta, lo), hi);
      samples.push({ expected, actual: await readBoundary(cur), clamped: Math.abs(expected - (start0 + delta)) > 0.01 });
    }
  }
  await page.mouse.up();
  await page.waitForTimeout(150); // 变更即保存：等最后一帧渲染 + effect 落盘
  const treeAfter = await readLayer(h);
  return { before, after: splitsOf(treeAfter, skip), leavesBefore, leavesAfter: leavesOf(treeAfter), samples };
}

const along = (ax, d, steps = 6) => [ax ? d : 0, ax ? 0 : d, steps];
const TRAJECTORIES = (h) => {
  const ax = h.dir === "row";
  return [
    ["沿轴 +40", [along(ax, 40)], 40],
    ["沿轴 -70", [along(ax, -70)], -70],
    ["沿轴大幅 +300（越过相邻线 / 夹到最小宽）", [along(ax, 300)], 300],
    ["沿轴大幅 -300", [along(ax, -300)], -300],
    ["垂直方向大幅位移", [[ax ? 0 : 160, ax ? 160 : 0, 6], [ax ? 0 : 160, ax ? 160 : 0, 1]], 0],
    ["原位往返（位移 0）", [[ax ? 1 : 0, ax ? 0 : 1, 1], [0, 0, 1]], 0],
  ];
};

/** 几何：同层手柄两两不相交 + 中心命中自身 + 跨层重叠处外层线优先。 */
async function geometryChecks(tag, { crossRequired }) {
  const items = await reset();
  const { overlaps, cross } = await probeHandles();
  check(`[${tag}] 同一层内手柄两两不相交（交点处不会抓错线）`, overlaps.length === 0, `${items.length} 根手柄；相交：${JSON.stringify(overlaps.slice(0, 6))}`);
  const draggable = items.filter((h) => !h.locked);
  const badHit = draggable.filter((h) => !h.selfHit).map(nameOf);
  check(`[${tag}] 每根未锁定手柄的中心命中的就是它自己`, badHit.length === 0, `${draggable.length} 根可拖；命中异常：${JSON.stringify(badHit)}`);
  const wrongLayer = cross.filter((c) => !c.outerLocked && c.hit !== c.outer);
  check(`[${tag}] 内层手柄与外层线重叠处命中的是外层线`, (!crossRequired || cross.length > 0) && wrongLayer.length === 0,
    `${cross.length} 处跨层重叠；异常：${JSON.stringify(wrongLayer.slice(0, 4))}`);
}

/** 对一组手柄各跑若干轨迹：逐步跟手 / 只动自己 / 位移 0 不变 / 叶子守恒。 */
async function dragChecks(tag, items, trajectories) {
  let okSteps = 0, allSteps = 0, clamped = 0;
  const off = [], othersMoved = [], zeroChanged = [], lostLeaves = [];
  for (const h of items) {
    for (const [traj, moves, expect] of trajectories(h)) {
      const { before, after, leavesBefore, leavesAfter, samples } = await drag(h, moves);
      for (const s of samples) {
        allSteps++;
        if (s.actual === null) { off.push(`${nameOf(h)} ${traj}：拖拽中手柄消失`); continue; }
        if (s.clamped) clamped++;
        if (Math.abs(s.actual - s.expected) <= TOL) okSteps++;
        else off.push(`${nameOf(h)} ${traj}：边界 ${s.actual.toFixed(1)}px，应在 ${s.expected.toFixed(1)}px`);
      }
      const touched = Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]));
      const foreign = touched.filter((k) => k !== h.path);
      if (foreign.length) othersMoved.push(`${nameOf(h)} ${traj} 牵动 ${foreign.join(",")}`);
      if (expect === 0 && touched.length) zeroChanged.push(`${nameOf(h)} ${traj} → ${JSON.stringify(after[h.path])}`);
      if (leavesAfter !== leavesBefore) lostLeaves.push(`${nameOf(h)} ${traj}`);
    }
  }
  const n = trajectories({ dir: "row" }).length;
  check(`[${tag}] 每根分割线沿轴拖动 → 每一步边界都贴着指针（±${TOL}px；${items.length} 根 × ${n} 条轨迹）`, off.length === 0,
    `${okSteps}/${allSteps} 步贴合，其中 ${clamped} 步停在最小宽夹紧处` + (off.length ? `；偏差：${off.slice(0, 6).join(" | ")}` : ""));
  check(`[${tag}] 只动被拖的那一个 split，其它分割权重不变`, othersMoved.length === 0, othersMoved.slice(0, 5).join(" | ") || `${items.length * n} 次拖拽`);
  check(`[${tag}] 位移 0（原位往返 / 垂直方向大幅位移）→ 权重完全不变`, zeroChanged.length === 0, zeroChanged.slice(0, 5).join(" | "));
  check(`[${tag}] 拖分割线不丢面板（叶子 id 集合守恒）`, lostLeaves.length === 0, lostLeaves.slice(0, 5).join(" | "));
}

// ---- 默认规则布局（&layout=default）----
await geometryChecks("demo", { crossRequired: true });
// The default desk now stacks its utilities in one left tab group. Also
// exercise both movable outer dividers with a separate right configuration pane.
const outer = (await probeHandles()).items.filter(h => h.layer === "outer");
assert.equal(outer.filter(h => h.locked).length, 1, "时间轴应锁定高度");
assert.equal(outer.filter(h => !h.locked).length, 1, "默认布局左侧工具组共享一根分割线");
const threeColumns = JSON.parse(BASE_LAYOUT);
const row = threeColumns.outerTree.children[0];
assert.equal(row.direction, "row");
row.children.push("settings");
row.splitPercentages = [21, 58, 21];
await page.evaluate(layout => sessionStorage.setItem("dock-next-layout", JSON.stringify(layout)), threeColumns);
await load(`${BASE}/?pkg=/samples/drive&theme=dark`);
await capture();
await geometryChecks("三栏", { crossRequired: true });
const draggable = (await probeHandles()).items.filter((h) => !h.locked);
assert.equal(draggable.filter((h) => h.layer === "inner").length, 7, "默认布局内层应有 7 根可拖分割线（2×2 相机 3 根 + 3D/右列 1 根 + Plot 行 1 根 + Raw/图像 1 根 + 顶列 1 根）");
assert.equal(draggable.filter((h) => h.layer === "outer").length, 2, "三栏布局外层应有 2 根可拖分割线（时间轴那根被固定高度锁定）");
await dragChecks("demo", draggable, TRAJECTORIES);

// ---- 快速往返不漂移；抓在手柄边缘（非中心）同样跟手（取第一根与第二根线） ----
{
  const items = (await probeHandles()).items.filter((h) => !h.locked && h.layer === "inner");
  for (const h of [items[0], items[1]]) {
    const ax = h.dir === "row";
    const { samples } = await drag(h, [[ax ? 150 : 0, ax ? 0 : 150, 2], [ax ? -150 : 0, ax ? 0 : -150, 2], [ax ? 35 : 0, ax ? 0 : 35, 2]]);
    const last = samples[samples.length - 1];
    check(`快速往返后停在 +35（${h.path}:${h.idx}）`, Math.abs(last.actual - last.expected) <= TOL, `边界 ${last.actual?.toFixed(1)}px，应在 ${last.expected.toFixed(1)}px`);
    const edge = await drag(h, [[ax ? 35 : 0, ax ? 0 : 35, 4]], { press: [4, 4] });
    check(`抓在手柄边缘（偏离中心 4px）拖 35px → 边界移动 35px（${h.path}:${h.idx}）`, edge.samples.every((s) => s.actual !== null && Math.abs(s.actual - s.expected) <= TOL));
  }
}

// ---- 漏收 pointerup（拖拽中切窗 / 被系统弹窗打断）：之后不按键移动，分割线不再跟着走 ----
{
  const items = await reset();
  const h = items.find((x) => !x.locked && x.layer === "inner" && x.dir === "row");
  await page.evaluate(() => { window.__xvPid = -1; window.addEventListener("pointerdown", (e) => { window.__xvPid = e.pointerId; }, true); });
  const sx = Math.trunc(h.center.x), sy = Math.trunc(h.center.y);
  const start0 = h.boundaryAbs * h.hostLen;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + 40, sy, { steps: 4 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  const at40 = await readBoundary(h);
  // 模拟漏收 pointerup：同一指针、已无按键的 move
  await page.evaluate(([x, y]) => window.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, pointerId: window.__xvPid, pointerType: "mouse", buttons: 0, bubbles: true })), [sx + 40, sy]);
  // 鼠标物理上仍按着：继续移动，边界不应再变化
  await page.mouse.move(sx + 120, sy, { steps: 4 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  const at120 = await readBoundary(h);
  const stuck = await page.evaluate(() => document.body.classList.contains("xv-dock-resizing") || document.body.classList.contains("xv-dock-resize-ew"));
  await page.mouse.up();
  check("漏收松手事件后分割线不再跟着指针走（调宽会话已结束）",
    Math.abs(at40 - (start0 + 40)) <= TOL && Math.abs(at120 - at40) <= 0.5 && !stuck,
    `+40 后 ${(at40 - start0).toFixed(1)}px，继续 +80 后 ${(at120 - start0).toFixed(1)}px；body 残留调宽类：${stuck}`);
}

// ---- 用户自己摆出来的形状：四子节点一行 + 页签组参与分割 + 三层嵌套 ----
// （公开样例只有 8 个面板窗口，第三层嵌套靠 Raw/图像行下的 [image-4, scene3d-1] 列实现）
await adoptLayout({
  type: "split", direction: "column", splitPercentages: [65, 35],
  children: [
    { type: "split", direction: "row", splitPercentages: [30, 30, 20, 20], children: ["video-0", "video-1", "video-2", "video-3"] },
    { type: "split", direction: "row", splitPercentages: [45, 55], children: [
      { type: "tabs", tabs: ["plot-2", "raw-3"], activeTabIndex: 0 },
      { type: "split", direction: "column", splitPercentages: [40, 60], children: ["image-4", "scene3d-1"] },
    ] },
  ],
});
await geometryChecks("自定义布局", { crossRequired: false });
const custom = (await probeHandles()).items.filter((h) => !h.locked && h.layer === "inner");
assert.equal(custom.length, 6, "自定义布局内层应有 6 根可拖分割线（四子节点 3 根 + 页签组旁 1 根 + 嵌套 1 根 + 顶列 1 根）");
await dragChecks("自定义布局", custom, (h) => {
  const ax = h.dir === "row";
  return [
    ["沿轴大幅 +300（越过相邻线 / 夹到最小宽）", [along(ax, 300)], 300],
    ["沿轴大幅 -300", [along(ax, -300)], -300],
    ["垂直方向大幅位移", [[ax ? 0 : 160, ax ? 160 : 0, 6], [ax ? 0 : 160, ax ? 160 : 0, 1]], 0],
    ["原位往返（位移 0）", [[ax ? 1 : 0, ax ? 0 : 1, 1], [0, 0, 1]], 0],
  ];
});

check("无页面错误", errors.length === 0, errors.slice(0, 3).join(" | "));
const ok = results.every(Boolean);
console.log(ok ? `OK 分割线拖拽全量回归通过（${results.length} 项）` : `FAIL（${results.filter((r) => !r).length} 项未过）`);
await browser.close();
process.exit(ok ? 0 : 1);
