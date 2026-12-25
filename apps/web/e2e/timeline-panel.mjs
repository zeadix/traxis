/**
 * 时间轴面板 e2e。
 *
 * 时间轴（刻度画布 + 播放控制条）作为可关闭和重新打开的固定高度视图：
 * 位置和宽度可调整，高度由刻度与控制条内容锁定。
 */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));

await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.evaluate(() => localStorage.clear()); // 用新默认布局（含时间轴窗格）
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(2500);

const info = () =>
  page.evaluate(() => {
    // 叶子窗格（外层；内层面板也满足，用标题区分）
    const tl = document.querySelector('.xv-tile-frame[data-panel-key="timeline"]');
    if (!tl) return null;
    const title = tl.querySelector('.mosaic-window-toolbar').getBoundingClientRect();
    const body = tl.querySelector(".xv-timeline-content").getBoundingClientRect();
    const player = tl.querySelector(".xv-transport-bar")?.getBoundingClientRect();
    const canvas = tl.querySelector("canvas")?.getBoundingClientRect();
    return {
      found: true,
      dragEnabled: tl.querySelector(".mosaic-window-toolbar")?.getAttribute("data-dock-title-drag") === "yes",
      height: tl.getBoundingClientRect().height,
      hasCanvas: !!canvas,
      hasPlayer: !!player,
      fps: canvas && canvas.height > 0,
      fits: !!player && !!canvas ? player.top >= title.top - 1 && player.bottom <= body.bottom + 1 : false,
    };
  });

const first = await info();
console.log("时间轴面板:", JSON.stringify(first));

const timeline = () => page.locator('.xv-tile-frame[data-panel-key="timeline"]');
const bounds = async () => timeline().evaluate(node => { const r=node.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height}; });
const fixedBefore = await bounds();
const locked = page.locator('.xv-workspace-main > .xv-panel-mosaic > .xv-dock > .mosaic > .mosaic-root > .mosaic-split.xv-height-locked').first();
const handle = await locked.boundingBox();
assert.ok(handle, 'timeline height divider is locked');
await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
await page.mouse.down();
await page.mouse.move(handle.x + handle.width / 2, handle.y - 100, {steps:8});
await page.mouse.up();
assert.ok(Math.abs((await bounds()).h - fixedBefore.h) < 1, 'vertical drag cannot resize timeline');

const workspace = page.locator('.mosaic-window').filter({has:page.locator('[data-xv-workspace]')}).first();
const wb = await workspace.boundingBox();
// 拖到 workspace 内容区上缘（避开 28px Dock 标签轨：拖到标题栏现在是「合并为标签页」）
await timeline().locator(':scope > .mosaic-window > .mosaic-window-toolbar .mosaic-window-title')
  .dragTo(workspace, {force:true, targetPosition:{x:wb.width/2,y:120}});
await page.waitForTimeout(250);
const moved = await bounds();
assert.ok(moved.y < fixedBefore.y - 100, 'timeline can move from bottom to top');
assert.ok(Math.abs(moved.h - fixedBefore.h) < 1, 'moving keeps the content height');

await page.evaluate(() => {
  const key='xv-layout:/samples/drive';
  const saved=JSON.parse(localStorage.getItem(key));
  saved.outerTree={type:'split',direction:'column',children:[
    {type:'split',direction:'row',children:['timeline','settings'],splitPercentages:[60,40]},
    {type:'split',direction:'row',children:['workspace','layouts'],splitPercentages:[80,20]},
  ],splitPercentages:[35,65]};
  localStorage.setItem(key,JSON.stringify(saved));
});
await page.reload({waitUntil:'domcontentloaded'});
await timeline().waitFor();
await page.waitForTimeout(400);
const widthBefore=await bounds();
const widthDivider=page.locator('.xv-workspace-main > .xv-panel-mosaic > .xv-dock > .mosaic > .mosaic-root > .mosaic-split.-row').first();
const wr=await widthDivider.boundingBox();
await page.mouse.move(wr.x+wr.width/2,wr.y+wr.height/2);
await page.mouse.down();
await page.mouse.move(wr.x+100,wr.y+wr.height/2,{steps:10});
await page.mouse.up();
await page.waitForTimeout(250);
const widthAfter=await bounds();
assert.ok(widthAfter.w > widthBefore.w+50, 'timeline width remains resizable');
assert.ok(Math.abs(widthAfter.h - fixedBefore.h) < 1, 'width resize cannot change timeline height');
console.log('OK timeline moves and resizes in width; vertical size stays locked', {fixedBefore,moved,widthBefore,widthAfter});
await page.screenshot({path:'/tmp/xv-timeline-movable.png'});

// 窗口菜单也应解除外层临时最大化，避免时间轴仍在树里但被隐藏时无法恢复。
await page.evaluate(() => document.querySelector('[data-xv-workspace]').closest('.mosaic-window')
  .querySelector(':scope > .mosaic-window-toolbar button[aria-label="最大化面板"]').click());
await page.waitForTimeout(200);
assert.equal((await bounds()).h, 0, 'outer maximize hides the timeline tile');
const toggleTimeline = async () => {
  await page.locator('[data-shell-menu="窗口"]').click();
  await page.locator('[data-menu-window="timeline"]').click();
};
await toggleTimeline();
await page.waitForTimeout(250);
assert.ok((await bounds()).h >= fixedBefore.h - 1, 'Window menu reveals a hidden timeline');


// 播放控制仍可用（按钮在主区，操作的是同一份播放状态）
await page.evaluate(() => {
  const tl = document.querySelector('.xv-tile-frame[data-panel-key="timeline"]');
  Array.from(tl.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "播放")?.click();
});
await page.waitForTimeout(1500);
const timeText = await page.evaluate(() => document.querySelector(".xv-player__time")?.textContent ?? "");
const playing = await page.evaluate(
  () => !!document.querySelector('button[aria-label="暂停"]'),
);
await page.evaluate(() => document.querySelector('button[aria-label="暂停"]')?.click());
console.log("播放中时间:", timeText, " 暂停键出现:", playing);

// 窗口菜单可再次打开（关闭后）
await page.evaluate(() => {
  const tl = document.querySelector('.xv-tile-frame[data-panel-key="timeline"]');
  Array.from(tl.querySelectorAll("button")).find((b) => b.title === "关闭面板")?.click();
});
await page.waitForTimeout(500);
const closed = (await info()) === null;
await toggleTimeline();
await page.waitForTimeout(700);
const reopened = (await info())?.found === true;
console.log("关闭后消失:", closed, " 菜单重新打开:", reopened);

console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
const ok =
  first?.found &&
  first.dragEnabled &&
  first.hasCanvas &&
  first.hasPlayer &&
  first.fits &&
  playing &&
  /\d+\.\d+s/.test(timeText) &&
  closed &&
  reopened &&
  errors.length === 0;
console.log(ok ? "OK 固定高度时间轴（含播放控制、关闭与重新打开）通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
