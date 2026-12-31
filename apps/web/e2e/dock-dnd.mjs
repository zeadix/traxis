/**
 * 停靠引擎综合回归（自研 Dock 引擎，用户点名的三大能力逐条验收）：
 *  1. 拖到标题栏 / 内容中心 → 合并为同窗多 Tab（含 Tab 插入指示线与组内重排）；
 *  2. 单个 Tab 直接拖出到另一面板标题栏 / 空白处 → 拆出独立；
 *  3. 虚线预览 = 拖拽时刻的真实落点几何；全程面板集合守恒（零消失）；
 *  4. Escape 取消零副作用；外部拖拽（左侧面板库）同样有精确预览并落到预览位置。
 *
 * 跑在 /samples/drive 的默认规则布局上（&layout=default，2×2 相机等独立窗格、没有预置页签组）；
 * 「Raw」即 Raw · events（raw-3）。
 */
import { showSidebar } from "./lib/sidebar.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
page.on("console", (m) => { if (m.type() === "error") errors.push("C: " + m.text().slice(0, 160)); });

await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark&layout=default", { waitUntil: "domcontentloaded" });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(2000);

const leafTiles = page.locator(".mosaic-tile").filter({ hasNot: page.locator(".mosaic-tile") });
const tileByTitle = (text) => leafTiles.filter({ has: page.locator(`.mosaic-window-title:has-text("${text}")`) }).first();
const idUnion = () =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-dock-leaf]")].map((e) => e.getAttribute("data-dock-leaf"))
      .concat([...document.querySelectorAll("[data-dock-tab-id]")].map((e) => e.getAttribute("data-dock-tab-id")))
      .sort()
      .join(","),
  );
const innerTabs = () =>
  page.evaluate(() => [...document.querySelectorAll("[data-xv-workspace] .mosaic-tab-button")].map((b) => ({
    id: b.getAttribute("data-dock-tab-id"),
    active: b.classList.contains("-active"),
  })));
const innerTree = () => page.evaluate(() => localStorage.getItem("xv-layout:/samples/drive"));
const previewInfo = () =>
  page.evaluate(() => {
    const el = document.querySelector("[data-dock-preview]");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { intent: el.getAttribute("data-dock-intent"), pos: el.getAttribute("data-dock-position"), x: r.x, y: r.y, w: r.width, h: r.height };
  });
