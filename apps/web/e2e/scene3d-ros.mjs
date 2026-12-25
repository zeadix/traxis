/**
 * A4 端到端：3D 面板能选 ROS 标准消息，并把它们画成图元。
 *
 * 此前 3D 面板的通道下拉只列 JSON 与点云通道；面板里虽有处理 ROS 消息的代码，
 * 但只针对主通道，而且下拉里选不到，所以那条路径从未在界面上走通过。
 *
 * 用入库的 ROS 样例（apps/web/public/ros-samples/，见 tests/ros/README.md）：
 *   misc-ros2    LaserScan、Path、OccupancyGrid、TFMessage 各 1 条
 *   markers-ros2 MarkerArray（11 种标记类型）
 */
import { chromium } from "playwright";
import { addCanvasHelper } from "./helpers/canvas.mjs";
import { packageAvailable } from "./lib/pkg.mjs";

const BASE = "http://localhost:5183";
const PKG_MISC = "/ros-samples/misc-ros2";
const PKG_MARKERS = "/ros-samples/markers-ros2";

if (!(await packageAvailable(BASE, PKG_MISC)) || !(await packageAvailable(BASE, PKG_MARKERS))) {
  console.log("SKIP 3D ROS 用例：ros-samples 不可访问（样例应随仓库分发）");
  process.exit(0);
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
let failed = 0;
process.on("uncaughtException", (e) => {
  console.log(`FAIL 用例执行中断：${String(e).slice(0, 200)}（此前已有 ${failed} 项未通过）`);
  process.exit(1);
});
const check = (label, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${detail ? `  ${detail}` : ""}`);
};

const SELECT = "select[data-scene-channel]";

async function open(pkg) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
addCanvasHelper(page);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 180)));
  await page.goto(`${BASE}/?pkg=${pkg}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    (sel) => (document.querySelector(sel)?.options.length ?? 0) >= 2,
    SELECT,
    { timeout: 60000 },
  );
  await page.waitForTimeout(800);
  return { page, errors };
}

/** 场景通道下拉里各选项的通道短名（形如 "[0] scan · sensor_msgs/msg/LaserScan" → "scan"）。 */
const options = (page) =>
  page.evaluate(
    (sel) =>
      Array.from(document.querySelector(sel).options)
        .slice(1)
        .map((o) => o.textContent.trim().split(" · ")[0].replace(/^\[\d+\] /, "")),
    SELECT,
  );

/** 面板统计栏里的各个数量。 */
const stats = (page) =>
  page.evaluate(() => {
    const text = document.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? "";
    const n = (re) => Number(text.match(re)?.[1] ?? NaN);
    const lines = n(/线 (\d+)/);
    const cubes = n(/盒 (\d+)/);
    const spheres = n(/球 (\d+)/);
    const cylinders = n(/柱 (\d+)/);
    const arrows = n(/箭头 (\d+)/);
    const texts = n(/文字 (\d+)/);
    return {
      text,
      lines, cubes, spheres, cylinders, arrows, texts,
      // ROS Marker 的 POINTS 并进点缓冲后，统计里多一段「点 N」
      points: n(/点 (\d+)/),
      primitives: lines + cubes + spheres + cylinders + arrows + texts,
      ros: n(/ROS 消息 (\d+)/),
      channels: Number(text.match(/(\d+) 通道/)?.[1] ?? 1),
    };
  });

/** 在通道下拉里选一个通道（切换场景通道）。 */
async function pick(page, name) {
  await page.evaluate(
    ({ sel, name }) => {
      const s = document.querySelector(sel);
      // 按通道短名精确匹配（"/map" 不会误中别的选项）
      const short = name.replace(/^\//, "");
      const opt = Array.from(s.options).find((o) => o.textContent.trim().split(" · ")[0].replace(/^\[\d+\] /, "") === short);
      if (!opt) throw new Error(`下拉里没有 ${name}`);
      s.value = opt.value;
      s.dispatchEvent(new Event("change", { bubbles: true }));
    },
    { sel: SELECT, name },
  );
  await page.waitForTimeout(1500);
  return stats(page);
}

/** 3D 画布上「有颜色」的像素数（网格和背景都是灰色，不饱和；与主题无关）。 */
const coloredPixels = (page) =>
  page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
    );
    const c = tile.querySelector("canvas");
    let ctx = null;
    try {
      // H4：后端无关像素读取（WebGL2 readPixels / 2D getImageData）
      const g = c.getContext("webgl2");
      if (g) {
        const dd = new Uint8Array(c.width * c.height * 4);
        g.readPixels(0, 0, c.width, c.height, g.RGBA, g.UNSIGNED_BYTE, dd);
        let n = 0;
        for (let i = 0; i < dd.length; i += 4) {
          const mx = Math.max(dd[i], dd[i + 1], dd[i + 2]);
          if (mx > 80 && mx - Math.min(dd[i], dd[i + 1], dd[i + 2]) > 60) n++;
        }
        return n;
      }
      ctx = c.getContext("2d");
    } catch {
      return -1; // WebGPU 画布读不了像素
    }
    if (!ctx) return -1;
    const d = window.__readCanvas(c);
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      const mx = Math.max(d[i], d[i + 1], d[i + 2]);
      if (mx > 80 && mx - Math.min(d[i], d[i + 1], d[i + 2]) > 60) n++;
    }
    return n;
  });

