// 右缘落点 e2e（自研 Dock 引擎）：自己组装一组固定窗格（raw/video/image/gauge），与样例无关；
// 逐个用例把源面板拖到目标右缘内侧/外侧，断言同行成员、插入位置与另一行的独立性。
// 页面加载等的是 dev server（多套件并发时有慢启动），统一放宽超时，与断言无关。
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
      e: { id: "e", type: "gauge", bindId: null, title: "Other gauge" },
    },
    tree: { type: "split", direction: "column", children: [
      { type: "split", direction: "row", children: ["a", "b", "c"] }, { type: "split", direction: "row", children: ["d", "e"] },
    ], splitPercentages: [60, 40] },
  };
  localStorage.setItem(key, JSON.stringify(saved));
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForSelector('[data-panel-id="a"] pre', { timeout: 120000 });
await page.waitForTimeout(1600);



const fixture = await page.evaluate(()=>localStorage.getItem('xv-layout:/samples/drive'));
for (const {inset, sourceId, targetId, sameRow, otherRow} of [
  ...[3,-1,-5].map(inset=>({inset,sourceId:"d",targetId:"c",sameRow:["a","b","c","d"],otherRow:"e"})),
  {inset:-1,sourceId:"a",targetId:"e",sameRow:["d","e","a"],otherRow:"b"},
]) {
  await page.evaluate(saved=>localStorage.setItem('xv-layout:/samples/drive',saved),fixture);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForSelector('[data-panel-id="d"]', { timeout: 120000 });
  await page.waitForTimeout(400);
  const source=page.locator('.mosaic-window').filter({has:page.locator(`[data-panel-id="${sourceId}"]`)}).last().locator(':scope > .mosaic-window-toolbar .mosaic-window-title');
  const target=page.locator('.mosaic-window').filter({has:page.locator(`[data-panel-id="${targetId}"]`)}).last();
  const r=await target.boundingBox();
  // Pointer 拖拽（自研 Dock 引擎）：拖到目标右缘内侧/外侧（-1/-5 为越界容差用例）
  const sb=await source.boundingBox();
  await page.mouse.move(sb.x+sb.width/2, sb.y+sb.height/2);
  await page.mouse.down();
  await page.mouse.move(r.x+r.width-inset, r.y+r.height/2, {steps:8});
  await page.waitForTimeout(120);
  await page.mouse.up();
  await page.waitForTimeout(350);
  const geometry = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-panel-id]')].map(node => {
    const r = node.getBoundingClientRect(); return [node.dataset.panelId, {x:r.x,y:r.y,h:r.height}];
  })));
  console.log('geometry:', JSON.stringify(geometry));
  for (const id of sameRow) assert.ok(Math.abs(geometry[id].y - geometry[targetId].y) < 2, `${sourceId} -> ${targetId}, inset ${inset}: ${id} stays in target row`);
  assert.ok(geometry[sourceId].x > geometry[targetId].x, 'insert at the right of the intended target');
  assert.ok(Math.abs(geometry[otherRow].y - geometry[targetId].y) > 10, 'the other row stays separate');
  console.log(`OK native edge drop ${sourceId} -> ${targetId}, inset ${inset}`);
}
assert.deepEqual(errors, []);
await browser.close();
