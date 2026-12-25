/**
 * 面板状态随布局保存 e2e（B3）。
 *
 * B2 已把 Plot 曲线清单与 Log 过滤写进布局；这里补另外三样，验收都是「刷新后保持」：
 *   - 3D 相机视角（cameraStore → localStorage，含拖动后写入、刷新后读回）
 *   - Plot 的「独立轴」开关（随曲线清单进设置）
 *   - 图像标注框（百分比坐标，面板宽度变了也跟着缩放）
 *
 * 跑在 /samples/drive 的默认规则布局上：&layout=default 只用来在干净档案里生成初始布局
 * （独立窗格，含独立的图像 · image_color 面板；随包布局里图像是页签组的隐藏页，没有 img 可画标注），
 * 之后的刷新验证一律走普通 URL——「刷新后保持」要验证的是持久化路径，不是默认布局重建。
 */
import { chromium } from "playwright";

const URL = process.env.APP_URL || "http://localhost:5183/?pkg=/samples/drive&theme=dark";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};
const tileEl = (title) =>
  page.evaluateHandle(
    (t) =>
      Array.from(document.querySelectorAll(".mosaic-tile"))
        .filter((x) => !x.querySelector(".mosaic-tile"))
        .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith(t)),
    title,
  );

try {
  await page.goto(`${URL}&layout=default`, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(2500);
  await page.waitForFunction((k) => localStorage.getItem(k) !== null, "xv-layout:/samples/drive", { timeout: 30000 });
  await page.goto(URL, { waitUntil: "domcontentloaded" }); // 换普通 URL：之后的刷新走持久化路径
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(2500);

  // ---- 1. 3D 相机视角：拖动旋转 → 写进 localStorage；刷新后还在，且再次拖动仍更新同一份 ----
  const canvas = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith("3D 场景"));
    const c = el?.querySelector("canvas");
    if (!c) return null;
    const r = c.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  check("3D 面板有画布", !!canvas);
  if (canvas) {
    const camEntry = () =>
      page.evaluate(() => {
        const all = JSON.parse(localStorage.getItem("xv-cameras") ?? "{}");
        const e = Object.values(all)[0];
        return e ? { yaw: e.camera.yaw, moved: !!e.moved, n: Object.keys(all).length } : null;
      });
    await page.mouse.move(canvas.x, canvas.y);
    await page.mouse.down();
    await page.mouse.move(canvas.x + 120, canvas.y - 40, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(800); // 写入有 400ms 合并窗
    const before = await camEntry();
    check("拖动旋转后相机写进 localStorage", before !== null && before.moved, JSON.stringify(before));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
    await page.waitForTimeout(3000);
    const after = await camEntry();
    check("刷新后相机条目还在", after !== null && Math.abs(after.yaw - (before?.yaw ?? 0)) < 1e-9, JSON.stringify(after));
    // 刷新后再拖动：恢复的相机继续更新（不是重置后再记）
    const c2 = await page.evaluate(() => {
      const el = Array.from(document.querySelectorAll(".mosaic-tile"))
        .filter((x) => !x.querySelector(".mosaic-tile"))
        .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith("3D 场景"));
      const r = el?.querySelector("canvas")?.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    });
    await page.mouse.move(c2.x, c2.y);
    await page.mouse.down();
    await page.mouse.move(c2.x - 80, c2.y, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(800);
    const rotated = await camEntry();
    check("刷新后再旋转仍更新同一份相机", rotated !== null && Math.abs(rotated.yaw - (after?.yaw ?? 0)) > 1e-6, JSON.stringify(rotated));
  }

  // ---- 2. Plot「独立轴」：开关随曲线清单持久化 ----
  const ownAxis = page.getByRole("button", { name: "独立轴", exact: true }).first();
  await ownAxis.click();
  await page.waitForTimeout(400);
  check("点「独立轴」生效", (await ownAxis.getAttribute("aria-pressed")) === "true");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(2500);
  check("刷新后「独立轴」保持", (await ownAxis.getAttribute("aria-pressed")) === "true");

  // ---- 3. 图像标注框：画一个框 → 百分比坐标；刷新后还在 ----
  const imgBox = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith("图像"));
    const img = el?.querySelector("img");
    if (!img) return null;
    // 窗格会裁掉内容（mosaic 固定分栏）：wrapper 矩形可能伸出窗格、压在相邻窗格的像素上。
    // 取 wrapper 与窗格矩形的交集，拖动只落在这里。
    const r = img.parentElement.getBoundingClientRect();
    const t = el.getBoundingClientRect();
    const top = Math.max(r.top, t.top) + 8;
    const bottom = Math.min(r.bottom, t.bottom) - 8;
    return { x: r.left, y: top, w: r.width, h: bottom - top };
  });
  check("图像面板有已加载的图", !!imgBox && imgBox.w > 50 && imgBox.h > 60, JSON.stringify(imgBox));
  if (imgBox) {
    const imgTile = await tileEl("图像");
    await imgTile.asElement().evaluate((el) => Array.from(el.querySelectorAll("button")).find((b) => b.textContent.startsWith("标注"))?.click());
    await page.waitForTimeout(200);
    await page.mouse.move(imgBox.x + imgBox.w * 0.2, imgBox.y + imgBox.h * 0.25);
    await page.mouse.down();
    await page.mouse.move(imgBox.x + imgBox.w * 0.6, imgBox.y + imgBox.h * 0.7, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    const drawn = await page.evaluate(() => {
      const el = Array.from(document.querySelectorAll(".mosaic-tile"))
        .filter((x) => !x.querySelector(".mosaic-tile"))
        .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith("图像"));
      const b = el?.querySelector(".xv-annotate-box");
      return b ? { count: el.querySelectorAll(".xv-annotate-box").length, left: b.style.left, top: b.style.top } : null;
    });
    check("画出标注框（百分比定位）", drawn?.count === 1 && drawn.left.endsWith("%") && drawn.top.endsWith("%"), JSON.stringify(drawn));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
    await page.waitForTimeout(2500);
    const afterReload = await page.evaluate(() => {
      const el = Array.from(document.querySelectorAll(".mosaic-tile"))
        .filter((x) => !x.querySelector(".mosaic-tile"))
        .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith("图像"));
      const b = el?.querySelector(".xv-annotate-box");
      return b ? { count: el.querySelectorAll(".xv-annotate-box").length, left: b.style.left } : { count: 0 };
    });
    check("刷新后标注框还在", afterReload.count === 1, JSON.stringify(afterReload));

    // 清除也持久化：清掉后刷新，仍是 0 个
    const imgTile2 = await tileEl("图像");
    await imgTile2.asElement().evaluate((el) => Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "清除")?.click());
    await page.waitForTimeout(400);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
    await page.waitForTimeout(2500);
    const cleared = await page.evaluate(() => {
      const el = Array.from(document.querySelectorAll(".mosaic-tile"))
        .filter((x) => !x.querySelector(".mosaic-tile"))
        .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.startsWith("图像"));
      return el ? el.querySelectorAll(".xv-annotate-box").length : -1;
    });
    check("清除标注后刷新不再出现", cleared === 0, `刷新后 ${cleared} 个`);
  }

  console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 面板状态保存：${failed} 项未通过` : `OK 面板状态保存全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
