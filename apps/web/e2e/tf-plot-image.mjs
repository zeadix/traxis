/** B7 TF 窗口 + Plot 游标/独立轴 + Image 标注 e2e。 */
import { chromium } from "playwright";
const browser = await chromium.launch();
// 视口要够高：图像上方浮动的工具条会随面板宽度换成两行，下面还得留出拖拽画框的空间
const page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text();
  if (t.includes("element.ref") || t.includes('unique "key" prop')) return;
  errors.push("C: " + t.slice(0, 140));
});
// 图像面板要露出来才能拖拽标注：随包布局把 image 面板收进标签组，这里强制默认规则布局
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark&layout=default", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1800);
// 等图像真正加载（拖拽依赖其包围盒）
await page
  .waitForFunction(() => {
    const img = document.querySelector('[data-panel-type="image"] [data-media-kind="image"][data-pts-us]');
    return !!img && (img instanceof HTMLCanvasElement ? img.width > 0 : img.complete && img.naturalWidth > 0);
  }, { timeout: 30000 })
  .catch(() => {});
// 等按需加载完成（packEpoch 变化会触发面板重挂载 → 布局重排，坐标需稳定）
await page.waitForFunction(() => !document.body.innerText.includes("按需加载轨道"), { timeout: 60000 }).catch(() => {});
await page.waitForTimeout(1500);

// 1) Image 标注：开标注模式 → 拖拽画框
const imgAnnot = await page.evaluate(() => {
  const tiles = Array.from(document.querySelectorAll(".mosaic-tile")).filter((t) =>
    t.querySelector(".mosaic-window-title")?.textContent?.includes("图像"),
  );
  const tile = tiles[0];
  if (!tile) return { found: false };
  const btn = Array.from(tile.querySelectorAll("button")).find((b) => b.title?.includes("标注模式"));
  if (!btn) return { found: false, noBtn: true };
  btn.click();
  return { found: true };
});
await page.waitForTimeout(300);
// 取坐标：只在图像真正露出来的那一块里找——图像包围盒 ∩ 面板内容区 ∩ 视口。
// 落点必须直接命中图像（不是浮在上面的工具条控件），且整段拖拽矩形的四角+中心
// 都要落在图像上（U2 后画布更高，图像在面板里垂直居中，浮动工具条可能叠进路径）。
// 找不到就重试（面板可能因 pack 加载重挂载导致布局变动）。
const DRAG = { dx: 40, dy: 30 };
let wrapBox = null;
let pt = null;
for (let attempt = 0; attempt < 8 && !pt; attempt++) {
  const found = await page.evaluate((drag) => {
    const img = document.querySelector('[data-panel-type="image"] [data-media-kind="image"][data-pts-us]');
    const wrap = img?.parentElement;
    const body = wrap?.closest(".mosaic-window-body");
    if (!img || !wrap || !body) return null;
    const a = wrap.getBoundingClientRect();
    const b = body.getBoundingClientRect();
    const top = Math.max(a.top, b.top, 0);
    const bottom = Math.min(a.bottom, b.bottom, window.innerHeight);
    const left = Math.max(a.left, b.left, 0);
    const right = Math.min(a.right, b.right, window.innerWidth);
    const box = { x: a.left, y: a.top, w: a.width, h: a.height };
    if (bottom - top < 100) return { box, pt: null };
    const x = left + (right - left) * 0.5;
    const clear = (px, py) => document.elementFromPoint(px, py) === img;
    for (let y = top + 36; y + drag.dy + 8 < bottom; y += 6) {
      const x0 = x - 12, x1 = x + drag.dx + 12, y0 = y - 6, y1 = y + drag.dy + 6;
      const probes = [
        [x, y],
        [x0, y0], [x1, y0], [x0, y1], [x1, y1],
        [(x0 + x1) / 2, (y0 + y1) / 2],
        [x, y + drag.dy / 2], [x + drag.dx / 2, y],
      ];
      if (probes.every(([px, py]) => clear(px, py))) return { box, pt: { x, y } };
    }
    return { box, pt: null };
  }, DRAG);
  if (found?.pt) {
    wrapBox = found.box;
    pt = found.pt;
  } else {
    await page.waitForTimeout(600);
  }
}
if (!pt) console.log("  warn: 图像上没找到可以拖拽画框的位置（布局变动）");
const hitOk = !!pt;
const drawOk = wrapBox && hitOk
  ? await (async () => {
      // 真实鼠标操作（事件间有间隔，避免 React 闭包读到旧 drawing 状态）
      await page.waitForTimeout(250);
      await page.mouse.move(pt.x, pt.y);
      await page.waitForTimeout(120);
      await page.mouse.down();
      await page.waitForTimeout(250);
      await page.mouse.move(pt.x + DRAG.dx * 0.4, pt.y + DRAG.dy * 0.4, { steps: 4 });
      await page.waitForTimeout(250);
      await page.mouse.move(pt.x + DRAG.dx, pt.y + DRAG.dy, { steps: 4 });
      await page.waitForTimeout(250);
      await page.mouse.up();
      await page.waitForTimeout(400);
      return { ok: true };
    })()
  : { err: "no image wrap" };
