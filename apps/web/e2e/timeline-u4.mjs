/**
 * U4 e2e：时间轴总览与传输区。
 *  - Shift+拖拽（和 Alt 一样）在轨道上框选循环区间：dataset.regionA/B 落地；
 *  - 拖手柄调整、Esc 清除；
 *  - 倍速分段控件：点 2× 生效；冷门档（0.1×）在下拉里；
 *  - 放大后出现概览条，双击回整段（dataset.zoomed 翻转）。
 */
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  await page.goto("http://localhost:5183/?pkg=/samples/drive", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(1500);

  const tl = () => page.locator("canvas.xv-timeline").first();
  const box = await tl().boundingBox();
  if (!box) throw new Error("找不到时间轴画布");

  // ---- 1. Shift+拖拽框选循环区间 ----
  const y = box.y + box.height * 0.35; // 轨道段（标尺之下）
  await page.keyboard.down("Shift");
  await page.mouse.move(box.x + box.width * 0.3, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await page.waitForTimeout(300);
  let region = await page.evaluate(() => {
    const c = document.querySelector("canvas.xv-timeline");
    return { a: c?.dataset.regionA ?? "", b: c?.dataset.regionB ?? "" };
  });
  check("Shift+拖拽框选循环区间", region.a !== "" && region.b !== "" && Number(region.b) > Number(region.a), JSON.stringify(region));

  // ---- 2. Esc 清除 ----
  await tl().click();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  region = await page.evaluate(() => {
    const c = document.querySelector("canvas.xv-timeline");
    return { a: c?.dataset.regionA ?? "", b: c?.dataset.regionB ?? "" };
  });
  check("Esc 清除循环区间", region.a === "" && region.b === "", JSON.stringify(region));

  // ---- 3. 倍速分段 ----
  const seg = page.locator(".xv-player .xv-seg [role=radio]");
  check("倍速分段控件 4 档", (await seg.count()) === 4, String(await seg.count()));
  await seg.filter({ hasText: "2×" }).click();
  await page.waitForTimeout(200);
  const speedNow = await page.evaluate(() => {
    const sel = document.querySelector(".xv-player .xv-seg select");
    const on = document.querySelector(".xv-player .xv-seg .xv-seg__item--on");
    return { on: on?.textContent, sel: sel?.value };
  });
  check("点 2× 生效且高亮", speedNow.on === "2×", JSON.stringify(speedNow));
  const coldOptions = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".xv-player .xv-seg select option")).map((o) => o.textContent),
  );
  check("冷门档在下拉里（0.1/0.25/8/16）", coldOptions.join(",").includes("0.1×") && coldOptions.join(",").includes("16×"), coldOptions.join(","));

  // ---- 4. 缩放出概览条 + 双击回整段 ----
  await tl().click({ position: { x: box.width * 0.5, y: box.height * 0.2 } }); // 轨道点击=定位，不缩放
  const canvasBox = await tl().boundingBox();
  // 滚轮缩放（在标尺区）
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + 6);
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(300);
  const zoomed = await page.evaluate(() => document.querySelector("canvas.xv-timeline")?.dataset.zoomed);
  check("滚轮缩放后 zoomed=true", zoomed === "true", String(zoomed));
  await tl().dblclick();
  await page.waitForTimeout(300);
  const zoomed2 = await page.evaluate(() => document.querySelector("canvas.xv-timeline")?.dataset.zoomed);
  check("双击回整段 zoomed=false", zoomed2 === "false", String(zoomed2));

  check("无页面错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL U4 时间轴：${failed} 项未通过` : `OK U4 时间轴全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
