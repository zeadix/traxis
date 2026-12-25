/**
 * 标签组 e2e（自研 Dock 引擎）：
 *  - 外层视图 / 内层面板各自能把另一个窗口「拖到标题栏」合并为 Tab 组（新能力）；
 *  - 合并后组内窗口标题栏不可拖（data-dock-title-drag="no"），拖拽由页签/组抓手承担；
 *  - 「拆出」按钮把活动 tab 还原为独立窗格。
 *
 * 跑在 /samples/drive 的默认规则布局上（&layout=default）：所有窗格都独立、没有预置页签组，
 * 全局的页签条计数（外层部分）才等于被测组合自己的。
 */
import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text();
  errors.push("C: " + t.slice(0, 140));
});
const BASE = "http://localhost:5183/?pkg=/samples/drive&theme=dark";
const ready = async () => {
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
  await page.waitForTimeout(1500);
};
// 先用 &layout=default 在干净档案里生成默认规则布局（所有窗格独立、没有预置页签组）。
// 之后的预置与重载一律走普通 URL：&layout=default 每次加载都会强制重建默认布局，
// 会把预置好的 outerTree 覆盖掉。
await page.goto(`${BASE}&layout=default`, { waitUntil: "domcontentloaded" });
await page.evaluate(() => localStorage.clear()); // 干净起点：上一次运行留下的布局不参与
await page.reload({ waitUntil: "domcontentloaded" });
await ready();
await page.waitForFunction((k) => localStorage.getItem(k) !== null, "xv-layout:/samples/drive", { timeout: 30000 });
await page.goto(BASE, { waitUntil: "domcontentloaded" }); // 换普通 URL：走「已保存布局」的加载路径
await ready();

