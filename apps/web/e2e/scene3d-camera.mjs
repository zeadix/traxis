/**
 * 3D 面板相机不变量 e2e。
 *
 * 用户约定：镜头位置/缩放/方向只能由「切换场景通道 / 换包 / 回中按钮」改变。
 * 勾选或取消 topic 可见性、播放推进都不得重置镜头——否则用户无法稳定观察。
 *
 * 判定方式：以 3D 画布上"车体（藏青盒）像素包围盒"为代理量。
 * 相机不动 → 包围盒完全一致；自动取景/回中 → 回到内容中心。
 * 公开样例 /samples/drive 没带车体模型 → 把样例拷到 .dev-samples/cam-car/ 并放一个
 * robot.urdf sidecar（base_link 上一只藏青盒，rgba 0 0 0.69，覆盖样例自带的 4.6×2×1.5m 车身），
 * 实体 frame_id=base_link 由 TF 定位，落回默认视角的网格原点。结束时删掉临时包。
 */
import { chromium } from "playwright";
import fs from "node:fs";
import {basename} from "node:path";
import { addCanvasHelper } from "./helpers/canvas.mjs";

const BASE = process.env.APP_URL ?? "http://localhost:5183";
fs.mkdirSync(".dev-samples", {recursive:true});
const TMP = fs.mkdtempSync(".dev-samples/cam-car-");
const PKG = "/" + basename(TMP);
const URDF = `<?xml version="1.0"?>
<!-- 相机不变量 e2e 的车体代理：base_link 上一只藏青盒（0,0,176），由 TF 树定位 -->
<robot name="cam-car">
  <link name="base_link">
    <visual>
      <geometry><box size="4.9 2.2 1.7"/></geometry>
      <origin xyz="0 0 0.75" rpy="0 0 0"/>
      <material name="m"><color rgba="0 0 0.690196 1"/></material>
    </visual>
  </link>
</robot>
`;

fs.cpSync("public/samples/drive", TMP, { recursive: true });
fs.writeFileSync(`${TMP}/robot.urdf`, URDF);

