/**
 * 生成 layout-drive-all.json：公开样例 /samples/drive 的「全部通道都绑在 3D 上 + 4 路视频 + Plot + Raw + 图像」布局。
 *
 * 性能门禁（perf-gate.mjs）与播放诊断（diag-play-perf.mjs）用它：默认布局只给 3D 绑一个通道，
 * 压不出取数路径的瓶颈——2026-11 那次回归（多通道播放时每次查询解压整块，掉到 10fps）只有这种布局能复现。
 * 布局的形状（哪些面板、怎么分）与当时出问题的真实布局一致，只是换成了公开样例的通道。
 *
 *   node e2e/fixtures/make-layout-drive-all.mjs      改了样例（tests/synth/gen_drive.py）之后重跑
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const webRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");
const sample = path.join(webRoot, "public", "samples", "drive");
const manifest = JSON.parse(readFileSync(path.join(sample, "manifest.json"), "utf8"));
const bundled = JSON.parse(readFileSync(path.join(sample, "layout.json"), "utf8"));

const channels = manifest.channels.map((c) => ({ id: Number(c.id), rec: c.recommendedPanel ?? "" }));
const videoIds = channels.filter((c) => c.rec === "video").map((c) => c.id - 1); // 相机 i = 视频轨 i
const sceneAll = channels.map((c) => c.id);
const state = channels.find((c) => c.id === 12) ?? channels[0];
const image = [...channels].reverse().find((c) => c.rec === "image");

const windows = {
  "scene3d-1": { id: "scene3d-1", type: "scene3d", bindId: sceneAll[0], title: "3D 场景 · 全部通道", settings: { sceneChannels: sceneAll } },
  "plot-2": { id: "plot-2", type: "plot", bindId: null, title: "Plot" },
  "raw-3": { id: "raw-3", type: "raw", bindId: state.id, title: "Raw · state" },
  "image-4": image ? { id: "image-4", type: "image", bindId: image.id, title: "图像" } : undefined,
};
videoIds.forEach((track, i) => {
  windows[`video-${3 + i}`] = { id: `video-${3 + i}`, type: "video", bindId: track, title: `camera ${i} · track ${track}` };
});
const videoIds4 = videoIds.map((_, i) => `video-${3 + i}`);
const tree = {
  type: "split",
  direction: "column",
  children: [
    { type: "split", direction: "column", children: [{ type: "split", direction: "row", children: videoIds4.slice(0, 3) }, videoIds4[3]] },
    {
      type: "split",
      direction: "row",
      children: [
        "scene3d-1",
        {
          type: "split",
          direction: "column",
          children: ["plot-2", { type: "split", direction: "row", children: ["raw-3", "image-4"], splitPercentages: [50, 50] }],
          splitPercentages: [50, 50],
        },
      ],
      splitPercentages: [57.36322941936969, 42.63677058063031],
    },
  ],
  splitPercentages: [55, 45],
};
const layout = { ...bundled, inner: { version: 1, windows: Object.fromEntries(Object.entries(windows).filter(([, v]) => v)), tree } };
const out = path.join(webRoot, "e2e", "fixtures", "layout-drive-all.json");
writeFileSync(out, `${JSON.stringify(layout)}\n`);
console.log(`写入 e2e/fixtures/layout-drive-all.json：3D 绑 ${sceneAll.length} 个通道，${videoIds.length} 路视频（轨 ${videoIds.join("、")}）`);
