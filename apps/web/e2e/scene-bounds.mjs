/**
 * 场景解析器的包围盒：按变换后的点算。
 *
 * 折线、三角面的顶点是变换之后才画的，包围盒却曾按原始点算——坐标系变换（TF）和图元自身的位姿
 * 都没有计入。图形位置没错，但场景中心和半径是错的，相机自动取景会对不准画面。
 * ROS 数据一旦有固定帧，LaserScan、Path 全是折线，必然暴露；此前 JSON 场景里带位姿的折线同样受影响。
 *
 * 这里直接调解析器核对中心坐标；经过 3D 面板的端到端验证在 tf-ros 里（Path 随固定帧移动）。
 */
import { chromium } from "playwright";
import { packageAvailable } from "./lib/pkg.mjs";

const BASE = "http://localhost:5183";
const PKG = "/ros-samples/simple-ros2";

if (!(await packageAvailable(BASE, PKG))) {
  console.log("SKIP 场景包围盒用例：ros-samples 不可访问（样例应随仓库分发）");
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

const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
await page.goto(`${BASE}/?pkg=${PKG}`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => (performance.getEntriesByType("resource") ?? []).some((e) => /\/src\/scene\/parse\.ts/.test(e.name)), null, {
  timeout: 60000,
});

const b = await page.evaluate(async () => {
  const loaded = performance.getEntriesByType("resource").map((e) => e.name);
  const imp = (0, eval)("u => import(u)");
  const { parseSceneUpdate } = await imp(loaded.find((u) => /\/src\/scene\/parse\.ts/.test(u)));
  const r = (v) => v.map((x) => Math.round(x * 1000) / 1000);
  const seg = [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }];
  const tri = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }];
  // 坐标系 f → 场景固定帧：绕 z 转 90°，再平移 (10, 0, 0)
  const frame = (id) => (id === "f" ? { m: new Float32Array([0, -1, 0, 1, 0, 0, 0, 0, 1]), t: [10, 0, 0] } : null);
  const scene = parseSceneUpdate(
    {
      entities: [
        { lines: [{ points: seg }] },
        { lines: [{ points: seg, pose: { position: { x: 10, y: 0, z: 0 } } }] },
        { frame_id: "f", lines: [{ points: seg }] },
        { triangles: [{ points: tri, pose: { position: { x: 0, y: 5, z: 0 } } }] },
        { frame_id: "no-such-frame", lines: [{ points: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 4 }] }] },
      ],
    },
    frame,
  );
  const one = (entities) => r(parseSceneUpdate({ entities }, frame).center);
  return {
    all: { center: r(scene.center), radius: Math.round(scene.radius * 1000) / 1000 },
    plain: one([{ lines: [{ points: seg }] }]),
    posed: one([{ lines: [{ points: seg, pose: { position: { x: 10, y: 0, z: 0 } } }] }]),
    byFrame: one([{ frame_id: "f", lines: [{ points: seg }] }]),
    tri: one([{ triangles: [{ points: tri, pose: { position: { x: 0, y: 5, z: 0 } } }] }]),
    unknownFrame: one([{ frame_id: "no-such-frame", lines: [{ points: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 4 }] }] }]),
  };
});
const same = (a, e) => JSON.stringify(a) === JSON.stringify(e);

check("折线：没有位姿时中心是 (1,0,0)", same(b.plain, [1, 0, 0]), JSON.stringify(b.plain));
check("折线：带位姿（平移 10）后中心是 (11,0,0)", same(b.posed, [11, 0, 0]), JSON.stringify(b.posed));
// f 系里的 (0,0,0)–(2,0,0) 先绕 z 转 90° 成为 (0,0,0)–(0,2,0)，再平移 → (10,0,0)–(10,2,0)
check("折线：按坐标系换算（转 90° 再平移 10）后中心是 (10,1,0)", same(b.byFrame, [10, 1, 0]), JSON.stringify(b.byFrame));
check("三角面：带位姿（y 方向平移 5）后中心是 (0.5,5.5,0)", same(b.tri, [0.5, 5.5, 0]), JSON.stringify(b.tri));
check("坐标系查不到的实体按原样绘制，照常计入包围盒", same(b.unknownFrame, [0, 0, 2]), JSON.stringify(b.unknownFrame));
// 合并：x 0–12、y 0–6（三角面到 y=6）、z 0–4 → 中心 (6, 3, 2)；半径是半对角线 √(12²+6²+4²)/2 = 7
check("多个实体合并后的中心与半径是它们变换后范围的", same(b.all.center, [6, 3, 2]) && b.all.radius === 7, JSON.stringify(b.all));

check("无页面错误", errors.length === 0, errors.slice(0, 2).join("；"));

await browser.close();
console.log(failed ? `FAIL 场景包围盒：${failed} 项未通过` : "OK 场景解析器的包围盒按变换后的点算（折线、三角面；位姿与坐标系变换都计入）");
process.exit(failed ? 1 : 0);
