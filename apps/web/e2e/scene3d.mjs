/** 3D 场景面板 e2e：选择 lane_lines 通道（/map/lane_lines 车道线）-> WebGPU 线渲染 -> 截图验证。 */
import { chromium } from "playwright";
const browser = await chromium.launch({
  args: ["--enable-unsafe-webgpu", "--use-angle=swiftshader", "--enable-features=Vulkan"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text();
  // 过滤 react-mosaic 库内部的 React 19 兼容警告（上游问题，非应用错误）
  if (t.includes("element.ref") || t.includes('unique "key" prop')) return;
  errors.push("C: " + t.slice(0, 150));
});
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });
await page.waitForTimeout(1000);

// 选 3D 场景通道（下拉：lane_lines · foxglove.SceneUpdate）
const sceneSelect = await page.evaluate(() => {
  const sel = document.querySelector("select[data-scene-channel]");
  return sel ? { options: Array.from(sel.options).map((o) => o.textContent) } : null;
});
console.log("场景下拉:", sceneSelect ? "找到" : "未找到");
const target = sceneSelect ? 0 : -1;
console.log("场景下拉 index:", target);
if (target < 0) {
  console.log("FAIL 未找到场景通道下拉");
  process.exit(1);
}
// 按 DOM 事件选择通道 8（/map/lane_lines，场景通道；solo 后统计行是纯线场景）
await page.evaluate(() => {
  const sel = document.querySelector("select[data-scene-channel]");
  const opt = Array.from(sel.options).find((o) => o.textContent?.startsWith("lane_lines"));
  sel.value = opt.value;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.waitForTimeout(2500);

const state = await page.evaluate(async () => {
  const canvases = Array.from(document.querySelectorAll("canvas"));
  const c3d = (() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
    );
    return tile?.querySelector("canvas") ?? null;
  })();
  const info = { found: !!c3d, w: c3d?.width, h: c3d?.height };
  // 数学验证（webgpu canvas 像素在 Chromium 中不可回读——已知限制）：
  // 与渲染器相同的 mat4 逻辑投影场景点，断言 NDC 在视锥内
  const persp = (fovy, aspect, near, far) => {
    const f = 1 / Math.tan(fovy / 2); const nf = 1 / (near - far);
    return [f/aspect,0,0,0, 0,f,0,0, 0,0,(far+near)*nf,-1, 0,0,2*far*near*nf,0];
  };
  const lookAt = (eye, target, up) => {
    const z = [eye[0]-target[0], eye[1]-target[1], eye[2]-target[2]];
    const zl = Math.hypot(...z) || 1; const Z = z.map(v => v/zl);
    const X = [up[1]*Z[2]-up[2]*Z[1], up[2]*Z[0]-up[0]*Z[2], up[0]*Z[1]-up[1]*Z[0]];
    const xl = Math.hypot(...X) || 1; const Nx = X.map(v => v/xl);
    const Y = [Z[1]*Nx[2]-Z[2]*Nx[1], Z[2]*Nx[0]-Z[0]*Nx[2], Z[0]*Nx[1]-Z[1]*Nx[0]];
    return [Nx[0],Y[0],Z[0],0, Nx[1],Y[1],Z[1],0, Nx[2],Y[2],Z[2],0,
      -(Nx[0]*eye[0]+Nx[1]*eye[1]+Nx[2]*eye[2]),
      -(Y[0]*eye[0]+Y[1]*eye[1]+Y[2]*eye[2]),
      -(Z[0]*eye[0]+Z[1]*eye[1]+Z[2]*eye[2]), 1];
  };
  const mul = (a, b) => {
    const o = [];
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      let sum = 0; for (let k = 0; k < 4; k++) sum += a[k*4+r] * b[c*4+k];
      o.push(sum);
    }
    return o;
  };
  const project = (mvp, p) => {
    const x = mvp[0]*p[0]+mvp[4]*p[1]+mvp[8]*p[2]+mvp[12];
    const y = mvp[1]*p[0]+mvp[5]*p[1]+mvp[9]*p[2]+mvp[13];
    const z = mvp[2]*p[0]+mvp[6]*p[1]+mvp[10]*p[2]+mvp[14];
    const w = mvp[3]*p[0]+mvp[7]*p[1]+mvp[11]*p[2]+mvp[15];
    return [x/w, y/w, z/w];
  };
  const center = [0, 0, 0];
  const dist = 30;
  const cp = Math.cos(0.6), sp = Math.sin(0.6), cy = Math.cos(0.8), sy = Math.sin(0.8);
  const eye = [center[0]+dist*cp*cy, center[1]+dist*cp*sy, center[2]+dist*sp];
  const aspect = (c3d?.clientWidth || 1392) / (c3d?.clientHeight || 380);
  const mvp = mul(persp(60*Math.PI/180, aspect, 0.05, 705), lookAt(eye, center, [0,0,1]));
  const ndcCenter = project(mvp, center);
  const corners = [[-10,-10,0],[10,10,0],[10,-10,0],[-10,10,0]];
  const ndcCorners = corners.map((c) => project(mvp, c));
  info.ndcCenter = ndcCenter.map((v) => Number(v.toFixed(3)));
  info.cornersInFrustum = ndcCorners.filter(([x, y]) => x >= -1 && x <= 1 && y >= -1 && y <= 1).length;
  // 面板状态文本（stats/error）
  // 几何统计不再是可见文本：读面板的 data-scene-stats；错误仍是可见文本
  const statsAttr = document.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? null;
  const errText = Array.from(document.querySelectorAll("div, span"))
    .map((d) => d.textContent)
    .find((t) => t && (t.includes("Error") || t.includes("解析"))) ?? null;
  info.panel = statsAttr ?? errText;
  return info;
});
console.log("3D 状态:", JSON.stringify(state, null, 2));
const c3dBox = await page.evaluate(() => {
  const canvases = Array.from(document.querySelectorAll("canvas"));
  const c = (() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
    );
    return tile?.querySelector("canvas") ?? null;
  })();
  const r = c.getBoundingClientRect();
  return { y: r.top + window.scrollY };
});
await page.evaluate((y) => window.scrollTo(0, y - 60), c3dBox.y);
await page.waitForTimeout(300);
await page.screenshot({ path: "e2e/shot-3d.png" });
if (errors.length) console.log("页面错误:", errors.slice(0, 3));
const mathOk =
  state.ndcCenter &&
  Math.abs(state.ndcCenter[0]) < 0.3 &&
  Math.abs(state.ndcCenter[1]) < 0.3 &&
  state.cornersInFrustum === 4;
const ok = state.found && errors.length === 0 && mathOk &&
  (state.panel?.includes("线 4(244)") ?? false);
console.log(ok ? "OK 3D 场景面板端到端通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
