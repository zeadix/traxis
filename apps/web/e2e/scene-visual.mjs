/**
 * 3D 观感 e2e（C4）：网格近密远疏（主要线铺到 ±30m）、默认车模（原点车体外框，可在设置里关）、
 * 选中描边（带朝向的外框线稿）。像素采样用与渲染器同一套 buildCamera + 持久化相机状态做精确投影。
 * 注意：本文件是 .mjs，page.evaluate 的回调必须是纯 JS（不能写 TS 的 as / 类型标注）。
 */
import { chromium } from "playwright";
import { addCanvasHelper } from "./helpers/canvas.mjs";

const URL = process.env.APP_URL || "http://localhost:5183/?pkg=/ros-samples/markers-ros2&theme=dark";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
addCanvasHelper(page);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

try {
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("视频轨") || document.body.innerText.includes("轨道"), { timeout: 120000 });
  await page.waitForTimeout(3500);

  const c3dBox = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
      .filter((x) => !x.querySelector(".mosaic-tile"))
      .find((x) => x.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"));
    const canvas = tile?.querySelector("canvas");
    if (!canvas) return null;
    const r = canvas.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  check("3D 画布存在", !!c3dBox);

  /**
   * 网格线命中：投影一个世界点（与渲染器同一套 buildCamera + 持久化相机状态），
   * 统计其屏幕邻域里的亮像素。page.evaluate 不能返回函数，所以每点一次调用。
   */
  const gridHitAt = (wx, wy, wz, n) =>
    page.evaluate(
      ([wx, wy, wz, r]) => {
        if (!window.__subRect) {
          window.__subRect = (full, w, h, x0, y0, sw, sh) => {
            const out = new Uint8ClampedArray(sw * sh * 4);
            for (let y = 0; y < sh; y++) {
              const sy = y0 + y;
              if (sy < 0 || sy >= h) continue;
              for (let x = 0; x < sw; x++) {
                const sx = x0 + x;
                if (sx < 0 || sx >= w) continue;
                const si = (sy * w + sx) * 4;
                const di = (y * sw + x) * 4;
                out[di] = full[si]; out[di + 1] = full[si + 1]; out[di + 2] = full[si + 2]; out[di + 3] = full[si + 3];
              }
            }
            return out;
          };
        }
        const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
          .filter((t) => !t.querySelector(".mosaic-tile"))
          .find((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"));
        const canvas = tile?.querySelector("canvas");
        const buffers = window.__xvScene;
        if (!canvas || !buffers) return -2;
        const full = window.__readCanvas(canvas);
        const camera = window.__xvCam;
        return import("/src/scene/renderer.ts").then((camMod) => {
          const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
          const mvp = camMod.buildCamera(buffers, camera, aspect);
          const cw = mvp[3] * wx + mvp[7] * wy + mvp[11] * wz + mvp[15];
          if (cw <= 0.001) return -3;
          const sx = ((mvp[0] * wx + mvp[4] * wy + mvp[8] * wz + mvp[12]) / cw * 0.5 + 0.5) * canvas.clientWidth;
          const sy = (1 - ((mvp[1] * wx + mvp[5] * wy + mvp[9] * wz + mvp[13]) / cw * 0.5 + 0.5)) * canvas.clientHeight;
          const px = Math.round(sx * canvas.width / canvas.clientWidth);
          const py = Math.round(sy * canvas.height / canvas.clientHeight);
          const data = window.__subRect(full, canvas.width, canvas.height, Math.max(0, px - r), Math.max(0, py - r), r * 2 + 1, r * 2 + 1);
          let cnt = 0;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i] + data[i + 1] + data[i + 2] > 24 && data[i + 3] > 0) cnt++;
          }
          return cnt;
        });
      },
      [wx, wy, wz, n],
    );

  // ---- 1. 网格近密远疏：主要网格线铺到 ±30m（旧实现只画 ±10m，15m/25m 处无线） ----
  {
    // The marker example opens close to its objects. Zoom out before testing the distant grid.
    await page.locator("canvas.xv-scene-canvas").hover();
    for (let i = 0; i < 9; i++) await page.mouse.wheel(0, 120);
    await page.waitForFunction(() => window.__xvCam.dist >= 30);
    const hits15 = await gridHitAt(15, 0, 0, 5);
    check("主要网格线铺到 15m 处", hits15 > 0, `邻域亮像素 ${hits15}`);
    const hits25 = await gridHitAt(25, 0, 0, 5);
    check("主要网格线铺到 25m 处", hits25 > 0, `邻域亮像素 ${hits25}`);
    await page.locator(".xv-scene").getByRole("button", {name: "回中", exact: true}).click();
  }

  // ---- 2. 默认车模：整画布亮度差分（开车模 vs 关车模） ----
  const canvasLum = () =>
    page.evaluate(() => {
      const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
        .filter((t) => !t.querySelector(".mosaic-tile"))
        .find((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"));
      const c = tile?.querySelector("canvas");
      if (!c) return -1;
      const d = window.__readCanvas(c);
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      return sum;
    });
  const settings = page.locator(".xv-panel-kind--scene3d .xv-panel-settings-btn");
  await settings.click();
  await page.waitForTimeout(400);
  const hasToggle = await page.evaluate(() => {
    const d = document.querySelector(".xv-settings-drawer");
    return !!Array.from(d?.querySelectorAll("label") ?? []).find((l) => l.textContent?.includes("车模"));
  });
  check("设置里有车模开关", hasToggle);
  if (hasToggle) {
    const lumOn = await canvasLum();
    await page.evaluate(() => {
      const d = document.querySelector(".xv-settings-drawer");
      const label = Array.from(d.querySelectorAll("label")).find((l) => l.textContent?.includes("车模"));
      label.querySelector('input[type="checkbox"]').click();
    });
    await page.waitForTimeout(700);
    const lumOff = await canvasLum();
    const diff = Math.abs(lumOn - lumOff);
    check("车模开关改变画面（车体外框在画）", diff > 3000, `像素亮度和差 ${diff}`);
    // 恢复默认开启
    await page.evaluate(() => {
      const d = document.querySelector(".xv-settings-drawer");
      const label = Array.from(d.querySelectorAll("label")).find((l) => l.textContent?.includes("车模"));
      label.querySelector('input[type="checkbox"]').click();
    });
    await page.waitForTimeout(500);
  }

  await settings.click();
  // ---- 3. 选中描边：点击 cube → 黄色外框线稿 ----
  const cubeCount = await page.evaluate(() => window.__xvScene?.meshes?.cube?.opaque?.count ?? 0);
  check("场景里有 cube 实例可选中", cubeCount > 0, `cube ${cubeCount} 个`);
  if (cubeCount > 0) {
    let selected = 0;
    outer: for (let gy = 0.3; gy <= 0.7; gy += 0.08) {
      for (let gx = 0.3; gx <= 0.7; gx += 0.08) {
        await page.mouse.click(c3dBox.x + c3dBox.w * gx, c3dBox.y + c3dBox.h * gy);
        await page.waitForTimeout(160);
        selected = await page.evaluate(() => {
          const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
            .filter((t) => !t.querySelector(".mosaic-tile"))
            .find((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"));
          const el = tile?.querySelector("[data-scene-selected]");
          return el ? Number(el.getAttribute("data-scene-selected")) : 0;
        });
        if (selected) break outer;
      }
    }
    check("点击选中 cube", selected >= 1, `data-scene-selected=${selected}`);
    if (selected) {
      const yellows = await page.evaluate(() => {
        const tile = Array.from(document.querySelectorAll(".mosaic-tile"))
          .filter((t) => !t.querySelector(".mosaic-tile"))
          .find((t) => t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"));
        const c = tile?.querySelector("canvas");
        const d = window.__readCanvas(c);
        let yellows = 0;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          if (r > 140 && g > 120 && b < r - 30 && Math.abs(r - g) < 60) yellows++;
        }
        return { cnt: yellows };
      });
      check("选中实例出现黄色外框", yellows.cnt > 50, `黄色像素 ${yellows.cnt}`);
    }
  }

  console.log("页面错误:", errors.length ? errors.slice(0, 3) : "无");
  check("无页面错误", errors.length === 0);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL 3D 观感：${failed} 项未通过` : `OK 3D 观感全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