// ---- 外层：把 设置+布局列表 预置为 tab 组 ----
await page.evaluate(() => {
  const key = "xv-layout:/samples/drive";
  const raw = localStorage.getItem(key);
  if (!raw) return;
  const l = JSON.parse(raw);
  l.outerTree = {
    type: "split",
    direction: "row",
    children: ["workspace", { type: "tabs", tabs: ["settings", "layouts"], activeTabIndex: 0 }],
    splitPercentages: [78, 22],
  };
  localStorage.setItem(key, JSON.stringify(l));
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1500);

const outerBefore = await page.evaluate(() => {
  const bars = document.querySelectorAll(".mosaic-tab-bar").length;
  const activeTitle = Array.from(document.querySelectorAll(".mosaic-tabs-container .mosaic-window"))
    .find((w) => w.querySelector(".mosaic-window-title")?.textContent === "面板配置");
  return {
    bars,
    tabTitles: [...document.querySelectorAll(".mosaic-tab-button")].map((b) => b.querySelector(".mosaic-tab-button-content")?.textContent),
    /** 组内活动窗口：标题栏不可拖（拖拽由页签承担） */
    innerTitleDrag: activeTitle?.querySelector(".mosaic-window-toolbar")?.getAttribute("data-dock-title-drag"),
    detachBtn: Array.from(document.querySelectorAll(".mosaic-tab-bar-controls button")).some((b) => b.textContent?.includes("拆出")),
  };
});
console.log("外层 合并态:", JSON.stringify(outerBefore));

// 拆出活动 tab（设置）
await page.evaluate(() => {
  const bars = Array.from(document.querySelectorAll(".mosaic-tab-bar-controls"));
  const btn = bars.map((b) => Array.from(b.querySelectorAll("button")).find((x) => x.textContent?.includes("拆出"))).filter(Boolean).pop();
  btn?.click();
});
await page.waitForTimeout(700);
const outerAfter = await page.evaluate(() => {
  const win = Array.from(document.querySelectorAll(".mosaic-window")).find(
    (w) => !w.closest(".mosaic-tabs-container") && w.querySelector(".mosaic-window-title")?.textContent === "面板配置",
  );
  return {
    bars: document.querySelectorAll(".mosaic-tab-bar").length,
    standaloneTitleDrag: win?.querySelector(".mosaic-window-toolbar")?.getAttribute("data-dock-title-drag"),
  };
});
console.log("外层 拆出后:", JSON.stringify(outerAfter));

// 新能力：拖「布局列表」标题 → 「设置」标题 合并回 tab 组
const dst = await page.locator(".mosaic-tile").filter({ hasNot: page.locator(".mosaic-tile") })
  .filter({ has: page.locator('.mosaic-window-title:has-text("面板配置")') }).first()
  .locator(".mosaic-window-toolbar .mosaic-window-title").boundingBox();
const srcT = await page.locator(".mosaic-tile").filter({ hasNot: page.locator(".mosaic-tile") })
  .filter({ has: page.locator('.mosaic-window-title:has-text("布局列表")') }).first()
  .locator(".mosaic-window-toolbar .mosaic-window-title").boundingBox();
await page.mouse.move(srcT.x + srcT.width / 2, srcT.y + srcT.height / 2);
await page.mouse.down();
await page.mouse.move(dst.x + dst.width / 2, dst.y + dst.height / 2, { steps: 8 });
await page.waitForTimeout(120);
const mergePreview = await page.evaluate(() => {
  const el = document.querySelector("[data-dock-preview]");
  return el ? { intent: el.getAttribute("data-dock-intent") } : null;
});
await page.mouse.up();
await page.waitForTimeout(600);
const outerMerged = await page.evaluate(() => ({
  bars: document.querySelectorAll(".mosaic-tab-bar").length,
  tabs: [...document.querySelectorAll(".mosaic-tab-button .mosaic-tab-button-content")].map((s) => s.textContent),
}));
console.log("外层 标题栏合并预览:", JSON.stringify(mergePreview), " 合并后:", JSON.stringify(outerMerged));

// ---- 合并后的页签点击不被右侧悬浮操作条遮挡 ----
// 工作台为操作条留有独立列，悬浮样式则在悬停页签时让位。两种布局都不能拦截第二个页签。
let outerTabClickOk = false;
{
  const bar = page.locator(".mosaic-tab-bar").first();
  const tabBtns = bar.locator(".mosaic-tab-button");
  const nTabs = await tabBtns.count();
  // 先点第一个页签把激活切走，再点第二个：证明第二个真的能选中
  await tabBtns.nth(0).click();
  await page.waitForTimeout(300);
  const activeAfterFirst = await page.evaluate(() => document.querySelector(".mosaic-tab-button.-active")?.textContent?.trim());
  const t2 = await tabBtns.nth(1).boundingBox();
  await page.mouse.move(t2.x + t2.width / 2, t2.y + t2.height / 2);
  await page.waitForTimeout(250);
  const hoverState = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y);
    const controls = document.querySelector(".mosaic-tab-bar .mosaic-tab-bar-controls");
    const tabs = controls?.parentElement.querySelector(".mosaic-tab-bar-tabs");
    const strip = tabs?.getBoundingClientRect();
    const actions = controls?.getBoundingClientRect();
    return {
      hitTab: el?.closest(".mosaic-tab-button")?.textContent?.trim() ?? null,
      reserved: controls && getComputedStyle(controls).position === "static",
      separate: !!(strip && actions && actions.width > 0 && strip.width > 0 && strip.right <= actions.left + .5),
      controlsOpacity: controls ? getComputedStyle(controls).opacity : null,
      controlsPointer: controls ? getComputedStyle(controls).pointerEvents : null,
    };
  }, [t2.x + t2.width / 2, t2.y + t2.height / 2]);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(400);
  const activeAfterSecond = await page.evaluate(() => document.querySelector(".mosaic-tab-button.-active")?.textContent?.trim());
  console.log("外层 页签命中:", JSON.stringify(hoverState), " 激活:", activeAfterFirst, "→", activeAfterSecond);
  const clear = hoverState.reserved
    ? hoverState.separate && hoverState.controlsOpacity === "1" && hoverState.controlsPointer === "auto"
    : hoverState.controlsOpacity !== "1" && hoverState.controlsPointer === "none";
  outerTabClickOk = nTabs === 2 && activeAfterFirst === "面板配置" && hoverState.hitTab === "布局" &&
    clear && activeAfterSecond === "布局";
}

