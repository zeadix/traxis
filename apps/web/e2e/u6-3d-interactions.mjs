/**
 * U6 e2e：3D 交互——视图预设 / 跟随 / 同步视角 / 测量吸附 / 对象检查器。
 */
import { chromium } from "playwright";
import { addCanvasHelper } from "./helpers/canvas.mjs";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
addCanvasHelper(page);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

const sceneCam = () =>
  page.evaluate(() => {
    const cam = window.__xvCamera;
    return cam ? { yaw: +cam.yaw.toFixed(2), pitch: +cam.pitch.toFixed(2), mode2D: !!cam.mode2D, target: cam.target?.map((v) => +v.toFixed(1)) } : null;
  });

try {
  await page.goto("http://localhost:5183/?pkg=/ros-samples/markers-ros2&theme=dark", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForTimeout(2000);

  // ---- 1. 视图预设 ----
  const preset = page.locator("[data-view-preset]");
  await preset.selectOption("front");
  await page.waitForTimeout(500);
  const front = await sceneCam();
  check("前视：yaw≈0（车头方向）", front && Math.abs(front.yaw) < 0.05, JSON.stringify(front));
  await preset.selectOption("rear");
  await page.waitForTimeout(400);
  const rear = await sceneCam();
  check("后视：yaw≈π", rear && Math.abs(Math.abs(rear.yaw) - Math.PI) < 0.05, JSON.stringify(rear));
  await preset.selectOption("top");
  await page.waitForTimeout(400);
  const top = await sceneCam();
  check("俯视：mode2D=true", top?.mode2D === true, JSON.stringify(top));
  await preset.selectOption("iso");
  await page.waitForTimeout(500);
  const iso = await sceneCam();
  check("等轴（回中）：yaw=0.8 pitch=0.6", iso && iso.yaw === 0.8 && iso.pitch === 0.6, JSON.stringify(iso));

  // ---- 2. 测量吸附（点在实例附近 → 吸到中心）----
  await page.evaluate(() => {
    const tile = document.querySelector("[data-scene-stats]")?.closest(".mosaic-tile");
    const btn = Array.from(tile.querySelectorAll("button")).find((b) => b.textContent?.includes("测量"));
    btn.click();
  });
  await page.waitForTimeout(400);
  // demo 场景 TargetEgo 在原点：实例中心投影位置附近点击
  const snapInfo = await page.evaluate(async () => {
    const camMod = await import("/src/scene/renderer.ts");
    const tile = document.querySelector("[data-scene-stats]")?.closest(".mosaic-tile");
    const canvas = tile?.querySelector("canvas");
    const buffers = window.__xvScene;
    const camera = window.__xvCamera;
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    const m = camMod.buildCamera(buffers, camera, aspect);
    const inst = buffers.meshes.cube.opaque.count > 0 ? buffers.meshes.cube.opaque : buffers.meshes.cube.transparent;
    if (inst.count === 0) return { noInst: true };
    const STRIDE = 21;
    const proj = (x, y, z) => {
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (cw <= 0) return null;
      return {
        sx: ((m[0]*x + m[4]*y + m[8]*z + m[12]) / cw * 0.5 + 0.5) * canvas.clientWidth,
        sy: (1 - ((m[1]*x + m[5]*y + m[9]*z + m[13]) / cw * 0.5 + 0.5)) * canvas.clientHeight,
        wx: x, wy: y, wz: z,
      };
    };
    // 取前两个屏幕上分开的实例中心
    const pts = [];
    for (let k = 0; k < inst.count && pts.length < 2; k++) {
      const p = proj(inst.vertexData[k * STRIDE + 9], inst.vertexData[k * STRIDE + 10], inst.vertexData[k * STRIDE + 11]);
      if (p && (!pts.length || Math.hypot(p.sx - pts[0].sx, p.sy - pts[0].sy) > 40)) pts.push(p);
    }
    return pts.length === 2 ? { pts } : { fewPts: pts };
  });
  const canvasRect = await page.evaluate(() => {
    const tile = document.querySelector("[data-scene-stats]")?.closest(".mosaic-tile");
    const r = tile.querySelector("canvas").getBoundingClientRect();
    return { x: r.x, y: r.y };
  });
  const pts = snapInfo?.pts ?? [];
  if (pts.length === 2) {
    await page.mouse.click(canvasRect.x + pts[0].sx + 3, canvasRect.y + pts[0].sy + 3);
    await page.waitForTimeout(250);
    await page.mouse.click(canvasRect.x + pts[1].sx + 3, canvasRect.y + pts[1].sy + 3);
    await page.waitForTimeout(400);
    const dbg = await page.evaluate(() => {
      const tile = document.querySelector("[data-scene-stats]")?.closest(".mosaic-tile");
      const notes = Array.from(tile.querySelectorAll(".xv-canvas-note, .xv-canvas-status span")).map((n) => n.textContent);
      return notes;
    });
    check("测量吸附出距离读数", dbg.some((n) => /\d+\.?\d*m/.test(n)), JSON.stringify(dbg));
  } else {
    check("测量吸附出距离读数", false, JSON.stringify(snapInfo));
  }

  // ---- 3. 对象检查器：单击实例 → 浮卡出现，含类型/位置 ----
  await page.evaluate(() => {
    const tile = document.querySelector("[data-scene-stats]")?.closest(".mosaic-tile");
    // 退出测量模式
    const btn = Array.from(tile.querySelectorAll("button")).find((b) => b.textContent?.includes("测量"));
    if (btn?.getAttribute("aria-pressed") === "true") btn.click();
  });
  await page.waitForTimeout(300);
  if (pts.length >= 1) {
    await page.mouse.click(canvasRect.x + pts[0].sx + 3, canvasRect.y + pts[0].sy + 3);
    await page.waitForTimeout(500);
    const insp = await page.evaluate(() => {
      const tile = document.querySelector("[data-scene-stats]")?.closest(".mosaic-tile");
      const card = tile.querySelector(".xv-inspector");
      return {
        present: !!card,
        text: card?.textContent?.slice(0, 80) ?? "",
        selected: tile.querySelector("[data-scene-selected]")?.getAttribute("data-scene-selected"),
      };
    });
    check("对象检查器浮卡出现（类型/位置/尺寸/颜色）", insp.present && insp.text.includes("位置") && insp.text.includes("尺寸"), `${insp.selected} ${insp.text}`);
  }

  // ---- 4. 相机同步：开两个 3D 面板 → 面板 A 转动，面板 B 跟随 ----
  await page.evaluate(() => {
    document.querySelector('[data-window-switch="panels"]')?.click();
  });
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    document.querySelector('[data-rail-type="scene3d"]')?.click();
  });
  await page.waitForTimeout(1500);
  // 只认 3D 场景叶子磁贴（data-dock-leaf）：外层「工作区 / 设置」视图磁贴的文本里也会出现
  // 「3D 场景」（设置窗会切到点过的面板），按文本过滤再取「最后一个」会选到它们。
  const sceneLeaves = page.locator('[data-dock-leaf^="scene3d-"]');
  const sceneTiles = await sceneLeaves.count();
  check("第二个 3D 面板已打开", sceneTiles >= 2, String(sceneTiles));
  // 两个面板都开同步：只点「未按下」的（按钮是取反开关，重复点同一个会把它关回去）
  const unsynced = sceneLeaves.locator('button:has-text("同步视角")[aria-pressed="false"]');
  while (await unsynced.count()) await unsynced.first().click();
  await page.waitForTimeout(400);
  // 在新开的面板选「前视」→ 另一个面板的 yaw 也应变 0
  // （新面板插在第一个叶子右侧；markers-ros2 默认布局的第一个叶子就是 3D 场景，故它是第二个场景叶子）
  const lastTile = sceneLeaves.nth(1);
  await lastTile.locator("[data-view-preset]").selectOption("front");
  await page.waitForTimeout(600);
  // 读第一个面板的相机：__xvCamera 是最后渲染的面板写的，直接查 cameraStore
  const synced = await page.evaluate(() => {
    const raw = localStorage.getItem("xv-cameras");
    if (!raw) return null;
    const cams = Object.values(JSON.parse(raw)).map((e) => e.camera);
    const yaws = cams.map((c) => +c.yaw.toFixed(1));
    return { yaws };
  });
  check("同步视角：各面板相机一致（前视）", synced && synced.yaws.length >= 2 && synced.yaws.every((y) => Math.abs(y) < 0.15), JSON.stringify(synced?.yaws));

  check("无页面错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL U6 3D 交互：${failed} 项未通过` : `OK U6 3D 交互全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