const probe = await fetch(`${BASE}${PKG}/manifest.json`).catch(() => null);
if (!probe || !probe.ok) {
  console.log(`SKIP 3D 相机用例：${PKG} 不可访问（需要真实数据包）`);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(0);
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  addCanvasHelper(page);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));

  await page.goto(`${BASE}/?pkg=${PKG}&theme=dark`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 180000 });
  await page.locator(".xv-panel-kind--scene3d .xv-panel-settings-btn").click();
  const drawer = page.locator('.xv-settings-drawer[data-editing="scene3d"]');
  // The fixed RGB probe is intentionally about camera motion. Disable dark
  // theme contrast correction for this fixture's navy URDF material.
  await drawer.locator(".xv-scene-style > summary").click();
  await drawer.locator("select[data-scene-mode]").selectOption("original");
  await page.waitForFunction(() => {
    const cubes = window.__xvScene?.meshes?.cube?.opaque;
    if (!cubes) return false;
    const v = cubes.vertexData;
    for (let i = 0; i < v.length; i += 21) {
      if (v[i+15] === 0 && v[i+16] === 0 && Math.round(v[i+17] * 255) === 176) return true;
    }
    return false;
  }, null, {timeout: 16000});
  await page.waitForTimeout(500);
  const resetView = async () => {
    await page.locator(".xv-scene").getByRole("button", {name: "回中", exact: true}).click();
    await page.waitForTimeout(900);
  };

  /** 相机状态（面板暴露的调试快照）——镜头是否移动用它判定最直接 */
  const camState = () =>
    page.evaluate(() => {
      const c = window.__xvCamera;
      return c ? { dist: +c.dist.toFixed(2), target: (c.target ?? []).map((x) => +x.toFixed(2)), yaw: +c.yaw.toFixed(2), pitch: +c.pitch.toFixed(2) } : null;
    });
  const sameCam = (a, b) =>
    !!a && !!b && Math.abs(a.dist - b.dist) < 0.02 && Math.abs(a.yaw - b.yaw) < 0.005 && Math.abs(a.pitch - b.pitch) < 0.005 &&
    a.target.length === b.target.length && a.target.every((v, i) => Math.abs(v - b.target[i]) < 0.02);

  /** 车体像素包围盒（相机代理量）+ 画布矩形 */
  const measure = () =>
    page.evaluate(() => {
      const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
        t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
      );
      const c = tile?.querySelector("canvas");
      if (!c) return null;
      const r = c.getBoundingClientRect();
      const d = window.__readCanvas(c);
      let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, n = 0;
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          const o = (y * c.width + x) * 4;
          // 只取车体藏青 (0,0,176)（兼容 3D 法线光照），排除坐标轴蓝 (51,102,255)
          if (d[o + 2] > 100 && d[o + 2] < 190 && d[o] < 30 && d[o + 1] < 30) {
            n++;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
        }
      }
      return {
        car: n > 50 ? { cx: Math.round((x0 + x1) / 2), cy: Math.round((y0 + y1) / 2), w: x1 - x0, h: y1 - y0, n } : { n },
        box: { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      };
    });

  const toggleTopic = async (name, want) => {
    const checkbox = drawer.locator("label").filter({hasText:name}).getByRole("checkbox");
    await checkbox.setChecked(want);
    await page.waitForTimeout(900);
    return name;
  };

  const initial = await measure();
  const initialCam = await camState();
  if (!initial || initial.car.n < 50) {
    throw new Error("3D 相机用例：未找到车体，检查 URDF 和视角");
  }
  console.log("初始车体:", JSON.stringify(initial.car));

  // 1) 取消 / 重新勾选 topic → 镜头不得变化（初始布局里 lane_lines 本来就开着，
  //    先关再开，两个方向都覆盖）
  const off = await toggleTopic("lane_lines", false);
  const afterOff = await measure();
  const offCam = await camState();
  console.log(`关 topic ${off}:`, JSON.stringify(afterOff.car), "镜头不变:", sameCam(initialCam, offCam));

  const on = await toggleTopic("lane_lines", true);
  const afterOn = await measure();
  const onCam = await camState();
  console.log(`开 topic ${on}:`, JSON.stringify(afterOn.car), "镜头不变:", sameCam(initialCam, onCam));

  // 2.5) 设置抽屉里「全选 / 清空」场景通道——镜头同样不能动
  const afterAll = await (async () => {
    await drawer.getByRole("button", {name: "全选", exact: true}).click();
    await page.waitForTimeout(6000);
    return measure();
  })();
  const allCam = await camState();
  const afterClear = await (async () => {
    await drawer.getByRole("button", {name: "清空", exact: true}).click();
    await page.waitForTimeout(5000);
    return measure();
  })();
  const clearCam = await camState();
  console.log("全选场景通道: 镜头不变:", sameCam(initialCam, allCam), JSON.stringify(afterAll.car));
  console.log("清空场景通道: 镜头不变:", sameCam(initialCam, clearCam), JSON.stringify(afterClear.car));

  // 2.6) 全选通道后把镜头弄乱 → 回中必须回到"默认视角"（主车 + 网格），而不是全场景视角
  await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
    );
    const c = tile.querySelector("canvas");
    const r = c.getBoundingClientRect();
    window.__ctr = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const ctr = await page.evaluate(() => window.__ctr);
  await page.mouse.move(ctr.x, ctr.y);
  await page.mouse.wheel(0, 900);
  await page.mouse.down({ button: "left" });
  await page.mouse.move(ctr.x + 180, ctr.y + 90, { steps: 8 });
  await page.mouse.up({ button: "left" });
  await page.waitForTimeout(500);
  if (sameCam(initialCam, await camState())) throw new Error("3D 相机用例：回中前镜头未移动");
  await resetView();
  const homeAfterAllCam = await camState();
  const homeAfterAllOk = sameCam(initialCam, homeAfterAllCam);
  console.log("全选后弄乱→回中:", JSON.stringify(homeAfterAllCam), "回到默认视角:", homeAfterAllOk);

  // 2.7) 播放推进期间镜头必须保持（用户已手动调整）
  const play = page.locator(".xv-player__btn--primary");
  await play.click();
  await page.waitForTimeout(4000);
  await play.click();
  const playCam = await camState();
  const playKeepsCam = sameCam(clearCam, playCam);
  console.log("播放 4s 后:", JSON.stringify(playCam), " 镜头保持:", playKeepsCam);

  // 3) 鼠标语义：右键 = 平移（形状不变，只位移）；左键 = 旋转（形状变）
  const bx = initial.box;
  const dragWith = async (button, dx, dy) => {
    await page.mouse.move(bx.l + bx.w / 2, bx.t + bx.h / 2);
    await page.mouse.down({ button });
    await page.mouse.move(bx.l + bx.w / 2 + dx, bx.t + bx.h / 2 + dy, { steps: 10 });
    await page.mouse.up({ button });
    await page.waitForTimeout(400);
    return measure();
  };
  // 平移用小位移：位移过大车体会被画布边缘裁掉，包围盒宽度就不再是"形状不变"的证据
  const panned = await dragWith("right", 60, 0);
  // 平移：形状基本不变（允许抗锯齿 4px），但位置明显移动
  // 水平平移：高度与像素量基本不变，仅水平位移（宽度受边缘/抗锯齿影响，不作判据）
  const panOk =
    Math.abs(panned.car.h - initial.car.h) <= 6 &&
    Math.abs(panned.car.n - initial.car.n) / initial.car.n < 0.15 &&
    Math.abs(panned.car.cx - initial.car.cx) > 25;
  console.log("右键拖拽（平移）:", JSON.stringify(panned.car), "形状不变且位移:", panOk);
  await resetView();

  const orbitCamBefore = await camState();
  const orbited = await dragWith("left", 120, 0);
  const orbitCamAfter = await camState();
  // 旋转断言用相机 yaw（像素包围盒在三角抽稀/小视角下不稳定）
  const orbitOk = !!orbitCamBefore && !!orbitCamAfter && Math.abs(orbitCamBefore.yaw - orbitCamAfter.yaw) > 0.3;
  console.log("左键拖拽（旋转）:", JSON.stringify(orbited.car), "yaw:", orbitCamBefore?.yaw, "→", orbitCamAfter?.yaw, "生效:", orbitOk);

  // 方向语义：向右拖 → 场景跟手向右（相机 yaw 反向），右键平移同理（目标点反向）
  const yawAfterRight = await page.evaluate(() => window.__xvCamera?.yaw ?? NaN);
  const yawDirOk = yawAfterRight < 0.8; // 初始 yaw 0.8，右拖应减小
  await resetView();

  // 4) 回中 → 回到内容中心（与初始一致）
  await resetView();
  const homeCam = await camState();
  const homeOk = sameCam(initialCam, homeCam);
  console.log("回中后:", JSON.stringify(homeCam), "回到默认视角:", homeOk);

  console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
  const ok = sameCam(initialCam, onCam) && sameCam(initialCam, offCam) && sameCam(initialCam, allCam) && sameCam(initialCam, clearCam) && panOk && orbitOk && yawDirOk && homeOk && homeAfterAllOk && playKeepsCam && errors.length === 0;
  console.log("拖拽方向（yaw 变化）:", yawAfterRight, "正确:", yawDirOk);
  console.log(ok ? "OK 3D 相机不变量（开/关 topic / 全选 / 清空 都不重置 + 右键平移 + 左键旋转 + 回中对准内容）通过" : "FAIL");
  process.exitCode = ok ? 0 : 1;
} finally {
  await browser.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