/** 打开 3D 面板的设置抽屉，点场景通道区的某个按钮（全选 / 清空）。 */
async function sceneChannelsButton(page, label) {
  await page.locator(".xv-panel-kind--scene3d .xv-panel-settings-btn").click();
  const drawer = page.locator('.xv-settings-drawer[data-editing="scene3d"]');
  await drawer.getByRole("button", { name: label, exact: true }).click();
  await page.waitForFunction(() => /ROS 消息 3/.test(document.querySelector("[data-scene-stats]")?.dataset.sceneStats));
}

// ───────────────── misc-ros2：LaserScan / Path / OccupancyGrid ─────────────────
{
  const { page, errors } = await open(PKG_MISC);
  const opts = await options(page);
  check("ROS 场景消息出现在 3D 面板的通道下拉里", ["scan", "path", "map"].every((n) => opts.includes(n)), opts.join(" | "));
  check("不出图元的 ROS 消息（TFMessage）不在下拉里", !opts.includes("tf"));

  const initial = await stats(page);
  check("默认绑定到第一个 ROS 场景通道，场景非空", initial.ros === 1 && initial.primitives > 0, initial.text.slice(0, 110));

  const scan = await pick(page, "/scan");
  check("LaserScan：画成折线", scan.ros === 1 && scan.lines >= 1, scan.text.slice(0, 90));
  const scanPixels = await coloredPixels(page);
  check("LaserScan：画布上确实画出了彩色的线", scanPixels > 100, `彩色像素 ${scanPixels}`);

  const path = await pick(page, "/path");
  check("Path：画成折线，末端标出点数", path.ros === 1 && path.lines >= 1 && path.texts >= 1, path.text.slice(0, 90));

  const map = await pick(page, "/map");
  check("OccupancyGrid：画成栅格方块", map.ros === 1 && map.cubes > 0, map.text.slice(0, 90));

  // 多通道合成：三条消息同屏
  await sceneChannelsButton(page, "全选");
  const all = await stats(page);
  check(
    "三条 ROS 消息合成到同一个场景",
    all.ros === 3 && all.channels === 3 && all.lines >= scan.lines && all.cubes >= map.cubes && all.texts >= path.texts,
    all.text.slice(0, 130),
  );
  check("misc-ros2：无页面错误", errors.length === 0, errors.slice(0, 2).join("；"));
  await page.close();
}

// ───────────────── markers-ros2：MarkerArray 的各种标记类型 ─────────────────
{
  const { page, errors } = await open(PKG_MARKERS);
  const m = await stats(page);
  check(
    "MarkerArray：箭头、方块、球、圆柱、线、文字都画了出来",
    m.ros === 1 && m.arrows >= 1 && m.cubes > 1 && m.spheres > 1 && m.cylinders >= 1 && m.lines >= 1 && m.texts >= 1,
    m.text.slice(0, 150),
  );
  // R10-7：POINTS 原先只写进了 points3d，场景解析器不画——11 种标记类型里只有它不出图元
  check("MarkerArray：POINTS 画成点", m.points >= 1, `点 ${m.points}`);
  const pixels = await coloredPixels(page);
  check("MarkerArray：画布上有彩色内容", pixels > 100, `彩色像素 ${pixels}`);
  check("markers-ros2：无页面错误", errors.length === 0, errors.slice(0, 2).join("；"));
  await page.close();
}

await browser.close();
console.log(failed ? `FAIL 3D 面板的 ROS 支持：${failed} 项未通过` : "OK 3D 面板支持 ROS 标准消息（LaserScan / Path / OccupancyGrid / MarkerArray：可选、出图元、多通道合成）");
process.exit(failed ? 1 : 0);
