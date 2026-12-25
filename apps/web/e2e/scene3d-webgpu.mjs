/**
 * WebGPU 主路径 e2e（目标环境：Chrome + WebGPU）。
 *
 * 在无 GPU 的 CI/Linux 容器里，Chromium 默认选择 SwiftShader 会让 WebGPU 画布
 * 交换链创建失败（SharedImageBackingFactory 缺 WebgpuSwapChainTexture），
 * device 被连带销毁。用 `--use-angle=vulkan --use-vulkan=swiftshader`
 * 或 `--use-angle=gl` 可让 WebGPU 走软件 Vulkan/GL，画布呈现正常。
 *
 * 断言：
 * 1. 3D 面板后端标识 = webgpu（曾因渲染器对象漏了 backend 字段而永远显示 2d）；
 * 2. 画布真实出图（截图解码后非背景像素占比达标、存在网格/坐标轴色）；
 * 3. 播放推进不报错、设备不丢失。
 */
import { chromium } from "playwright";

const BASE = process.env.APP_URL ?? "http://localhost:5183";
const PKG = "/samples/drive";

const browser = await chromium.launch({
  args: [
    "--enable-unsafe-webgpu",
    "--no-sandbox",
    "--use-angle=vulkan",
    "--use-vulkan=swiftshader",
    "--enable-unsafe-swiftshader",
    "--enable-features=Vulkan",
  ],
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text().slice(0, 140));
});

await page.goto(`${BASE}/?pkg=${PKG}&theme=dark`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__xvSceneRef?.appearance && window.__xvCamera &&
  Number(document.querySelector("[data-scene-backend]")?.dataset.mediaFrames) > 0, null, {timeout:60000});
// Select the panel's flat reference through the real settings drawer so the
// foreground test is independent of both camera pitch and the gradient shader.
await page.locator(".xv-panel-kind--scene3d .xv-panel-settings-btn").click();
const backdrop = page.locator(".xv-scene-style select[data-scene-backdrop]");
if (await backdrop.inputValue() !== "twilight") throw new Error("Unexpected default 3D background");
await backdrop.selectOption("flat");
await page.waitForFunction(() => window.__xvSceneRef?.appearance?.backdrop === "flat");
await page.locator(".xv-settings-drawer").getByRole("button", {name:"取消选择"}).click();
// Only the GPU canvas should contribute pixels. Hide the DOM toolbars and
// compass on top of it while preserving layout, input and the canvas size.
await page.addStyleTag({content:".xv-scene-canvas ~ * { visibility:hidden !important }"});

/** 3D 磁贴的 canvas 元素 + 面板后端标签 */
const locate = () =>
  page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
    );
    if (!tile) return null;
    const el = tile.querySelector("[data-scene-backend]");
    return { backend: el?.dataset.sceneBackend, stats:el?.dataset.sceneStats, frames:Number(el?.dataset.mediaFrames) };
  });

