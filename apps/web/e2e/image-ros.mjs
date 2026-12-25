/**
 * A3 端到端：图像面板能显示 ROS 的 sensor_msgs/Image（原始像素）与 CompressedImage（压缩图）。
 *
 * 此前面板只认 protobuf 编码的压缩图；ROS 包里的相机话题选不到，后端也直接报「图像编码不支持」。
 *
 * 原始像素由 wasm 写成不压缩的 BMP 交给浏览器（wasm 里不引入图像编码库），所以这里把面板里的
 * <img> 画到画布上，按坐标逐像素核对，和样例生成时的设计比对：
 *
 * 样例 images-ros2（入库，见 tests/ros/README.md；生成逻辑在 tests/ros/scripts/gen_data.py）：
 *   /cam/rgb   rgb8   64×48：按 x 分四条竖带——红、绿、蓝、白（每 16 列一条）
 *   /cam/bgr   bgr8   同样四条竖带。两者同屏才能分辨通道顺序有没有弄反
 *   /cam/mono  mono8  灰度 = x × 4
 *   /cam/depth 16UC1  值 = 1000 + x × 20；按本帧最小值、最大值拉伸后灰度 = x / 63 × 255
 *   /cam/compressed   16×16 的 PNG，左半红、右半蓝
 */
import { chromium } from "playwright";
import { packageAvailable } from "./lib/pkg.mjs";

const BASE = "http://localhost:5183";
const PKG = "/ros-samples/images-ros2";

if (!(await packageAvailable(BASE, PKG))) {
  console.log("SKIP 图像 ROS 用例：ros-samples 不可访问（样例应随仓库分发）");
  process.exit(0);
}

const manifest = await (await fetch(`${BASE}${PKG}/manifest.json`)).json();
const idOf = (topic) => String(manifest.channels.find((c) => c.topic === topic)?.id);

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

const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
await page.goto(`${BASE}/?pkg=${PKG}`, { waitUntil: "domcontentloaded" });

const TILE = "图像";
/** 页面里的 findTile：找「图像」面板。Playwright 不能把函数当参数传进页面，原先的做法是把表达式拼成
 *  字符串、在页面里 eval——对着带内容安全策略的生产构建跑会被挡（scripts/check-csp.mjs），
 *  所以改成把定义直接拼进每个页面函数里 */
const TILE_FINDER = `const findTile = () =>
  Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
    t.querySelector(".mosaic-window-title")?.textContent?.startsWith("图像"));`;
const pageFn = (body) => new Function("arg", `"use strict";\n${TILE_FINDER}\n${body}`);

// 等默认绑定的图像解码出来
await page.waitForFunction(
  pageFn(`
const tile = findTile();
const img = tile?.querySelector("img");
return !!img && img.complete && img.naturalWidth > 0;`),
  undefined,
  { timeout: 60000 },
);
await page.waitForTimeout(600);

/** 面板当前显示的图像：尺寸、下拉、说明文字，以及按坐标取到的像素。 */
const shown = (points) =>
  page.evaluate(
    pageFn(`
const tile = findTile();
const img = tile.querySelector("img");
const sel = tile.querySelector("select[data-image-channel]");
const c = document.createElement("canvas");
c.width = img.naturalWidth;
c.height = img.naturalHeight;
const ctx = c.getContext("2d");
ctx.drawImage(img, 0, 0);
return {
  size: [img.naturalWidth, img.naturalHeight],
  selected: sel.selectedOptions[0]?.textContent.trim() ?? "",
  options: Array.from(sel.options).map((o) => o.textContent.trim()),
  note: tile.textContent.match(/[a-z0-9]+ · \\w+(（[^）]*）)? · \\d+(?:KB|B)/)?.[0] ?? "",
  pixels: arg.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3))),
};`),
    points,
  );

/** 在下拉里选一个通道，等对应尺寸的图像解码出来。 */
async function pick(topic, width) {
  await page.evaluate(
    pageFn(`
const tile = findTile();
const s = tile.querySelector("select[data-image-channel]");
s.value = arg;
s.dispatchEvent(new Event("change", { bubbles: true }));`),
    idOf(topic),
  );
  await page.waitForFunction(
    pageFn(`
const tile = findTile();
const img = tile?.querySelector("img");
return tile.querySelector("select[data-image-channel]").value === arg.value && !!img && img.complete && img.naturalWidth === arg.width;`),
    { value: idOf(topic), width },
    { timeout: 20000 },
  );
  await page.waitForTimeout(300);
}