const titleLoc = (text) => tileByTitle(text).locator(".mosaic-window-toolbar .mosaic-window-title");
const tabBtn = (text) => page.locator("[data-xv-workspace] .mosaic-tab-button").filter({ hasText: text }).first();

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`); };

// ---- ① 标题栏合并：camera 1 拖到 camera 0 标题栏 → 新 Tab 组，激活新 Tab ----
const ids0 = await idUnion();
{
  const d = await tileByTitle("相机 0").boundingBox();
  const s = await titleLoc("相机 1").boundingBox();
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(d.x + d.width * 0.4, d.y + 10, { steps: 8 });
  await page.waitForTimeout(150);
  const pv = await previewInfo();
  check("① 标题栏预览=合并为标签页", pv?.intent === "tab-merge" && pv?.pos === "center", JSON.stringify(pv));
  await page.mouse.up();
  await page.waitForTimeout(500);
  // 预览 = 合并后窗口的实际矩形。camera 1 并入 camera 0 后它原来的位置空出来，合并窗口
  // 在行内重新配平成一半行宽——预览按结果矩形显示，而不是目标「当前」的矩形
  const mergedBox = await page.locator("[data-xv-workspace] .mosaic-tabs-container").first().boundingBox();
  const near = (a, b, tol) => !!a && !!b && ["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) <= tol);
  check("① 预览 = 合并后窗口的实际矩形", near(pv && { x: pv.x, y: pv.y, width: pv.w, height: pv.h }, mergedBox, 3),
    JSON.stringify({ preview: pv && [pv.x, pv.y, pv.w, pv.h].map(Math.round), merged: mergedBox && [mergedBox.x, mergedBox.y, mergedBox.width, mergedBox.height].map(Math.round) }));
  const tabs = await innerTabs();
  check("① 合并为 [camera 0, camera 1] 且激活新 Tab",
    tabs.length === 2 && tabs[0]?.id === "video-0" && tabs[1]?.id === "video-1" && tabs[1]?.active === true,
    JSON.stringify(tabs));
}
const ids1 = await idUnion();
check("① 面板守恒", ids0 === ids1);

// ---- ② Tab 插入指示线 + 组内重排：把 camera 1 拖回 Tab 栏最左 ----
{
  const bar = await page.locator("[data-xv-workspace] .mosaic-tab-bar").boundingBox();
  const cam0 = await tabBtn("相机 0").boundingBox();
  const s = await tabBtn("相机 1").boundingBox();
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(cam0.x + 2, bar.y + bar.height / 2, { steps: 6 });
  await page.waitForTimeout(150);
  const caret = await page.evaluate(() => {
    const el = document.querySelector("[data-dock-caret]");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, h: r.height };
  });
  const pv = await previewInfo();
  check("② Tab 栏显示插入指示线", !!caret && !!pv && pv.intent === "tab-merge" && pv.pos === "reorder",
    JSON.stringify({ caret, pv }));
  check("② 指示线在 camera 0 页签左侧", !!caret && !!cam0 && Math.abs(caret.x - cam0.x) <= 4 && Math.abs(caret.h - bar.height) <= 4);
  await page.mouse.up();
  await page.waitForTimeout(500);
  const tabs = await innerTabs();
  check("② 重排为 [camera 1, camera 0] 且不抢激活",
    tabs[0]?.id === "video-1" && tabs[1]?.id === "video-0" && tabs[0]?.active === true,
    JSON.stringify(tabs));
}

// ---- ③ 单 Tab 拖出：camera 1 页签拖到 Raw 标题栏 → 与 Raw 合并；camera 0 解体为独立 ----
{
  const d = await tileByTitle("原始消息").boundingBox();
  const s = await tabBtn("相机 1").boundingBox();
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(d.x + d.width * 0.4, d.y + 10, { steps: 8 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(500);
  const tabs = await innerTabs();
  check("③ camera 1 拖出并入 Raw", tabs.length === 2 && tabs.some((t) => t.id === "raw-3") && tabs.some((t) => t.id === "video-1"),
    JSON.stringify(tabs));
  const cam0Standalone = await tileByTitle("相机 0").count();
  check("③ camera 0 解体为独立面板", cam0Standalone === 1);
}

// ---- ④ Escape 取消零副作用 ----
{
  const treeBefore = await innerTree();
  const d = await tileByTitle("曲线图").boundingBox();
  const s = await titleLoc("相机 0").boundingBox();
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2, { steps: 6 });
  await page.waitForTimeout(120);
  const hadPreview = await page.evaluate(() => !!document.querySelector("[data-dock-preview]"));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => ({
    preview: !!document.querySelector("[data-dock-preview]"),
    ghost: !!document.querySelector("[data-dock-ghost]"),
    dragging: document.body.classList.contains("xv-dock-dragging"),
  }));
  await page.mouse.up();
  await page.waitForTimeout(300);
  check("④ 拖拽中出现预览", hadPreview);
  check("④ Esc 后预览/浮卡/拖拽态全部清除", !after.preview && !after.ghost && !after.dragging);
  check("④ Esc 后布局零变化", (await innerTree()) === treeBefore);
}

// ---- ④b 漏收 pointerup（拖拽中切窗 / 被系统弹窗打断）：取消，不落子 ----
{
  const treeBefore = await innerTree();
  const idsBefore = await idUnion();
  await page.evaluate(() => { window.__xvPid = -1; window.addEventListener("pointerdown", (e) => { window.__xvPid = e.pointerId; }, true); });
  const d = await tileByTitle("曲线图").boundingBox();
  const s = await titleLoc("相机 0").boundingBox();
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2, { steps: 6 });
  await page.waitForTimeout(120);
  const hadPreview = await page.evaluate(() => !!document.querySelector("[data-dock-preview]"));
  // 模拟漏收 pointerup：同一指针、已无按键的 move
  await page.evaluate(([x, y]) => window.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, pointerId: window.__xvPid, pointerType: "mouse", buttons: 0, bubbles: true })), [d.x + d.width / 2, d.y + d.height / 2]);
  await page.waitForTimeout(150);
  const after = await page.evaluate(() => ({
    preview: !!document.querySelector("[data-dock-preview]"),
    ghost: !!document.querySelector("[data-dock-ghost]"),
    dragging: document.body.classList.contains("xv-dock-dragging"),
  }));
  // 鼠标物理上仍按着：继续移动再松手，不得补落子
  await page.mouse.move(d.x + d.width / 2 + 30, d.y + d.height / 2, { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  check("④ 拖拽中漏收松手事件：拖拽态全部清除", hadPreview && !after.preview && !after.ghost && !after.dragging);
  check("④ 漏收松手事件后布局零变化（不会在下一次点击时意外落子）", (await innerTree()) === treeBefore && (await idUnion()) === idsBefore);
}

// ---- ⑤ 外部拖拽（左侧面板库）：精确预览 + 落到预览位置 ----
{
  const treeBefore = await innerTree();
  await showSidebar(page, "panels");
  const railLog = page.locator('[data-rail-type="log"]');
  const dst = await tileByTitle("曲线图").boundingBox();
  await railLog.dragTo(tileByTitle("曲线图"), { force: true, targetPosition: { x: dst.width - 4, y: dst.height / 2 } });
  await page.waitForTimeout(700);
  const logTile = await tileByTitle("日志").boundingBox();
  const plotTile = await tileByTitle("曲线图").boundingBox();
  const treeAfter = await innerTree();
  check("⑤ 面板库拖入新建日志面板", !!logTile, treeAfter === treeBefore ? "（布局未变）" : "");
  console.log("⑤ log:", logTile && { x: Math.round(logTile.x), y: Math.round(logTile.y), w: Math.round(logTile.width), h: Math.round(logTile.height) },
    "plot:", plotTile && { x: Math.round(plotTile.x), y: Math.round(plotTile.y), w: Math.round(plotTile.width), h: Math.round(plotTile.height) });
  const besidePlot = !!logTile && !!plotTile && Math.abs(logTile.height - plotTile.height) <= 6 && Math.abs(logTile.y - plotTile.y) <= 6 && logTile.x > plotTile.x;
  check("⑤ 日志面板落在 Plot 右侧（= 预览意图）", besidePlot);
}

const ok = results.every(Boolean) && errors.length === 0;
console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
console.log(ok ? `OK 停靠引擎综合回归全部通过（${results.length} 项）` : `FAIL（${results.filter((r) => !r).length} 项未过）`);
await browser.close();
process.exit(ok ? 0 : 1);
