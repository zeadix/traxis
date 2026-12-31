/**
 * W3 布局撤销 / 重做 + 面板复制粘贴 e2e。
 *
 *   1. 关面板 → Ctrl+Z 回来 → Ctrl+Shift+Z 再关掉 → Ctrl+Y（重做的另一个键）；
 *   2. 功能面板窗口添加面板 → 撤销 / 重做；「编辑」菜单里的按钮也能点，撤销到底后置灰；
 *   3. 切 tab 不占历史：拖成 tab 组（记一条）→ 切一下 tab（不记）→ 一次 Ctrl+Z 直接拆回两个窗口；
 *   4. 一次拖分栏（十几次连续提交）只算一条：一次 Ctrl+Z 回到拖动前的比例；
 *   5. 点一下面板 → Ctrl+C → Ctrl+V：多出一个同类型、同绑定的面板；撤销删掉它，重做原样回来；
 *   6. 在输入框里打字时 Ctrl+Z 是输入框自己的撤销，布局不动；
 *   7. 每一步之后 localStorage 里的布局跟着变（刷新后也是撤销后的样子）。
 *
 * 跑在 /samples/drive 的默认规则布局上（&layout=default）：所有窗格独立、没有预置页签组，
 * 「Raw」即 Raw · events（raw-3，标题栏的关闭按钮可见），页签组相关计数才是被测操作自己的。
 */
import { showSidebar } from "./lib/sidebar.mjs";
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
page.on("console", (m) => { if (m.type() === "error") errors.push("C: " + m.text().slice(0, 160)); });

await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark&layout=default", { waitUntil: "domcontentloaded" });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
await page.waitForTimeout(2000);
// 之后一律走普通 URL：&layout=default 每次加载都会强制重建默认布局，
// 而第 7 步「刷新后布局保持」要验证的是持久化路径，不是重建
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
await page.waitForTimeout(2000);

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};
/** localStorage 里的内层布局树（JSON 文本）；面板 id 并排拼接 */
const layoutState = () =>
  page.evaluate(() => {
    const l = JSON.parse(localStorage.getItem("xv-layout:/samples/drive") ?? "null");
    const ids = [...document.querySelectorAll("[data-xv-workspace] [data-dock-leaf], [data-xv-workspace] [data-dock-tab-id]")]
      .map((e) => e.getAttribute("data-dock-leaf") ?? e.getAttribute("data-dock-tab-id"))
      .sort();
    return { tree: JSON.stringify(l?.inner?.tree ?? null), windows: l?.inner?.windows ?? {}, ids: ids.join(",") };
  });
const settle = async (ms = 450) => {
  await page.waitForTimeout(ms);
  return layoutState();
};
const key = (k) => page.keyboard.press(k);
const leafTiles = page.locator("[data-xv-workspace] .mosaic-tile").filter({ hasNot: page.locator(".mosaic-tile") });
const tileByTitle = (text) => leafTiles.filter({ has: page.locator(`.mosaic-window-title:has-text("${text}")`) }).first();

const base = await layoutState();

// ---- 1. 关面板 → 撤销 → 重做（两个键）----
const rawTile = tileByTitle("原始消息");
await rawTile.locator('button[aria-label="关闭面板"]').click();
const closed = await settle();
check("关掉一个面板", closed.ids !== base.ids && !closed.tree.includes('"raw-'), `${base.ids} → ${closed.ids}`);
await key("Control+z");
const undone = await settle();
check("Ctrl+Z：面板回来，布局树与关之前逐字节相同", undone.tree === base.tree && undone.ids === base.ids);
await key("Control+Shift+z");
const redone = await settle();
check("Ctrl+Shift+Z：再次关掉", redone.tree === closed.tree, redone.ids);
await key("Control+z");
await settle();
await key("Control+y");
const redoneY = await settle();
check("Ctrl+Y 也是重做", redoneY.tree === closed.tree);
await key("Control+z");
const s1 = await settle();
check("回到起点", s1.tree === base.tree);

// ---- 2. 功能面板窗口添加面板 + 「编辑」菜单里的按钮 ----
await showSidebar(page, "panels");
await page.locator('[data-rail-type="plot"]').click();
const added = await settle();
check("加一个曲线面板", added.ids.split(",").length === base.ids.split(",").length + 1, added.ids);
await page.locator('[data-shell-menu="编辑"]').click();
const undoBtn = page.locator('[data-edit="undo"]');
const redoBtn = page.locator('[data-edit="redo"]');
check("有历史时「撤销」可点、「重做」置灰", (await undoBtn.isEnabled()) && (await redoBtn.isDisabled()));
await undoBtn.click();
const menuUndone = await settle();
check("菜单里的撤销：曲线面板没了", menuUndone.tree === base.tree);
await page.locator('[data-shell-menu="编辑"]').click();
check("撤销后「重做」可点", await redoBtn.isEnabled());
await redoBtn.click();
const menuRedone = await settle();
check("菜单里的重做：曲线面板回来", menuRedone.tree === added.tree);
// 撤销到底：每一步都撤完之后「撤销」置灰
for (let i = 0; i < 4; i++) await key("Control+z");
await page.locator('[data-shell-menu="编辑"]').click();
check("撤销到底后「撤销」置灰", await undoBtn.isDisabled(), (await layoutState()).ids);
await key("Escape");

