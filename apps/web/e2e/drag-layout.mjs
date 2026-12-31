/**
 * 面板拖拽重排 e2e（自研 Dock 引擎的 Pointer 拖拽）。
 *
 * 覆盖四个点：
 * 1. 拖到目标面板「下边缘」产生垂直分割（结构断言）；
 * 2. 虚线预览框落在目标面板的下半区：与目标同列、底边对齐，高度 = 半区扣除磁贴间距
 *    （旧版按「目标当前矩形的一半」画，多算了上下各 4px 的间距）；
 * 3. 松手后的实际矩形与预览像素级对齐（≤ 2px）——预览不是几何估计，而是「真做这次落子」
 *    后源面板在结果布局里的矩形，任何分支/固定高度场景都成立（全覆盖见 dock-exact.mjs）；
 * 4. 双层隔离 + 面板集合守恒（不会"消失"）。
 *
 * 跑在 /samples/drive 的默认规则布局上（&layout=default）：2×2 相机 + 独立的 Raw · events
 * 与 3D 场景窗格，没有预置页签组。
 */
import { chromium } from "playwright";
import { showSidebar } from "./lib/sidebar.mjs";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
page.on("console", (m) => { if (m.type() === "error") errors.push("C: " + m.text().slice(0, 160)); });

await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark&layout=default", { waitUntil: "domcontentloaded" });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
// 先激活跨层拖拽的目标，再记录初始窗格，避免切换侧栏影响守恒检查。
await showSidebar(page, "layouts");

// 叶子 tile：排除包含子 tile 的祖先（外层工作区 tile 的后代含所有内层标题）
const leafTiles = page.locator(".mosaic-tile").filter({ hasNot: page.locator(".mosaic-tile") });
const tileByTitle = (text) => leafTiles.filter({ has: page.locator(`.mosaic-window-title:has-text("${text}")`) }).first();
const panelIds = () =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-dock-leaf]")].map((e) => e.getAttribute("data-dock-leaf"))
      .concat([...document.querySelectorAll("[data-dock-tab-id]")].map((e) => e.getAttribute("data-dock-tab-id")))
      .sort()
      .join(","),
  );
const readPreview = () =>
  page.evaluate(() => {
    const el = document.querySelector("[data-dock-preview]");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { intent: el.getAttribute("data-dock-intent"), position: el.getAttribute("data-dock-position"), x: r.x, y: r.y, w: r.width, h: r.height };
  });

const idsBefore = await panelIds();

// ---- ② 预览落在目标下半区：camera 1 → 3D 面板下边缘 ----
// 目标选 3D 场景（初始高约 297px）：它的窗格足够高，「对半分」出的半区高于视频面板的最小高度，
// 预览不会被最小高度夹紧，几何上严格等于「分配区域的一半再扣除磁贴间距」。
// Raw · events 也能做同样的落点，但窗格只有约 145px，半区 72px 低于视频面板最小高度（约 97px），
// 预览会被夹紧成 97px，不再等于半区——那是产品行为，不是预览算错。
// 必须在 ① 之前跑：① 会把 3D 的窗格压矮到同样触发夹紧的高度。
const dst2 = await tileByTitle("3D 场景").boundingBox();
const src2 = tileByTitle("相机 1").locator(".mosaic-window-toolbar .mosaic-window-title");
const s2 = await src2.boundingBox();
await page.mouse.move(s2.x + s2.width / 2, s2.y + s2.height / 2);
await page.mouse.down();
await page.mouse.move(dst2.x + dst2.width / 2, dst2.y + dst2.height * 0.85, { steps: 8 });
await page.waitForTimeout(150);
const dstDuring = await tileByTitle("3D 场景").boundingBox();
const preview = await readPreview();
// 与目标同列、底边对齐；高度 = 分配区域的一半再扣除上下磁贴间距（4px × 2）
const previewAccurate =
  !!preview && preview.intent === "split" && preview.position === "bottom" &&
  Math.abs(preview.x - dstDuring.x) <= 3 && Math.abs(preview.w - dstDuring.width) <= 3 &&
  Math.abs(preview.y + preview.h - (dstDuring.y + dstDuring.height)) <= 3 &&
  preview.h < dstDuring.height / 2 && preview.h > dstDuring.height / 2 - 10;

