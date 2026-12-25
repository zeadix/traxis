import { chromium } from "playwright";
import assert from "node:assert/strict";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForSelector("[data-xv-workspace]", { timeout: 120000 });
await page.waitForTimeout(1200);
await page.evaluate(async () => {
  const { layoutKey } = await import("/src/panels/registry.ts");
  const key = layoutKey("/samples/drive");
  const saved = JSON.parse(localStorage.getItem(key));
  const windows = Object.values(saved.inner.windows);
  const pick = (type) => windows.find((win) => win.type === type);
  const raw = pick("raw"), video = pick("video"), image = pick("image");
  saved.inner = {
    version: 1,
    windows: {
      a: { ...raw, id: "a", title: "Resize raw" },
      b: { ...video, id: "b", title: "Resize camera" },
      c: { ...image, id: "c", title: "Resize image" },
      d: { id: "d", type: "gauge", bindId: null, title: "Resize gauge" },
    },
    tree: { type: "split", direction: "column", children: [
      { type: "split", direction: "row", children: ["a", "b", "c"] }, "d",
    ], splitPercentages: [60, 40] },
  };
  localStorage.setItem(key, JSON.stringify(saved));
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForSelector('[data-panel-id="a"] pre', { timeout: 120000 });
await page.waitForTimeout(1600);

const geometry = () => page.evaluate(() => {
  const rect = (node) => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom }; };
  return {
    timelineWindow: rect(document.querySelector('.xv-tile-frame[data-panel-key="timeline"]')),
    timeline: rect(document.querySelector(".xv-timeline-content")),
    panels: Object.fromEntries([...document.querySelectorAll("[data-panel-id]")].map((node) => [node.dataset.panelId, {
      ...rect(node), data: rect(node.querySelector("pre,canvas,img") ?? node),
      visible: node.checkVisibility({ visibilityProperty: true }),
    }])),
  };
});
const before = await geometry();
assert.ok(Math.abs(before.panels.a.data.bottom - before.panels.a.bottom + 8) < 3, "Raw fills its panel");
assert.ok(Math.abs(before.panels.b.data.h - before.panels.b.h) < 2, "Camera fills its panel");

const savedBefore = await page.evaluate(() => localStorage.getItem("xv-layout:/samples/drive"));
const rawCanvas = await page.locator('[data-panel-id="a"]').elementHandle();
const rawWindow = page.locator(".mosaic-window").filter({ has: page.locator('[data-panel-id="a"]') }).last();
await rawWindow.getByRole("button", { name: "最大化面板", exact: true }).click();
await page.waitForTimeout(250);
const maximized = await geometry();
assert.ok(maximized.panels.a.h > before.panels.a.h * 1.5);
assert.ok(!maximized.panels.b.visible && !maximized.panels.c.visible, "siblings are hidden");
assert.ok(await rawCanvas.evaluate((node) => node.isConnected), "maximize preserves panel state");
assert.equal(await page.evaluate(() => localStorage.getItem("xv-layout:/samples/drive")), savedBefore, "maximize does not rewrite layout");
await rawWindow.getByRole("button", { name: "复位面板", exact: true }).click();
await page.waitForTimeout(200);
const restored = await geometry();
assert.deepEqual(restored.panels.a, before.panels.a, "restore recovers exact geometry");

// Outer workspace focus is independent from inner panel focus and restores with Escape.
await page.evaluate(() => document.querySelector("[data-xv-workspace]").closest(".mosaic-window")
  .querySelector(':scope > .mosaic-window-toolbar button[aria-label="最大化面板"]').click());
await page.waitForTimeout(200);
const focusedWorkspace = await geometry();
assert.ok(focusedWorkspace.panels.d.w > before.panels.d.w, "workspace focus uses the outer surface");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
assert.deepEqual((await geometry()).panels.a, before.panels.a);

