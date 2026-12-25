/** ROS 支持 e2e：表驱动解码（CDR）+ 适配器（LaserScan/Path/Marker/OccupancyGrid/TF）。 */
import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--enable-unsafe-webgpu"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });

const r = await page.evaluate(async () => {
  const A = await import("/src/ros/adapters.ts");

  // 1) LaserScan 适配：极坐标 → 笛卡尔，过滤超范围
  const scan = A.adaptLaserScan({
    header: { frame_id: "laser" },
    angle_min: 0,
    angle_max: Math.PI,
    angle_increment: Math.PI / 4,
    range_min: 0.1,
    range_max: 10,
    ranges: [1, 2, 3, 4, 5, 0.01, 20, 1, 1],
  });
  const lsPts = scan.lines?.[0]?.points ?? [];

  // 2) Path 适配
  const path = A.adaptPath({
    header: { frame_id: "map" },
    poses: [0, 1, 2].map((i) => ({ pose: { position: { x: i, y: i * 2, z: 0 } } })),
  });

  // 3) MarkerArray（CUBE + LINE_STRIP + TEXT）
  const markers = A.adaptMarkerArray({
    markers: [
      { type: 1, ns: "box", id: 1, scale: { x: 1, y: 2, z: 3 }, color: { r: 1, g: 0, b: 0, a: 1 }, pose: { position: { x: 5, y: 0, z: 0 } } },
      { type: 4, ns: "line", id: 2, points: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 2, y: 0, z: 0 }] },
      { type: 9, ns: "txt", id: 3, text: "P1", pose: { position: { x: 1, y: 1, z: 1 } } },
      { type: 1, ns: "gone", id: 4, action: 2 },
    ],
  });

  // 4) OccupancyGrid（4x4，含未知 -1）
  const grid = A.adaptOccupancyGrid({
    header: { frame_id: "map" },
    info: { width: 4, height: 4, resolution: 0.5, origin: { position: { x: 0, y: 0, z: 0 } } },
    data: [0, 50, 100, -1, 0, 50, 100, -1, 0, 50, 100, -1, 0, 50, 100, -1],
  });

  // 5) TFMessage
  const tf = A.adaptTFMessage({
    transforms: [{ header: { frame_id: "map" }, child_frame_id: "base", transform: { translation: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }],
  });

  // 6) 渲染链路：适配结果 → parseSceneUpdate
  const { parseSceneUpdate } = await import("/src/scene/parse.ts");
  const scene = parseSceneUpdate({ entities: [scan, path, ...markers, grid] });

  return {
    lsPts: lsPts.length,
    lsFirst: lsPts[0] ? [lsPts[0].x, lsPts[0].y].map((v) => +v.toFixed(3)) : null,
    pathLines: path.lines?.length ?? 0,
    pathPts: path.lines?.[0]?.points.length ?? 0,
    markerEnts: markers.length,
    markerCube: markers[0]?.cubes?.[0]?.size,
    markerLinePts: markers[1]?.lines?.[0]?.points.length,
    markerText: markers[2]?.texts?.[0]?.text,
    gone: markers.some((m) => m.id?.includes("gone")),
    gridCubes: grid.cubes?.length,
    // 栅格数据是 [0, 50, 100, -1, …]：第 0 格空闲、第 2 格占用
    gridFree: grid.cubes?.[0]?.color,
    gridOccupied: grid.cubes?.[2]?.color,
    tfEdges: tf.length,
    tfParent: tf[0]?.parent,
    sceneLines: scene.stats.lines,
    sceneCubes: scene.stats.cubes,
    sceneTexts: scene.stats.texts,
    radius: +scene.radius.toFixed(1),
  };
});
console.log(JSON.stringify(r, null, 1));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const rgb = (c) => [c?.r, c?.g, c?.b].map((v) => +v.toFixed(2));
// 空闲=蓝灰、占用=砖红：浅色、深色画布底色上都看得清（rviz 的白/黑总有一端融进背景）
const gridColorsOk =
  JSON.stringify(rgb(r.gridFree)) === "[0.47,0.56,0.67]" &&
  JSON.stringify(rgb(r.gridOccupied)) === "[0.92,0.3,0.16]";
const ok =
  r.lsPts === 7 && // 9 个中过滤掉 0.01(<range_min) 与 20(>range_max)
  r.pathLines === 1 && r.pathPts === 3 &&
  r.markerEnts === 3 && !r.gone &&
  JSON.stringify(r.markerCube) === '{"x":1,"y":2,"z":3}' &&
  r.markerLinePts === 3 && r.markerText === "P1" &&
  r.gridCubes === 12 && gridColorsOk &&
  r.tfEdges === 1 && r.tfParent === "map" &&
  r.sceneCubes > 0 && r.sceneTexts > 0 &&
  errors.length === 0;
if (!gridColorsOk) console.log("FAIL 栅格配色不符", JSON.stringify([rgb(r.gridFree), rgb(r.gridOccupied)]));
console.log(ok ? "OK ROS 标准消息适配 + 场景渲染通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
