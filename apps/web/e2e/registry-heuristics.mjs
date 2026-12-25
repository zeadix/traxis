/**
 * 面板注册表的通道启发式：没有推荐面板、没有 schema 可依据的自定义 JSON 通道按什么规则认
 * （哪个是 TF、哪个能当 3D 场景），以及各面板类型的候选通道过滤。
 * 不依赖任何样例包——拿构造的通道表直接调函数。
 */
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage();
// 同源的空白页：只需要能从开发服务器 import 源码，不用把应用和数据源整个加载起来
await page.route("**/__blank.html", (route) =>
  route.fulfill({ contentType: "text/html", body: "<!doctype html><title>blank</title>" }),
);
await page.goto("http://localhost:5183/__blank.html", { waitUntil: "domcontentloaded" });

const r = await page.evaluate(async () => {
  const reg = await import("/src/panels/registry.ts");
  const ch = (id, topic, encoding, schemaName, extra = {}) => ({ id, topic, encoding, schemaName, ...extra });
  const expectTf = [
    ["自定义 JSON：话题就是 /tf", ch(1, "/tf", "json")],
    ["自定义 JSON：/tf_static", ch(2, "/tf_static", "json")],
    ["自定义 JSON：中间一段 tf", ch(3, "/a/tf/b", "json")],
    ["自定义 JSON：话题名带 FrameTransform", ch(4, "/x/FrameTransform", "json")],
    ["自定义 JSON：schema 是 foxglove.FrameTransform", ch(5, "/transforms", "json", "foxglove.FrameTransform")],
    ["ROS 2：tf2_msgs/msg/TFMessage", ch(6, "/tf", "cdr", "tf2_msgs/msg/TFMessage")],
    ["ROS 1：tf/tfMessage", ch(7, "/tf", "rosbag1", "tf/tfMessage")],
  ];
  const expectNotTf = [
    ["自定义 JSON：/vehicle/state", ch(8, "/vehicle/state", "json")],
    ["自定义 JSON：/tfsync（tf 只是名字的开头，不是一段）", ch(9, "/tfsync", "json")],
    ["自定义 JSON：/vehicle/transform_params", ch(10, "/vehicle/transform_params", "json")],
    ["ROS：/tf 话题但类型是 Pose", ch(11, "/tf", "cdr", "geometry_msgs/msg/Pose")],
  ];
  const tfResults = [
    ...expectTf.map(([name, c]) => [name, reg.isTfChannel(c) === true]),
    ...expectNotTf.map(([name, c]) => [name, reg.isTfChannel(c) === false]),
  ];

  const state = ch(1, "/vehicle/state", "json");
  const objects = ch(2, "/perception/objects", "json");
  const rosPath = ch(3, "/plan/path", "cdr", "nav_msgs/msg/Path");
  const recommended = ch(4, "/map/markers", "json", undefined, { recommendedPanel: "scene3d" });
  const rosImage = ch(5, "/cam/front/image_color", "cdr", "sensor_msgs/msg/Image");
  const videoTrack = ch(6, "/cam/front/RawImage", "protobuf", "foxglove.RawImage", { kind: "video", recommendedPanel: "video" });
  const annotations = ch(7, "/cam/image/overlay", "protobuf", "foxglove.ImageAnnotations");
  const rawImage = ch(8, "/cam/front", "protobuf", "foxglove.RawImage");
  const pick = (channels) => reg.pickSceneChannel(channels)?.id ?? null;
  const ids = (type, channels) => reg.channelCandidates(type, channels).map((c) => c.id).sort();
  return {
    tfResults,
    scene: [
      ["推荐面板优先", pick([state, objects, recommended]) === 4],
      ["ROS 场景消息在话题名猜测之前", pick([state, objects, rosPath]) === 3],
      ["没有推荐时按话题名猜 3D 内容", pick([state, objects]) === 2],
      ["只有一条 JSON 时退而用它", pick([state]) === 1],
      ["既没有推荐、也不是场景消息、也不是 JSON：没有", pick([rosImage]) === null],
      ["空表", pick([]) === null],
    ],
    candidates: [
      ["图像面板：ROS 图像在候选里", ids("image", [rosImage]).join() === "5"],
      ["图像标注不单独占用相机画面", ids("image", [annotations,rawImage]).join() === "8"],
      ["图像面板：视频轨通道不在候选里", ids("image", [videoTrack, rosImage]).join() === "5"],
      ["视频面板：只认视频轨通道", ids("video", [videoTrack, rosImage]).join() === "6"],
      ["Raw：视频轨通道不在候选里", ids("raw", [videoTrack, state]).join() === "1"],
    ],
  };
});

const results = [...r.tfResults, ...r.scene, ...r.candidates];
let failed = 0;
for (const [name, ok] of results) {
  if (!ok) failed++;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}`);
}
await browser.close();
console.log(failed ? `FAIL 注册表启发式：${failed} 项未通过` : `OK 注册表启发式全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