/** 截图 → PNG 解码 → 像素统计（WebGPU 画布无法 getImageData） */
async function shotStats(clip) {
  const png = await page.screenshot({ clip });
  const b64 = png.toString("base64");
  return page.evaluate(
    async b64 => {
      const env = window.__xvSceneRef.appearance;
      const camera = window.__xvCamera;
      const token = getComputedStyle(document.documentElement).getPropertyValue("--xv-canvas-bg").trim().toLowerCase();
      if (env.mode !== "dark" || env.backdrop !== "flat" || env.background.toLowerCase() !== token || token !== "#313b4a")
        throw new Error("Panel background did not resolve to the titanium canvas token");
      const [br,bg,bb] = token.slice(1).match(/../g).map(s => parseInt(s,16));
      const img = new Image();
      img.src = "data:image/png;base64," + b64;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      const {width:w,height:h} = c;
      const prior = window.foreground;
      let nonBg = 0, colored = 0, red = 0, green = 0, blue = 0, changed = 0;
      const palette = new Map();
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], gg = d[i + 1], b = d[i + 2];
        const hit = Math.abs(r-br)>12 || Math.abs(gg-bg)>12 || Math.abs(b-bb)>12;
        if (!hit) d[i] = d[i+1] = d[i+2] = 0;
        if (prior && Math.abs(d[i]-prior[i])+Math.abs(d[i+1]-prior[i+1])+Math.abs(d[i+2]-prior[i+2])>24) changed++;
        if (!hit) continue;
        nonBg++;
        const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
        if (mx > 60 && mx - mn > 30) colored++;
        if (r > 120 && r > gg * 1.6 && r > b * 1.6) red++;
        if (gg > 120 && gg > r * 1.6 && gg > b * 1.6) green++;
        if (b > 120 && b > r * 1.6 && b > gg * 1.3) blue++;
        const key = (r >> 4) << 8 | (gg >> 4) << 4 | (b >> 4);
        palette.set(key, (palette.get(key) ?? 0) + 1);
      }
      window.foreground = d;
      const total = w * h;
      return {
        nonBg, colored, red, green, blue, total,
        yaw:camera.yaw, pitch:camera.pitch, pixelDiff:changed/total,
        nonBgPct: +((nonBg / total) * 100).toFixed(2),
        topColors: [...palette.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4),
      };
    },
    b64,
  );
}

const info = await locate();
const tileBox = await page.evaluate(() => {
  const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
    t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
  );
  const c = tile?.querySelector("canvas");
  if (!c) return null;
  const r = c.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.top), width:c.width, height:c.height };
});
if (!tileBox) {
  console.log("FAIL 未找到 3D 画布");
  await browser.close();
  process.exit(1);
}

const before = await shotStats(tileBox);
const backendOk = info?.backend === "webgpu";
const hasScene = s => s.nonBgPct > 0.5 && s.nonBgPct < 50 && s.colored > 50;
const drawsOk = hasScene(before);
console.log("后端:", info?.backend, " 统计:", info?.stats);
console.log("首帧像素:", JSON.stringify(before));

// 播放 3s：设备不得丢失、不得有页面错误
await page.locator('button[aria-label="播放"]').click();
await page.waitForTimeout(3000);
await page.locator('button[aria-label="暂停"]').click();
const after = await shotStats(tileBox);
const info2 = await locate();
const playingOk = info2?.backend === "webgpu" && info2.frames > info.frames && hasScene(after);

// 鼠标左键拖拽旋转：画面必须变化（证明 WebGPU 帧在真正重绘）。
// 指标用逐像素差分——旋转不改变"彩色像素数"（曲线/轴线转个方向计数几乎不变），
// 旧指标 673→648 差 3.7% 而漏判
const cx = tileBox.x + tileBox.width / 2;
const cy = tileBox.y + tileBox.height / 2;
await page.mouse.move(cx, cy);
await page.mouse.down({ button: "left" });
await page.mouse.move(cx + 140, cy + 40, { steps: 10 });
await page.mouse.up({ button: "left" });
await page.waitForTimeout(600);
const rotated = await shotStats(tileBox);
const pixelDiff = rotated.pixelDiff;
const rotateOk = hasScene(rotated) && pixelDiff > 0.05 && rotated.yaw !== after.yaw && rotated.pitch !== after.pitch;

const ok = backendOk && drawsOk && playingOk && rotateOk && errors.length === 0;
console.log("播放 3s:", JSON.stringify({ backend: info2?.backend, nonBgPct: after.nonBgPct }), "保持:", playingOk);
console.log("拖拽旋转:", JSON.stringify({ pixelDiff: +(pixelDiff * 100).toFixed(1) + "%" }), "画面变化:", rotateOk);
console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
console.log(ok ? "OK 3D WebGPU 主路径（后端标识 + 真实出图 + 播放 + 交互重绘）通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
