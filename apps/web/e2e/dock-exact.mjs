/**
 * 「预览即落点」全覆盖（自研 Dock 引擎）。
 *
 * 预览框不是「目标当前矩形对半」这种几何估计，而是「真做这次落子」后源面板在结果布局里的
 * 矩形（DockLayout.simulateDropRect：同一套 applyDrop + 固定高度适配 + 布局规划）。
 * 这里逐个覆盖「落子后目标的矩形会变」的场景，断言预览与松手后的实际矩形像素级一致：
 *  ① 同父平行重排：被拖面板占目标原矩形的一半，其余兄弟尺寸不变（源的空间由紧邻继承）；
 *  ② 相邻边落点 = 无操作：拖拽进行中但没有预览，松手布局零变化；
 *  ③ 目标在源的兄弟子树内：源一走，目标所在的子树撑满，目标的矩形先变了；
 *  ④ 固定高度（时间轴）参与：落子后由固定高度适配重排权重。
 *
 * 跑在 /samples/drive 的默认规则布局上（&layout=default）：2×2 相机、image-4（图像 · image_color）
 * 与 plot-2 同列——「图像」即 image-4。
 */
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

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`); };

const innerLeaf = (id) => page.locator(`[data-xv-workspace] [data-dock-leaf="${id}"]`);
const outerLeaf = (id) => page.locator(`.xv-mosaic--outer [data-dock-leaf="${id}"]`);
const titleOf = (loc) => loc.locator(".mosaic-window-toolbar .mosaic-window-title");
const r1 = (o) => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? +v.toFixed(1) : v]));
const box = async (loc) => { const b = await loc.boundingBox(); return b ? { x: b.x, y: b.y, w: b.width, h: b.height } : null; };
const near = (a, b, tol) => !!a && !!b && ["x", "y", "w", "h"].every((k) => Math.abs(a[k] - b[k === "w" ? "width" : k === "h" ? "height" : k]) <= tol);
const previewBox = () => page.evaluate(() => {
  const el = document.querySelector("[data-dock-preview]");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { intent: el.getAttribute("data-dock-intent"), position: el.getAttribute("data-dock-position"), x: r.x, y: r.y, w: r.width, h: r.height };
});
const leafRects = () => page.evaluate(() =>
  JSON.stringify([...document.querySelectorAll("[data-dock-leaf]")].map((e) => [e.getAttribute("data-dock-leaf"), (() => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map((v) => +v.toFixed(2)); })()])));
const idUnion = () => page.evaluate(() => [...document.querySelectorAll("[data-dock-leaf]")].map((e) => e.getAttribute("data-dock-leaf")).sort().join(","));

/** 按住源标题栏拖到目标点，返回稳定后的预览框（不松手）。 */
async function dragTo(src, tx, ty) {
  const s = await titleOf(src).boundingBox();
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(tx, ty, { steps: 10 });
  await page.waitForTimeout(260); // 预览框 140ms 位形过渡
  return previewBox();
}
const release = async () => { await page.mouse.up(); await page.waitForTimeout(500); };

// Use a standalone utility as the outer drag source.
await page.locator('[data-window-switch="settings"]').click();
await page.locator('.mosaic-tab-bar:has([data-dock-tab-id="settings"]) .xv-win-controls button').nth(1).click();
await outerLeaf("settings").waitFor();
const ids0 = await idUnion();

// ---- ① 同父平行重排：camera 0 → camera 2 左边缘（同一行 [camera 0, camera 1, camera 2]）----
{
  const v0 = await box(innerLeaf("video-0"));
  const v1 = await box(innerLeaf("video-1"));
  const v2 = await box(innerLeaf("video-2"));
  // 预览 = camera 2 原分配区域的左半，再扣除左右各 4px 的磁贴间距
  const pv = await dragTo(innerLeaf("video-0"), v2.x + v2.w * 0.15, v2.y + v2.h * 0.5);
  check("① 预览 = camera 2 原区域的左半", pv?.intent === "split" && pv?.position === "left" && near(pv, { x: v2.x, y: v2.y, width: v2.w / 2 - 4, height: v2.h }, 2), JSON.stringify(r1(pv)));
  await release();
  const f0 = await box(innerLeaf("video-0"));
  const f1 = await box(innerLeaf("video-1"));
  const f2 = await box(innerLeaf("video-2"));
  check("① 落点 = 预览（≤ 2px）", near(f0, { x: pv?.x, y: pv?.y, width: pv?.w, height: pv?.h }, 2), JSON.stringify(r1(f0)));
  // camera 1 继承 camera 0 腾出的整块区域（宽度 = 原宽 + 源宽 + 间距），左缘不动；
  // camera 2 保留原矩形的右半（右缘不动）
  check("① 无关兄弟尺寸稳定：camera 1 继承源的空间、camera 2 右半保持",
    Math.abs(f1.x - v0.x) <= 2 && Math.abs(f1.w - (v1.w + v0.w + 8)) <= 3 &&
    Math.abs(f2.x + f2.w - (v2.x + v2.w)) <= 2 && Math.abs(f2.w - (v2.w / 2 - 4)) <= 3 && Math.abs(f2.h - v2.h) <= 1,
    JSON.stringify({ v1: r1(v1), f1: r1(f1), v2: r1(v2), f2: r1(f2) }));

  // ---- ② 相邻边落点 = 无操作：camera 0 已是 camera 2 的左邻，再拖到 camera 2 左边缘 ----
  const before = await leafRects();
  const t = await box(innerLeaf("video-2"));
  const pv2 = await dragTo(innerLeaf("video-0"), t.x + t.w * 0.15, t.y + t.h * 0.5);
  const during = await page.evaluate(() => ({
    preview: !!document.querySelector("[data-dock-preview]"),
    ghost: !!document.querySelector("[data-dock-ghost]"),
    dragging: document.body.classList.contains("xv-dock-dragging"),
  }));
  check("② 拖拽进行中但没有预览（已在目标左侧）", during.dragging && during.ghost && !during.preview && pv2 === null, JSON.stringify(during));
  await release();
  check("② 松手后布局零变化", (await leafRects()) === before);
}

// ---- ③ 目标在源的兄弟子树内：Plot → 图像 右边缘 ----
{
  const img = await box(innerLeaf("image-4"));
  const pv = await dragTo(innerLeaf("plot-2"), img.x + img.w * 0.85, img.y + img.h * 0.5);
  check("③ 预览按落子后的结果计算：Plot 一走，图像所在行撑满整列，预览比图像当前高度还高",
    pv?.intent === "split" && pv?.position === "right" && pv.h > img.h * 1.5, JSON.stringify({ pv: r1(pv), img: r1(img) }));
  await release();
  const f = await box(innerLeaf("plot-2"));
  const imgAfter = await box(innerLeaf("image-4"));
  check("③ 落点 = 预览（≤ 2px）", near(f, { x: pv?.x, y: pv?.y, width: pv?.w, height: pv?.h }, 2), JSON.stringify(r1(f)));
  check("③ 旧估计（图像当前矩形的一半）会差出 40px 以上", imgAfter.h > img.h * 1.5 && Math.abs(pv.h - img.h / 2) > 40,
    `预览高 ${pv?.h.toFixed(1)} vs 旧估计 ${(img.h / 2).toFixed(1)}`);
}

// ---- ④ 固定高度参与：外层「设置」视图 → 时间轴上边缘 ----
{
  const tl = await box(outerLeaf("timeline"));
  // 外层视图顶部是 34px 标签轨（落在轨上会解析为合并 Tab），落点取内容区的上沿带
  const pv = await dragTo(outerLeaf("settings"), tl.x + tl.w * 0.5, tl.y + 34 + 12);
  check("④ 预览意图 = 时间轴上方", pv?.intent === "split" && pv?.position === "top", JSON.stringify(r1(pv)));
  await release();
  const f = await box(outerLeaf("settings"));
  const tlAfter = await box(outerLeaf("timeline"));
  check("④ 落点 = 预览（≤ 3px，含时间轴固定高度适配）", near(f, { x: pv?.x, y: pv?.y, width: pv?.w, height: pv?.h }, 3), JSON.stringify({ final: r1(f) }));
  check("④ 时间轴保持固定高度", Math.abs(tlAfter.h - tl.h) <= 1, `${tl.h.toFixed(1)} → ${tlAfter?.h.toFixed(1)}`);
}

const ids1 = await idUnion();
check("面板集合守恒（零消失）", ids0 === ids1);
check("无页面错误", errors.length === 0, errors.slice(0, 3).join(" | "));

const ok = results.every(Boolean);
console.log(ok ? `OK 预览即落点全覆盖通过（${results.length} 项）` : `FAIL（${results.filter((r) => !r).length} 项未过）`);
await browser.close();
process.exit(ok ? 0 : 1);
