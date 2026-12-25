#!/usr/bin/env node
/**
 * 给合成样例包写随包布局（layout.json）：查看器第一次打开这个包时用的工作台。
 *
 *     node tests/synth/drive-layout.mjs <包目录>        # 写 <包目录>/layout.json
 *
 * 通道 id 从包的 manifest.json 按话题名查，所以生成器增减通道后布局不用改。
 * 面板不写标题：查看器按「面板类型 · 话题短名」现算，中英两种界面各显示各的。
 * 视频面板绑的是轨号：四路相机码率相同，规划时按通道 id 给轨号，所以 front / rear / left / right
 * 依次是 0–3。
 *
 * 布局：
 *   上：四路相机一行
 *   下：3D 场景（物体、车道线、规划轨迹、规划路径、点云、Marker）| 右边一列：曲线图，
 *       下面是日志 和 一组标签页（Raw / Table / Image）
 */
import fs from "node:fs";
import path from "node:path";

const pkgDir = process.argv[2];
if (!pkgDir) {
  console.error("用法：node tests/synth/drive-layout.mjs <包目录>");
  process.exit(2);
}
const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, "manifest.json"), "utf8"));
const idOf = (topic) => {
  const c = manifest.channels.find((x) => x.topic === topic);
  if (!c) throw new Error(`manifest 里没有通道 ${topic}`);
  return Number(c.id);
};
const series = (topic, field, extra = {}) => ({ channelId: idOf(topic), path: field, filter: "", ...extra });

const win = (id, type, bindId, settings) => (settings ? { id, type, bindId, settings } : { id, type, bindId });
const split = (direction, children, splitPercentages) => ({ type: "split", direction, children, splitPercentages });

const windows = {
  ...Object.fromEntries([0, 1, 2, 3].map((track) => [`video-${track}`, win(`video-${track}`, "video", track)])),
  "scene3d-1": win("scene3d-1", "scene3d", idOf("/planning/scene/objects"), {
    sceneChannels: [
      "/planning/scene/objects",
      "/map/lane_lines",
      "/planning/scene/trajectory",
      "/planning/scene/primitives",
      "/plan/path",
      "/sensors/lidar/points",
      "/visualization/markers",
    ].map(idOf),
  }),
  // 三条曲线量级相近，共用一根 Y 轴
  "plot-2": win("plot-2", "plot", null, {
    series: [series("/vehicle/state", "speed_kph"), series("/vehicle/state", "steering_deg"), series("/vehicle/power", "power_kw")],
  }),
  "log-3": win("log-3", "log", idOf("/system/logs")),
  "raw-4": win("raw-4", "raw", idOf("/vehicle/state")),
  "table-5": win("table-5", "table", idOf("/system/info")),
  "image-6": win("image-6", "image", idOf("/sensors/cameras/front/image_color")),
};

const tree = split(
  "column",
  [
    split("row", ["video-0", "video-1", "video-2", "video-3"]),
    split(
      "row",
      ["scene3d-1", split("column", ["plot-2", split("row", ["log-3", { type: "tabs", tabs: ["raw-4", "table-5", "image-6"], activeTabIndex: 0 }])])],
      [45, 55],
    ),
  ],
  [22, 78],
);

// 外层与查看器的默认外层一致（apps/web/src/panels/registry.ts 的 defaultOuter）
const OUTER = [
  "workspace", "settings", "layouts", "config", "variables", "annotations", "tf", "batch",
  "datasource", "compare", "live", "timeline",
];
const outerTree = split(
  "column",
  [split("row", ["workspace", split("column", ["settings", "layouts"], [55, 45])], [78, 22]), "timeline"],
  [85, 15],
);
const layout = {
  version: 2,
  outerWindows: Object.fromEntries(OUTER.map((id) => [id, { id, title: `view.${id}` }])),
  outerTree,
  inner: { version: 1, windows, tree },
};

const out = path.join(pkgDir, "layout.json");
fs.writeFileSync(out, JSON.stringify(layout, null, 1) + "\n");
console.log(`${out}：${Object.keys(windows).length} 个面板，${fs.statSync(out).size} 字节`);