// ---- ③ 落点=预览（camera 1 的移除只配平视频栅格，3D 所在列区域不动）----
await page.mouse.up();
await page.waitForTimeout(600);
const cam1Tile = await tileByTitle("相机 1").boundingBox();
const droppedMatchesPreview =
  !!cam1Tile && !!preview && Math.abs(cam1Tile.x - preview.x) <= 2 && Math.abs(cam1Tile.y - preview.y) <= 2 &&
  Math.abs(cam1Tile.width - preview.w) <= 2 && Math.abs(cam1Tile.height - preview.h) <= 2;
const maxDelta = cam1Tile && preview ? Math.max(Math.abs(cam1Tile.x - preview.x), Math.abs(cam1Tile.y - preview.y), Math.abs(cam1Tile.width - preview.w), Math.abs(cam1Tile.height - preview.h)) : null;
console.log("② 预览:", JSON.stringify(preview), " 预览落在目标下半区:", previewAccurate);
console.log("③ 落点=预览:", droppedMatchesPreview, ` 最大偏差 ${maxDelta?.toFixed(2)}px`, " camera1:", cam1Tile && { x: Math.round(cam1Tile.x), y: Math.round(cam1Tile.y), w: Math.round(cam1Tile.width), h: Math.round(cam1Tile.height) });

// ---- ① 垂直分割（结构断言）：camera 0 → 3D 面板下边缘 ----
const geom = () =>
  page.evaluate(() =>
    Object.fromEntries(
      Array.from(document.querySelectorAll(".mosaic-tile:not(:has(.mosaic-tile))"))
        .map((t) => {
          const r = t.getBoundingClientRect();
          const title = t.querySelector(".mosaic-window-title")?.textContent ?? "";
          if (!title) return null;
          return [title, { w: Math.round(r.width), h: Math.round(r.height) }];
        })
        .filter(Boolean),
    ),
  );
const before = await geom();
const sceneBefore = Object.entries(before).find(([k]) => k.includes("3D 场景"))?.[1];
const dst = await tileByTitle("3D 场景").boundingBox();
const src = tileByTitle("相机 0").locator(".mosaic-window-toolbar .mosaic-window-title");
const sb = await src.boundingBox();
await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
await page.mouse.down();
await page.mouse.move(dst.x + dst.width / 2, dst.y + dst.height * 0.85, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(600);
const after = await geom();
const sceneAfter = Object.entries(after).find(([k]) => k.includes("3D 场景"))?.[1];
const camAfter = Object.entries(after).find(([k]) => k.includes("相机 0"))?.[1];
const splitVertical =
  !!camAfter && !!sceneAfter && Math.abs(camAfter.w - sceneAfter.w) <= 6 &&
  !!sceneBefore && sceneAfter.h < sceneBefore.h * 0.75;
console.log(`① 垂直分割: 3D ${sceneBefore?.h} → ${sceneAfter?.h}，camera0:`, JSON.stringify(camAfter), "=>", splitVertical);

// ---- ④ 双层隔离 ----
const treeBeforeCross = await page.evaluate(() => localStorage.getItem("xv-layout:/samples/drive"));
const src3 = tileByTitle("相机 2").locator(".mosaic-window-toolbar .mosaic-window-title");
const s3 = await src3.boundingBox();
const outerDock = await page.locator(".xv-tile-frame[data-panel-key=layouts]").boundingBox();
await page.mouse.move(s3.x + s3.width / 2, s3.y + s3.height / 2);
await page.mouse.down();
await page.mouse.move(outerDock.x + outerDock.width / 2, outerDock.y + outerDock.height / 2, { steps: 8 });
await page.waitForTimeout(150);
const previewDuringCross = await page.evaluate(() => !!document.querySelector("[data-dock-preview]"));
await page.mouse.up();
await page.waitForTimeout(400);
const treeAfterCross = await page.evaluate(() => localStorage.getItem("xv-layout:/samples/drive"));
console.log("④ 跨层预览(应为 false):", previewDuringCross, " 跨层无副作用:", treeBeforeCross === treeAfterCross);

const idsAfter = await panelIds();
console.log("面板守恒:", idsBefore === idsAfter);

const ok =
  splitVertical && previewAccurate && droppedMatchesPreview &&
  idsBefore === idsAfter &&
  !previewDuringCross && treeBeforeCross === treeAfterCross &&
  errors.length === 0;
console.log(ok ? "OK 拖拽重排（垂直分割 + 预览即落点 + 双层隔离）通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
