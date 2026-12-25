import { waitForVideos } from "./lib/video.mjs";
import { chromium } from "playwright";

const URL = process.env.APP_URL || "http://localhost:5183/?pkg=/samples/drive&theme=dark";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});

console.log("打开页面:", URL);
await page.goto(URL, { waitUntil: "domcontentloaded" });

await page.waitForFunction(
  () => document.body.innerText.includes("轨道"),
  { timeout: 120_000 },
);
console.log("OK 包加载完成（wasm + index + packs）");

const info = await page.evaluate(() => {
  const text = document.body.innerText;
  const canvases = document.querySelectorAll("canvas");
  const sizes = Array.from(canvases).map((c) => [c.width, c.height]);
  return { text: text.slice(0, 300), canvasCount: canvases.length, sizes };
});
console.log("页面信息:", JSON.stringify(info, null, 2));

const shown = await waitForVideos(page);
console.log(shown ? "OK 视频帧解码（相机面板画布出画面）" : "FAIL 视频帧解码（120 秒内没等到全部相机面板出画面）");

await page.screenshot({ path: "e2e/shot-initial.png" });
console.log("OK 截图 e2e/shot-initial.png");

await page.click('button[aria-label="播放"]');
await page.waitForTimeout(3000);
await page.screenshot({ path: "e2e/shot-playing.png" });
console.log("OK 播放中截图 e2e/shot-playing.png");

await page.click('button[aria-label="暂停"]');

const timeline = await page.$("canvas.xv-timeline");
if (timeline) {
  const box = await timeline.boundingBox();
  if (box) {
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: "e2e/shot-seek-mid.png" });
    console.log("OK seek 中点截图 e2e/shot-seek-mid.png");
  }
}

const nonBlack = await page.evaluate(() => {
  const canvas = Array.from(document.querySelectorAll(".mosaic-tile canvas")).find((c) => c.width !== 300 || c.height !== 150);
  if (!canvas) return null;
  const ctx = canvas.getContext("2d");
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let nonZero = 0;
  for (let i = 0; i < data.length; i += 400) {
    if (data[i] | data[i + 1] | data[i + 2]) nonZero++;
  }
  return { samples: Math.floor(data.length / 400), nonZero };
});
console.log("画面非黑像素采样:", JSON.stringify(nonBlack));

if (errors.length) {
  console.log("\n页面错误（前 5 条）:");
  for (const e of errors.slice(0, 5)) console.log(" -", e);
} else {
  console.log("\nOK 零页面错误");
}

await browser.close();
console.log("\n=== M3 端到端验证完成 ===");
process.exit(errors.length ? 1 : 0);