// A fourth panel dropped near the destination's right edge must stay beside it
// (自研 Dock 引擎：Pointer 拖拽 + 沟槽吸附)
{
  const source = page.locator(".mosaic-tile").filter({ hasNot: page.locator(".mosaic-tile") })
    .filter({ has: page.locator('[data-panel-id="d"]') }).first()
    .locator(".mosaic-window-toolbar .mosaic-window-title");
  const target = page.locator(".mosaic-tile").filter({ hasNot: page.locator(".mosaic-tile") })
    .filter({ has: page.locator('[data-panel-id="c"]') }).first();
  const tr = await target.boundingBox();
  const sr = await source.boundingBox();
  await page.mouse.move(sr.x + sr.width / 2, sr.y + sr.height / 2);
  await page.mouse.down();
  await page.mouse.move(tr.x + tr.width - 3, tr.y + tr.height / 2, { steps: 8 });
  await page.waitForTimeout(120);
  const preview = await page.evaluate(() => {
    const el = document.querySelector("[data-dock-preview]");
    return el ? { intent: el.getAttribute("data-dock-intent"), pos: el.getAttribute("data-dock-position") } : null;
  });
  assert.equal(preview?.intent, "split", "corner drop shows a split preview");
  assert.equal(preview?.pos, "right", "corner drop resolves to the right zone");
  await page.mouse.up();
  await page.waitForTimeout(500);
  const four = await geometry();
  const tops = Object.values(four.panels).map((r) => r.y);
  assert.ok(Math.max(...tops) - Math.min(...tops) < 2, "four panels occupy one row");
  assert.ok(four.panels.d.x > four.panels.c.x, "fourth panel stays beside its drop destination");
}

await page.setViewportSize({ width: 1200, height: 750 });
await page.waitForTimeout(300);
const resized = await geometry();
assert.equal(resized.timelineWindow.h, before.timelineWindow.h, "timeline height is fixed across viewport resize");
await page.screenshot({ path: "/tmp/xv-workspace-sizing.png" });

await page.evaluate(() => {
  const key = "xv-layout:/samples/drive";
  const saved = JSON.parse(localStorage.getItem(key));
  saved.inner.tree = { type: "split", direction: "row", children: [
    { type: "tabs", tabs: ["a", "b"], activeTabIndex: 0 }, "c", "d",
  ] };
  localStorage.setItem(key, JSON.stringify(saved));
});
await page.reload({ waitUntil: "domcontentloaded" });
const tabs = page.locator("[data-xv-workspace] .mosaic-tabs-container");
await tabs.waitFor({ timeout: 120000 });
// 操作条平时收起（透明且不拦指针，悬停栏才浮现）：与真实交互一致，先悬停栏右端的
// 空白区（避开页签，页签悬停会让操作条再次让位）让它浮现，再点其中的按钮
const tabsBar = page.locator("[data-xv-workspace] .mosaic-tabs-container > .mosaic-tab-bar");
const revealControls = async () => {
  const b = await tabsBar.boundingBox();
  await page.mouse.move(b.x + b.width - 8, b.y + b.height / 2);
  await page.waitForTimeout(220);
};
await revealControls();
await tabs.locator(".mosaic-tab-toolbar-controls").getByRole("button", { name: "最大化面板", exact: true }).click();
await page.waitForTimeout(200);
const groupFocused = await geometry();
assert.ok(groupFocused.panels.a.w > resized.panels.a.w * 2, "tab group maximizes");
assert.ok(!groupFocused.panels.c.visible && !groupFocused.panels.d.visible);
await revealControls();
await tabs.locator(".mosaic-tab-toolbar-controls").getByRole("button", { name: "复位面板", exact: true }).click();
await page.waitForTimeout(200);
assert.ok((await geometry()).panels.c.visible, "tab group restores");
assert.deepEqual(errors, []);
console.log("OK: filling panels, fixed timeline, inner/outer/tab maximize and restore, four-column drop and destination order");
await browser.close();
