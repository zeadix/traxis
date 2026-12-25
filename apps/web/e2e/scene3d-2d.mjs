/**
 * 3D Canvas2D 回退 e2e：禁用 navigator.gpu（模拟无 WebGPU 环境）→
 * 2D 渲染器接管 → 直接读 2D canvas 像素验证网格/物体/文字真实可见。
 * 这是 3D 面板首个像素级断言（headless 的 WebGPU canvas 不可回读）。
 */
import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--enable-unsafe-webgpu"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
// 关键：在页面任何脚本前干掉 navigator.gpu
await page.addInitScript(() => {
  Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined, configurable: true });
});
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text();
  // 过滤 react-mosaic 库内部的 React 19 兼容警告（element.ref / 控件数组 key），非应用错误
  if (t.includes("element.ref") || t.includes('unique "key" prop')) return;
  errors.push("C: " + t.slice(0, 140));
});
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark&renderer=2d", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(2500);

// 切 lane_lines（/map/lane_lines：4 条车道线、244 个点）
await page.evaluate(() => {
  const sel = document.querySelector("select[data-scene-channel]");
  const opt = Array.from(sel.options).find((o) => o.textContent?.startsWith("lane_lines"));
  sel.value = opt.value;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.waitForTimeout(1500);

// 默认固定帧已自动切到车身系（base_link）；本用例的像素断言基于全局系视距，显式切回 map
await page.evaluate(() => {
  const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
    t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
  );
  const sel = tile?.querySelector("select[data-fixed-frame]");
  if (sel && Array.from(sel.options).some((o) => o.value === "map") && sel.value !== "map") {
    sel.value = "map";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }
});
await page.waitForTimeout(2000);

// Use the panel itself for the reference frames so these checks also run
// against a production build. Keep the full pixels in the browser.
const capture = () => page.evaluateHandle(() => {
  const c = document.querySelector(".xv-scene-canvas");
  const scene = window.__xvSceneRef;
  const {pitch,yaw,dist,target} = window.__xvCamera;
  const pixels = c.getContext("2d").getImageData(0,0,c.width,c.height).data;
  const view = JSON.stringify([c.width,c.height,pitch,yaw,dist,target]);
  return {pixels, view, showGrid:scene.showGrid, lines:scene.lines.vertexCount-(scene.overlayLineVertices ?? 0),
    backdrop:scene.appearance.backdrop, strength:scene.appearance.gradientStrength};
});
const initial = await capture();
const state = await page.evaluate(() => {
  const root = document.querySelector("[data-scene-stats]");
  return {found:!!root, stats:root?.dataset.sceneStats, backend:root?.dataset.sceneBackend};
});
console.log(JSON.stringify(state, null, 1));
console.log("JS 错误:", errors.length ? errors.slice(0, 3) : "无");
await page.screenshot({ path: "e2e/shot-3d-2d.png" });
// ---- 相机自动适配：切 objects（自车盒在 t=0 落在 map 原点，取景后盒应明显可见）----
const fit = await page.evaluate(() => {
  // 切到 objects（/planning/scene/objects）
  const sel = document.querySelector("select[data-scene-channel]");
  const opt = Array.from(sel.options).find((o) => o.textContent?.startsWith("objects"));
  sel.value = opt.value;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
});
void fit;
await page.waitForTimeout(1200);
const pick = await page.evaluate(() => {
  // 调试钩子零漂移复用：__xvScene + __xvCam + __xvBuildCamera（与面板拾取同一投影）
  const scene = window.__xvScene;
  const cam = window.__xvCam;
  const buildCamera = window.__xvBuildCamera;
  if (!scene || !cam || !buildCamera) return null;
  const rec = scene.meshes.cube.opaque.vertexData;
  const tx = rec[9], ty = rec[10], tz = rec[11];
  const c3d = (() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
    );
    return tile?.querySelector("canvas") ?? null;
  })();
  const mvp = buildCamera(scene, cam, c3d.clientWidth / Math.max(1, c3d.clientHeight));
  const cw = mvp[3] * tx + mvp[7] * ty + mvp[11] * tz + mvp[15];
  if (cw <= 0.001) return null;
  const sx = (((mvp[0] * tx + mvp[4] * ty + mvp[8] * tz + mvp[12]) / cw) * 0.5 + 0.5) * c3d.clientWidth;
  const sy = (1 - (((mvp[1] * tx + mvp[5] * ty + mvp[9] * tz + mvp[13]) / cw) * 0.5 + 0.5)) * c3d.clientHeight;
  const r = c3d.getBoundingClientRect();
  return { pageX: r.left + sx, pageY: r.top + sy, radius: scene.radius };
});
console.log("拾取目标屏幕坐标:", JSON.stringify(pick));
let pickOk = false;
let selText = null;
if (pick && Number.isFinite(pick.pageX)) {
  await page.mouse.click(pick.pageX, pick.pageY);
  await page.waitForTimeout(400);
  selText = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll("span")).map((s) => s.textContent).find((t) => t?.includes("选中"));
    return els ?? null;
  });
  console.log("选中标注:", selText);
  pickOk = !!selText && /选中 1/.test(selText);
}

