/**
 * 轨迹图面板（2D 俯视）能画 ROS 标准消息，画布颜色跟随主题。
 *
 * ROS 场景消息（LaserScan / Path / OccupancyGrid / Marker…）被推荐给 3D 面板之后，
 * 轨迹图默认绑定的也是这些通道——此前它只会把消息当自定义 JSON 解析，选中就报错。
 *
 * 画布本身不认 CSS 变量：这里写进 fillStyle 的 "var(--xv-bg)" 会被忽略，
 * 整块画布按画布默认的黑色涂满（比例尺文字同理看不见）。
 *
 * 样例 apps/web/public/ros-samples/misc-ros2（入库，见 tests/ros/README.md）：
 *   /scan LaserScan 344 个点、/path 3 个点、/map 16×16 栅格（170 格已知）。
 */
import { chromium } from "playwright";
import { packageAvailable } from "./lib/pkg.mjs";

const BASE = "http://localhost:5183";
const PKG = "/ros-samples/misc-ros2";

if (!(await packageAvailable(BASE, PKG))) {
  console.log("SKIP 轨迹图 ROS 用例：ros-samples 不可访问（样例应随仓库分发）");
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

const TILE = "轨迹图";

const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));

// ── 布局换成只有一个轨迹图面板，然后重新打开 ──
await page.goto(`${BASE}/?pkg=${PKG}&theme=light`, { waitUntil: "domcontentloaded" });
// 布局的加载是异步的（本地键先由播种写入，包内 layout.json 随后才到并覆盖）：
// 等包内布局真正应用（出现 3D 场景面板）再改写，否则写入会被包内布局覆盖回去
await page.waitForFunction((pkg) => localStorage.getItem(`xv-layout:${pkg}`) !== null, PKG, { timeout: 60000 });
await page.waitForFunction(
  () => Array.from(document.querySelectorAll(".mosaic-window-title")).some((t) => t.textContent?.includes("3D 场景")),
  { timeout: 60000 },
);
await page.waitForTimeout(300);
const installed = await page.evaluate((pkg) => {
  const key = `xv-layout:${pkg}`;
  const l = JSON.parse(localStorage.getItem(key));
  if (!l?.inner?.windows) return false;
  const id = "trajectory-ros";
  l.inner = { version: 1, windows: { [id]: { id, type: "trajectory", bindId: null, title: "轨迹图" } }, tree: id };
  localStorage.setItem(key, JSON.stringify(l));
  return true;
}, PKG);
check("布局里装进一个轨迹图面板", installed);

await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(
  (title) => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes(title),
    );
    return !!tile?.querySelector("select");
  },
  TILE,
    { timeout: 60000 },
);
// 这个布局里没有别的面板代为下载数据包：轨迹图必须自己把选中通道的 pack 取回来
await waitDrawn("轨迹图自己取回选中通道的数据包并画出来（布局里没有别的面板代为下载）");
await page.waitForTimeout(600);

/** 面板里的选项（通道短名）、当前选中项、状态文字与报错文字。 */
const state = () =>
  page.evaluate((title) => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes(title),
    );
    const sel = tile.querySelector("select");
    const spans = Array.from(tile.querySelectorAll("span")).map((s) => s.textContent ?? "");
    const status = spans.find((t) => t.includes("点 ·")) ?? "";
    return {
      options: Array.from(sel.options).slice(1).map((o) => o.textContent.trim().replace(/^\[\d+\] /, "")),
      selected: sel.options[sel.selectedIndex]?.textContent.trim().replace(/^\[\d+\] /, "") ?? "",
      status,
      points: Number(status.match(/(\d+) 点/)?.[1] ?? NaN),
      boxes: Number(status.match(/(\d+) 框/)?.[1] ?? NaN),
      error: spans.find((t) => /未加载|不能解码|decode|JSON|Unexpected|error/i.test(t)) ?? "",
    };
  }, TILE);

/** 等到面板画出了东西（选中通道所在轨道的 pack 是按需下载的，要等它到位）。
 *  超时算一项未通过，但不中断——后面的检查照常进行，回归时一次看全。 */
async function waitDrawn(label) {
  let ok = true;
  try {
    await page.waitForFunction(
    (title) => {
      const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
        t.querySelector(".mosaic-window-title")?.textContent?.includes(title),
      );
      const status = Array.from(tile.querySelectorAll("span")).map((s) => s.textContent ?? "").find((t) => t.includes("点 ·")) ?? "";
      return Number(status.match(/(\d+) 点/)?.[1] ?? 0) > 0 || Number(status.match(/(\d+) 框/)?.[1] ?? 0) > 0;
    },
    TILE,
    { timeout: 30000 },
  );
  } catch {
    ok = false;
  }
  check(label, ok);
}

/** 画布左上角像素（背景色）。 */
const cornerPixel = () =>
  page.evaluate((title) => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes(title),
    );
    const c = tile.querySelector("canvas");
    const d = c.getContext("2d").getImageData(2, 2, 1, 1).data;
    return [d[0], d[1], d[2]];
  }, TILE);

async function pick(name) {
  await page.evaluate(
    ({ title, name }) => {
      const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
        t.querySelector(".mosaic-window-title")?.textContent?.includes(title),
      );
      const sel = tile.querySelector("select");
      const opt = Array.from(sel.options).find((o) => o.textContent.trim().replace(/^\[\d+\] /, "") === name);
      if (!opt) throw new Error(`下拉里没有 ${name}`);
      sel.value = opt.value;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    },
    { title: TILE, name },
  );
  await waitDrawn(`切到 ${name} 后画出了内容`);
  await page.waitForTimeout(600);
  return state();
}

const init = await state();
check(
  "下拉里是能画的通道：LaserScan / Path / OccupancyGrid，不含 TFMessage",
  ["/scan", "/path", "/map"].every((n) => init.options.includes(n)) && !init.options.includes("/tf"),
  init.options.join(" | "),
);
check("默认绑定到第一个 ROS 场景通道（scan），LaserScan 的 344 个点都画进了俯视图", init.selected === "/scan" && init.points === 344, init.status);

const path = await pick("/path");
check("Path：3 个点", path.selected === "/path" && path.points === 3 && path.boxes === 0, path.status);

const map = await pick("/map");
check("OccupancyGrid：170 个已知栅格画成方块", map.selected === "/map" && map.boxes === 170, map.status);
check("没有报错文字", init.error === "" && path.error === "" && map.error === "", map.error);

const corner = await cornerPixel();
check("浅色主题下画布背景是主题的画布底色（不是画布默认的黑色）", corner.every((v) => v > 200), `rgb(${corner.join(",")})`);

// Explicitly clearing a migrated selection must survive the next load.
const picker = page.locator('[data-panel-type="trajectory"] select').first();
await picker.selectOption("");
await page.waitForFunction(pkg =>
  JSON.parse(localStorage.getItem("xv-layout:"+pkg)).inner.windows["trajectory-ros"].settings?.unbound === true,
  PKG);
await page.reload({waitUntil:"domcontentloaded"});
await picker.waitFor();
check("主动清空绑定后重载仍保持未绑定", await picker.inputValue() === "");

check("无页面错误", errors.length === 0, errors.slice(0, 2).join("；"));

await browser.close();
console.log(failed ? `FAIL 轨迹图面板：${failed} 项未通过` : "OK 轨迹图面板支持 ROS 标准消息（LaserScan / Path / OccupancyGrid），画布颜色跟随主题");
process.exit(failed ? 1 : 0);