// ---- 3. 切 tab 不占历史 ----
const beforeMerge = await layoutState();
{
  const d = await tileByTitle("相机 0").boundingBox();
  const s = await tileByTitle("相机 1").locator(".mosaic-window-toolbar .mosaic-window-title").boundingBox();
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(d.x + d.width * 0.4, d.y + 10, { steps: 8 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  const merged = await settle(600);
  check("拖成 tab 组", (await page.locator("[data-xv-workspace] .mosaic-tabs-container").count()) === 1, merged.ids);
}
// 点另一个 tab：布局树变了（激活的 tab），但不该占一条历史
{
  const tabs = page.locator("[data-xv-workspace] .mosaic-tab-button");
  const beforeSwitch = await layoutState();
  const inactive = tabs.filter({ hasNot: page.locator("-active") }).first();
  await inactive.click();
  const switched = await settle();
  check("切 tab 改了布局树（激活的 tab）", switched.tree !== beforeSwitch.tree && switched.ids === beforeSwitch.ids);
}
await key("Control+z");
const afterUndoTab = await settle();
check("切 tab 后一次 Ctrl+Z：直接拆回两个窗口（切 tab 没占历史）", afterUndoTab.tree === beforeMerge.tree && (await page.locator("[data-xv-workspace] .mosaic-tabs-container").count()) === 0);
await key("Control+Shift+z");
await settle(600);

// ---- 4. 一次拖分栏只算一条 ----
{
  const split = page.locator("[data-xv-workspace] .mosaic-split.-row").filter({ hasNot: page.locator(".xv-height-locked") }).first();
  const box = await split.boundingBox();
  const before = await layoutState();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 14; i++) {
    await page.mouse.move(box.x + box.width / 2 + i * 6, box.y + box.height / 2, { steps: 1 });
    await page.waitForTimeout(30);
  }
  await page.mouse.up();
  const dragged = await settle();
  check("拖了分栏（14 次连续提交）", dragged.tree !== before.tree);
  await key("Control+z");
  const undragged = await settle();
  check("一次 Ctrl+Z 回到拖动前的比例", undragged.tree === before.tree, undragged.tree === before.tree ? "" : undragged.tree.slice(0, 120));
}

// ---- 5. 复制 / 粘贴面板 ----
{
  const before = await layoutState();
  const src = page.locator('[data-xv-workspace] [data-panel-type="raw"]').first();
  await src.click({ position: { x: 40, y: 40 } });
  await key("Control+c");
  await key("Control+v");
  const pasted = await settle();
  const newIds = pasted.ids.split(",").filter((id) => !before.ids.split(",").includes(id));
  const srcId = await src.getAttribute("data-panel-id");
  const a = pasted.windows[srcId];
  const b = pasted.windows[newIds[0]];
  check("Ctrl+C / Ctrl+V：多出一个面板", newIds.length === 1 && pasted.ids.split(",").length === before.ids.split(",").length + 1, `${pasted.ids}`);
  check("粘贴出来的面板同类型、同绑定", !!b && !!a && b.type === a.type && b.bindId === a.bindId && b.title === a.title, `${newIds[0]} ${b?.type}`);
  await key("Control+z");
  const pasteUndone = await settle();
  check("撤销：粘贴出来的面板没了", pasteUndone.tree === before.tree);
  await key("Control+y");
  const pasteRedone = await settle();
  check("重做：原样回来（同一个 id）", pasteRedone.tree === pasted.tree, pasteRedone.ids);
}

// ---- 6. 输入框里的 Ctrl+Z 不动布局 ----
{
  const before = await layoutState();
  await page.keyboard.press("Alt+o");
  await page.locator(".xv-header__source").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("zz");
  await key("Control+z");
  const afterTyping = await settle();
  check("输入框里的 Ctrl+Z 是输入框的撤销", afterTyping.tree === before.tree && afterTyping.ids === before.ids);
  await page.keyboard.press("Escape");
  await page.locator("body").click({ position: { x: 5, y: 5 } });
}

// ---- 7. 持久化 ----
{
  const cur = await layoutState();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(1200);
  const after = await layoutState();
  check("刷新后布局是撤销 / 重做之后的", after.tree === cur.tree, after.ids);
}

check("无页面错误", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
const ok = results.every(Boolean);
console.log(ok ? "OK 布局撤销重做与复制粘贴通过" : "FAIL");
process.exit(ok ? 0 : 1);