// ---- 传输控制：重播 + 倍速 ----
const transport = await page.evaluate(() => {
  // 播放器按钮是图标按钮：按 aria-label 判定
  const labels = Array.from(document.querySelectorAll("button")).map((b) => b.getAttribute("aria-label") ?? "");
  return {
    replay: labels.includes("重新播放"),
    playPause: labels.includes("播放") || labels.includes("暂停"),
    loop: labels.includes("循环播放"),
  };
});
await page.evaluate(() => {
  const btn = document.querySelector('button[aria-label="重新播放"]');
  btn?.click();
});
await page.waitForTimeout(300);
const timeLabel = await page.evaluate(() => {
  const spans = Array.from(document.querySelectorAll("span")).map((s) => s.textContent).find((t) => /\/ \d+\.\d+s/.test(t));
  return spans ?? null;
});
console.log("传输控制:", JSON.stringify(transport), "时间:", timeLabel);
const transportOk = transport.replay && transport.playPause && transport.loop && !!timeLabel;

// ---- 多通道合成：抽屉勾选 lane_lines topic → objects 场景叠加 4 条车道线 ----
let topicOk = false;
{
  await page.evaluate(() => {
    const tiles = Array.from(document.querySelectorAll(".mosaic-tile"));
    const tile = tiles.find((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"));
    tile?.querySelector(".xv-panel-settings-btn")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await page.waitForTimeout(300);
  const check = (on) => page.evaluate((onArg) => {
    const drawer = document.querySelector(".xv-settings-drawer");
    const row = Array.from(drawer.querySelectorAll("label")).find((l) => l.textContent?.includes("lane_lines"));
    const cb = row.querySelector("input[type=checkbox]");
    if (cb.checked !== onArg) cb.click();
  }, on);
  await check(true);
  await page.waitForTimeout(1200);
  const withTopic = await page.evaluate(() => {
    const root = document.querySelector("[data-scene-stats]");
  const stats = root?.getAttribute("data-scene-stats") ?? null;
  const backend = root?.getAttribute("data-scene-backend") ?? null;
    return { stats: stats ?? null };
  });
  await check(false);
  await page.waitForTimeout(1000);
  const withoutTopic = await page.evaluate(() => {
    const root = document.querySelector("[data-scene-stats]");
  const stats = root?.getAttribute("data-scene-stats") ?? null;
  const backend = root?.getAttribute("data-scene-backend") ?? null;
    return stats ?? null;
  });
  console.log("topic 合成:", JSON.stringify(withTopic), "→", JSON.stringify(withoutTopic));
  topicOk = !!withTopic.stats && withTopic.stats.includes("2 通道") && withTopic.stats.includes("线 4(244)") && !(withoutTopic ?? "").includes("线 4(244)");
}

// ---- 设置抽屉：⚙ → 关掉"线"可见性 → 彩色像素显著下降 ----
let visOk = false;
{
  // 切回 lane_lines（纯线场景）：多 topic 模式下场景由抽屉 topic 列表决定
  await page.evaluate(() => {
    const drawer = document.querySelector(".xv-settings-drawer");
    const setTopic = (topicText, on) => {
      const row = Array.from(drawer.querySelectorAll("label")).find((l) => l.textContent?.includes(topicText));
      const cb = row.querySelector("input[type=checkbox]");
      if (cb.checked !== on) cb.click();
    };
    setTopic("objects", false);
    setTopic("lane_lines", true);
  });
  await page.waitForTimeout(1200);
  // topic 设置随布局持久（正确行为）→ 防御性地确保 objects 已关（纯线场景）再断言可见性
  await page.evaluate(() => {
    const drawer = document.querySelector(".xv-settings-drawer");
    const row = Array.from(drawer.querySelectorAll("label")).find((l) => l.textContent?.includes("objects"));
    const cb = row?.querySelector("input[type=checkbox]");
    if (cb && cb.checked) cb.click();
  });
  await page.waitForTimeout(800);
  const before = await capture();
  // 找 3D 磁贴的 ⚙（含"3D 场景"标题的 tile）
  await page.evaluate(() => {
    if (document.querySelector(".xv-settings-drawer")) return; // 已开则不动（⚙ 是切换开关）
    const tiles = Array.from(document.querySelectorAll(".mosaic-tile"));
    const tile = tiles.find((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"));
    tile?.querySelector(".xv-panel-settings-btn")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await page.waitForTimeout(400);
  const drawerOpen = await page.evaluate(() => !!document.querySelector(".xv-settings-drawer"));
  // Each switch isolates its own layer. The background, ego outline and
  // shadow stay visible, so no fixed RGB palette is needed.
  const uncheck = label => page.locator(".xv-settings-drawer").getByRole("checkbox", {name: label, exact: true}).uncheck();
  await uncheck("线条");
  await page.waitForTimeout(600);
  const afterLines = await capture();
  const gridButton = page.locator("[data-scene-grid]");
  const gridOption = {name: "地面网格与坐标轴", exact: true};
  const gridSetting = page.locator(".xv-settings-drawer").getByRole("checkbox", gridOption);
  await gridButton.click();
  await page.locator(".xv-settings-drawer").getByRole("checkbox", {...gridOption, checked: false}).waitFor();
  await gridSetting.check();
  await page.locator('[data-scene-grid][aria-pressed="true"]').waitFor();
  await gridSetting.uncheck();
  await page.locator('[data-scene-grid][aria-pressed="false"]').waitFor();
  await page.waitForTimeout(1000);
  const after = await capture();
  const shots = [initial, before, afterLines, after];
  const changes = await page.evaluate(([initial, before, gridOnly, background]) => {
    const frames = [initial, before, gridOnly, background];
    const consistent = frames.every(s => s.view === before.view && s.backdrop === "twilight" && s.strength === .82);
    const switched = initial.lines > 0 && before.lines > 0 && gridOnly.lines === 0 && background.lines === 0 &&
      initial.showGrid && before.showGrid && gridOnly.showGrid && !background.showGrid;
    const diff = (a,b,i) => Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);
    let colored = 0, grid = 0, lanes = 0, unchanged = 0;
    for (let i = 0; i < before.pixels.length; i += 4) {
      if (diff(gridOnly.pixels,background.pixels,i) > 24) grid++;
      if (diff(initial.pixels,gridOnly.pixels,i) > 24) colored++;
      if (diff(before.pixels,gridOnly.pixels,i) > 24) lanes++;
      if (diff(before.pixels,background.pixels,i) <= 24) unchanged++;
    }
    const bg = background.pixels;
    const gradient = [0,1,2].some(k => Math.abs(bg[k]-bg[bg.length-4+k]) > 24);
    return {consistent, switched, gradient, colored, grid, lanes, stable:unchanged/(bg.length/4)};
  }, shots);
  await Promise.all(shots.map(shot => shot.dispose()));
  console.log("可见性", changes);
  Object.assign(state,changes);
  // All pixels are compared, replacing the previous 1-in-100 sample.
  visOk = drawerOpen && changes.consistent && changes.switched && changes.gradient &&
    changes.lanes > 30*100 && changes.grid > 30*100 && changes.stable > .75;
}

console.log("子断言:", JSON.stringify({ found: state.found, grid: state.grid, colored: state.colored, statsLane: state.stats?.includes("线 4(244)"), backend: /2d/i.test(state.backend ?? ""), errors: errors.length, pickOk, transportOk, visOk, errList: errors.slice(0, 3) }));
const ok = state.found && state.grid > 0 && state.colored > 0 && state.stats?.includes("线 4(244)") && /2d/i.test(state.backend ?? "") && errors.length === 0 && pickOk && transportOk && topicOk && visOk;
console.log(ok ? "OK 3D Canvas2D 回退像素验证通过（自动适配+拾取+传输+设置抽屉）" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
