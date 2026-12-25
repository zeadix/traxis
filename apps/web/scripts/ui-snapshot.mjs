/**
 * 界面截图：固定的几个界面、固定的视口与主题，供界面改动前后逐像素比对。
 *
 * 涉及全站的改动（设计令牌、按钮、图标、表单控件）每做一步就拍一次，和上一步的比：
 * 预期之外的像素差异就是顺手改坏了东西。页面停在起始时刻、不播放，画面可重现。
 *
 * 用法：node scripts/ui-snapshot.mjs <输出目录>
 *   需要开发服务器（默认 http://localhost:5183）和 /samples/drive、ros-samples。
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { auditDevServer } from "./audit-devserver.mjs";
import { fileURLToPath } from "node:url";

const BASE = process.env.XV_BASE ?? "http://localhost:5183";
const out = process.argv[2];
if (!out) {
  console.log("用法：node scripts/ui-snapshot.mjs <输出目录>");
  process.exit(2);
}
mkdirSync(out, { recursive: true });

// 开发服务器给的模块必须是磁盘上的代码，否则截图比对的是另一个版本
{
  const served = await auditDevServer(fileURLToPath(new URL("../src", import.meta.url)), BASE);
  if (served.stale.length || served.unreachable.length) {
    for (const s of served.stale) console.log(`  过期模块 ${s}`);
    console.log("FAIL 开发服务器提供的模块与磁盘源码不一致，先跑 npm run check:devserver");
    process.exit(1);
  }
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const PKG_DRIVE = "/samples/drive";
const PKG_MISC = "/ros-samples/misc-ros2";
const PKG_IMAGE = "/ros-samples/images-ros2";
const PKG_PLOT = "/ros-samples/simple-ros1";

/** 打开一个包，等首屏稳定。 */
async function open(pkg, theme) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  await page.goto(`${BASE}/?pkg=${pkg}&theme=${theme}`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => {});
  // 等 3D 场景统计出来（场景、TF、按需加载的 pack 都到位）
  await page
    .waitForFunction(() => {
      const s = document.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? "";
      return s.length > 0;
    }, null, { timeout: 90000 })
    .catch(() => {});
  await page.waitForTimeout(2500);
  return page;
}
const snap = (page, name) => page.screenshot({ path: join(out, `${name}.png`) });

const clickText = (page, selector, text) =>
  page.evaluate(
    ({ selector, text }) => {
      const el = Array.from(document.querySelectorAll(selector)).find((b) => b.textContent?.trim() === text);
      if (!el) throw new Error(`找不到文字为「${text}」的 ${selector}`);
      el.click();
    },
    { selector, text },
  );
const clickLabel = (page, label) =>
  page.evaluate((label) => {
    const el = Array.from(document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === label);
    if (!el) throw new Error(`找不到 aria-label 为「${label}」的按钮`);
    el.click();
  }, label);

// 真实数据包的默认工作区：顶栏、菜单、四个面板、时间轴、播放器
for (const theme of ["light", "dark"]) {
  const page = await open(PKG_DRIVE, theme);
  await page.waitForTimeout(3000); // 视频首帧
  await snap(page, `workspace-${theme}`);
  await page.close();
}

// ROS 样例：3D 工具条最全（测量、2D/3D、回中、信息、TF、固定帧）
for (const theme of ["light", "dark"]) {
  const page = await open(PKG_MISC, theme);
  await snap(page, `ros-${theme}`);
  await page.close();
}

// 设置抽屉
{
  const page = await open(PKG_MISC, "light");
  await clickLabel(page, "面板设置");
  await page.waitForTimeout(900);
  await snap(page, "settings-light");
  await page.close();
}

// 菜单弹出层
{
  const page = await open(PKG_MISC, "light");
  await clickText(page, "button", "视图");
  await page.waitForTimeout(400);
  await snap(page, "menu-light");
  await page.close();
}

// TF 坐标系窗口（树形列表）
{
  const page = await open(PKG_MISC, "light");
  await clickText(page, "button", "视图");
  await page.waitForTimeout(200);
  await clickText(page, ".xv-menu-item", "TF 坐标系");
  await page.waitForTimeout(1200);
  await snap(page, "tf-light");
  await page.close();
}

// 图像面板、Plot
for (const [pkg, name] of [[PKG_IMAGE, "image"], [PKG_PLOT, "plot"]]) {
  const page = await open(pkg, "light");
  await snap(page, `${name}-light`);
  await page.close();
}

await browser.close();
console.log(`OK 界面截图已存到 ${out}`);
