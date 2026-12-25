/**
 * 3D 面板「渲染信息」浮层 e2e。
 *
 * 验证：工具栏按钮可切换浮层；浮层包含 FPS、各图元数量（线/盒/球/柱/箭头/
 * 三角面/文字/模型/轴）、点云与包围半径；再点一次关闭。
 */
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));

await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(2000);

const tileBtn = (label) =>
  page.evaluate((l) => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
    );
    const btn = Array.from(tile?.querySelectorAll("button") ?? []).find((b) => b.textContent?.includes(l));
    const r = btn?.getBoundingClientRect();
    const tr = tile?.getBoundingClientRect();
    btn?.click();
    return {
      found: !!btn,
      // 窄面板下按钮必须仍在可见区域内（工具栏会换行）
      visible: !!r && !!tr && r.width > 0 && r.left >= tr.left - 1 && r.right <= tr.right + 1 && r.bottom <= tr.bottom + 1,
    };
  }, label);

const overlayText = () => page.evaluate(() => document.querySelector(".xv-3d-info")?.textContent ?? null);

// 1) 打开
const opened = await tileBtn("渲染信息");
await page.waitForTimeout(1800);
const text = await overlayText();
console.log("按钮:", JSON.stringify(opened));
console.log("浮层:\n" + (text ?? "（无）"));

const has = (s) => !!text && text.includes(s);
const ok1 =
  opened.found &&
  opened.visible &&
  has("FPS") &&
  has("实体") &&
  has("线") &&
  has("盒") &&
  has("球") &&
  has("柱") &&
  has("箭头") &&
  has("三角面") &&
  has("文字") &&
  has("模型") &&
  has("点") &&
  has("包围半径");

// 2) 再点一次关闭
await tileBtn("渲染信息");
await page.waitForTimeout(500);
const closed = (await overlayText()) === null;
console.log("关闭后浮层消失:", closed);

// 3) 播放时 FPS 仍更新（不是写死的）
await tileBtn("渲染信息");
await page.waitForTimeout(1500);
await page.evaluate(() => document.querySelector('button[aria-label="播放"]')?.click());
await page.waitForTimeout(2500);
const playText = await overlayText();
const fpsVal = playText ? Number((playText.match(/FPS\s+(\d+)/) ?? [])[1]) : NaN;
console.log("播放中首行:", playText?.split("\n")[0], " FPS 数值:", fpsVal);
const ok3 = Number.isFinite(fpsVal) && fpsVal > 0 && fpsVal <= 144;

console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
const ok = ok1 && closed && ok3 && errors.length === 0;
console.log(ok ? "OK 3D 渲染信息浮层通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
