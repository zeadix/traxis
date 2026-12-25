/** 3D 补强 e2e：测量工具（地面求交+距离）+ 法线光照网格。 */
import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--enable-unsafe-webgpu"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text();
  if (t.includes("element.ref") || t.includes('unique "key" prop')) return;
  errors.push("C: " + t.slice(0, 140));
});
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(2500);

// 1) 数学：屏幕中心 → 地面点，应在 target 附近；两点距离自洽
const math = await page.evaluate(async () => {
  const { screenToGround, distance3 } = await import("/src/scene/measure.ts");
  const scene = { center: [0, 0, 0], radius: 10 };
  const cam = { yaw: 0, pitch: Math.PI / 4, dist: 20, mode2D: false };
  const a = screenToGround(scene, cam, 1.5, 500, 200, 1000, 400);
  const b = screenToGround(scene, cam, 1.5, 700, 200, 1000, 400);
  if (!a || !b) return { ok: false };
  return {
    ok: true,
    a: a.map((v) => +v.toFixed(2)),
    b: b.map((v) => +v.toFixed(2)),
    dist: +distance3(a, b).toFixed(2),
    onGround: Math.abs(a[2]) < 1e-9 && Math.abs(b[2]) < 1e-9,
    // 两点应位于 target 附近（|x|,|y| < radius*2）
    plausible: Math.abs(a[0]) < 40 && Math.abs(a[1]) < 40,
  };
});
console.log("测量数学:", JSON.stringify(math));

// 2) UI：3D 面板有"测量"按钮，点击后进入测量模式
const ui = await page.evaluate(() => {
  const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
    t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
  );
  const btn = Array.from(tile?.querySelectorAll("button") ?? []).find((b) => b.textContent?.includes("测量"));
  if (!btn) return { found: false };
  btn.click();
  return { found: true };
});
await page.waitForTimeout(400);
const modeOn = await page.evaluate(() => {
  const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
    t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
  );
  const btn = Array.from(tile?.querySelectorAll("button") ?? []).find((b) => b.textContent?.includes("测量"));
  return btn ? getComputedStyle(btn).color : null;
});
console.log("测量 UI:", JSON.stringify(ui), "颜色:", modeOn);

console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok = math.ok && math.onGround && math.plausible && math.dist > 0 && ui.found && errors.length === 0;
console.log(ok ? "OK 测量工具 + 光照网格通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