const at = (xs) => xs.map((x) => [x, 24]);
const same = (a, e) => JSON.stringify(a) === JSON.stringify(e);
const isGray = (p) => p[0] === p[1] && p[1] === p[2];

// ───────────────── 默认绑定与下拉 ─────────────────
{
  const s = await shown(at([8]));
  check(
    "默认绑定到第一个图像通道，下拉里有全部五个话题",
    s.selected.endsWith("rgb") && ["rgb", "bgr", "mono", "depth", "compressed"].every((n) => s.options.some((o) => o.endsWith(n))),
    `选中「${s.selected}」；可选：${s.options.join(" | ")}`,
  );
  check("说明栏写出格式、像素编码与尺寸", / · bmp（rgb8 64×48） · \d+(?:KB|B)$/.test(s.note), s.note);
  check("图像按原始尺寸解码", same(s.size, [64, 48]), JSON.stringify(s.size));
}

// ───────────────── 原始图像：rgb8 与 bgr8 ─────────────────
{
  let s = await shown(at([8, 24, 40, 56]));
  check(
    "rgb8：四条竖带是红、绿、蓝、白",
    same(s.pixels, [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]]),
    JSON.stringify(s.pixels),
  );
  await pick("/cam/bgr", 64);
  s = await shown(at([8, 24, 40, 56]));
  check(
    "bgr8：同样的字节按 BGR 解释——竖带是蓝、绿、红、白（通道顺序没有弄反）",
    /（bgr8 64×48）/.test(s.note) && same(s.pixels, [[0, 0, 255], [0, 255, 0], [255, 0, 0], [255, 255, 255]]),
    `${s.note}  ${JSON.stringify(s.pixels)}`,
  );
}

// ───────────────── 原始图像：mono8 与 16UC1 ─────────────────
{
  await pick("/cam/mono", 64);
  let s = await shown(at([8, 56]));
  check(
    "mono8：灰度 = x × 4（x=8 → 32，x=56 → 224），三个通道相等",
    /（mono8 64×48）/.test(s.note) && same(s.pixels, [[32, 32, 32], [224, 224, 224]]),
    `${s.note}  ${JSON.stringify(s.pixels)}`,
  );
  await pick("/cam/depth", 64);
  s = await shown([[0, 24], [31, 24], [63, 24]]);
  check(
    "16UC1：按本帧最小值、最大值拉伸到 0–255（x=0 → 0，x=31 → 125，x=63 → 255）",
    /（16UC1 64×48）/.test(s.note) && same(s.pixels, [[0, 0, 0], [125, 125, 125], [255, 255, 255]]),
    `${s.note}  ${JSON.stringify(s.pixels)}`,
  );
}

// ───────────────── 压缩图像：CompressedImage ─────────────────
{
  await pick("/cam/compressed", 16);
  const s = await shown([[3, 8], [12, 8]]);
  check(
    "CompressedImage（PNG 16×16）：左半红、右半蓝，压缩图字节原样交给浏览器",
    / · png · \d+(?:KB|B)$/.test(s.note) && same(s.size, [16, 16]) && same(s.pixels, [[255, 0, 0], [0, 0, 255]]),
    `${s.note}  ${JSON.stringify(s.pixels)}`,
  );
}

const panelErrors = await page.evaluate(
  pageFn(`
const tile = findTile();
return Array.from(tile.querySelectorAll("span")).map((s) => s.textContent ?? "").filter((t) => /未加载|不支持|失败|不够|error/i.test(t));`),
);
check("面板里没有报错文字", panelErrors.length === 0, panelErrors.slice(0, 2).join("；"));
check("无页面错误", errors.length === 0, errors.slice(0, 2).join("；"));

await browser.close();
console.log(failed ? `FAIL 图像面板的 ROS 支持：${failed} 项未通过` : "OK 图像面板支持 ROS 的 sensor_msgs/Image（rgb8 / bgr8 / mono8 / 16UC1）与 CompressedImage，像素逐点正确");
process.exit(failed ? 1 : 0);