// ---- 内层：把前两个视频面板合并成 tab 组 ----
await page.evaluate(() => {
  const key = "xv-layout:/samples/drive";
  const l = JSON.parse(localStorage.getItem(key));
  if (!l) return;
  const leaves = [];
  const walk = (n) => {
    if (typeof n === "string") return leaves.push(n);
    if (n.type === "tabs") return n.tabs.forEach((t) => leaves.push(t));
    n.children.forEach(walk);
  };
  walk(l.inner.tree);
  const [a, b] = leaves;
  const strip = (n) => {
    if (typeof n === "string") return n === a || n === b ? null : n;
    if (n.type === "tabs") {
      const tabs = n.tabs.filter((t) => t !== a && t !== b);
      return tabs.length === 0 ? null : tabs.length === 1 ? tabs[0] : { ...n, tabs, activeTabIndex: 0 };
    }
    const children = n.children.map(strip).filter(Boolean);
    return children.length === 0 ? null : children.length === 1 ? children[0] : { ...n, children };
  };
  const rest = strip(l.inner.tree);
  l.inner.tree = rest
    ? { type: "split", direction: "row", children: [{ type: "tabs", tabs: [a, b], activeTabIndex: 0 }, rest], splitPercentages: [50, 50] }
    : { type: "tabs", tabs: [a, b], activeTabIndex: 0 };
  localStorage.setItem(key, JSON.stringify(l));
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1500);
const innerBefore = await page.evaluate(() => {
  const innerTabs = [...document.querySelectorAll("[data-xv-workspace] .mosaic-tab-button .mosaic-tab-button-content")].map((s) => s.textContent);
  const activeWin = document.querySelector("[data-xv-workspace] .mosaic-tabs-container .mosaic-window");
  return {
    tabBars: document.querySelectorAll("[data-xv-workspace] .mosaic-tab-bar").length,
    innerTabs,
    innerTitleDrag: activeWin?.querySelector(".mosaic-window-toolbar")?.getAttribute("data-dock-title-drag"),
    detachBtn: Array.from(document.querySelectorAll("[data-xv-workspace] .mosaic-tab-bar-controls button")).some((b) => b.textContent?.includes("拆出")),
  };
});
console.log("内层 合并态:", JSON.stringify(innerBefore));

// 拆出内层活动 tab
await page.evaluate(() => {
  const bars = Array.from(document.querySelectorAll("[data-xv-workspace] .mosaic-tab-bar-controls"));
  const btn = bars.map((b) => Array.from(b.querySelectorAll("button")).find((x) => x.textContent?.includes("拆出"))).filter(Boolean).pop();
  btn?.click();
});
await page.waitForTimeout(700);
const innerAfter = await page.evaluate(() => ({
  tabBars: document.querySelectorAll("[data-xv-workspace] .mosaic-tab-bar").length,
  standaloneDrag: [...document.querySelectorAll("[data-xv-workspace] .mosaic-window-toolbar")]
    .every((t) => t.getAttribute("data-dock-title-drag") === "yes"),
}));
console.log("内层 拆出后:", JSON.stringify(innerAfter));

console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
const ok =
  outerBefore.bars === 1 && outerBefore.tabTitles?.length === 2 && outerBefore.innerTitleDrag === "no" && outerBefore.detachBtn &&
  outerAfter.bars === 0 && outerAfter.standaloneTitleDrag === "yes" &&
  mergePreview?.intent === "tab-merge" && outerMerged.bars === 1 && outerMerged.tabs?.length === 2 &&
  innerBefore.tabBars >= 1 && innerBefore.innerTitleDrag === "no" && innerBefore.detachBtn &&
  innerAfter.tabBars === 0 && innerAfter.standaloneDrag &&
  outerTabClickOk &&
  errors.length === 0;
console.log(ok ? "OK 标签组（标题栏合并 / 组内不可拖 / 拆出 / 页签点击不被操作条遮挡，外层+内层）通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