await page.waitForTimeout(500);
const dbgState = await page.evaluate(() => {
  const tiles = Array.from(document.querySelectorAll(".mosaic-tile")).filter((t) =>
    t.querySelector(".mosaic-window-title")?.textContent?.includes("图像"),
  );
  const tile = tiles[0];
  if (!tile) return { color: null, divs: 0, noTile: true };
  const btn = Array.from(tile.querySelectorAll("button")).find((b) => b.title?.includes("标注模式"));
  const divs = tile.querySelectorAll(".xv-annotate-box").length;
  return { color: btn ? getComputedStyle(btn).color : null, divs };
});
console.log("  dbg:", JSON.stringify(dbgState));
const boxesDrawn = await page.evaluate(() => {
  const tiles = Array.from(document.querySelectorAll(".mosaic-tile")).filter((t) =>
    t.querySelector(".mosaic-window-title")?.textContent?.includes("图像"),
  );
  const tile = tiles[0];
  if (!tile) return null;
  const btn = Array.from(tile.querySelectorAll("button")).find((b) => b.textContent?.includes("标注"));
  return btn?.textContent ?? null;
});
console.log("Image 标注:", JSON.stringify(imgAnnot), JSON.stringify(drawOk), "wrap:", JSON.stringify(wrapBox), "按钮:", boxesDrawn);

// 2) TF 窗口：功能面板窗口打开 → 树形帧列表
await page.locator('[data-window-switch="panels"]').click();
await page.waitForTimeout(200);
await page.locator('[data-panel-tool="tf"]').click();
await page.waitForTimeout(1200);
const tf = await page.evaluate(() => {
  const tiles = Array.from(document.querySelectorAll(".mosaic-tile")).filter((t) =>
    t.querySelector(".mosaic-window-title")?.textContent === "TF 坐标系",
  );
  if (!tiles[0]) return { found: false };
  const txt = tiles[0].textContent ?? "";
  // drive 的 TF 树：map → base_link → {lidar, camera_front/rear/left/right}；/tf_static：base_link → imu
  return { found: true, hasMap: txt.includes("map"), hasBase: txt.includes("base_link"), hasMs: /ms/.test(txt) };
});
console.log("TF 窗口:", JSON.stringify(tf));

// 3) Plot 游标：悬停 canvas → 出现数值
const plotHover = await page.evaluate(() => {
  const c = document.querySelector('canvas[data-plot="1"]');
  if (!c) return { found: false };
  const r = c.getBoundingClientRect();
  c.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + 40 }));
  return { found: true };
});
await page.waitForTimeout(600);
const plotPx = await page.evaluate(() => {
  const c = document.querySelector('canvas[data-plot="1"]');
  const ctx = c.getContext("2d");
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  let colored = 0;
  for (let i = 0; i < d.length; i += 400) if (d[i] > 100 || d[i + 2] > 100) colored++;
  return colored;
});
console.log("Plot 游标悬停:", JSON.stringify(plotHover), "彩色像素:", plotPx);

console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok = tf.found && tf.hasMap && tf.hasBase && plotHover.found && plotPx > 0 && imgAnnot.found && boxesDrawn?.includes("1") && errors.length === 0;
console.log(ok ? "OK TF/Plot 游标/Image 标注通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
