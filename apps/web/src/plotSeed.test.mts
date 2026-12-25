/** plotSeed：Plot 面板第一次打开时挑哪条曲线。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isIndexedPath, pathScore, seedSeries } from "./plotSeed.ts";

test("带数组下标的路径不是标量路径", () => {
  assert.equal(isIndexedPath("speed_kph"), false);
  assert.equal(isIndexedPath("flags.max_speed"), false);
  assert.equal(isIndexedPath("frameTransforms.0.rotation.w"), true);
  assert.equal(isIndexedPath("a.0"), true);
  assert.equal(isIndexedPath("a.12.b"), true);
});

test("推荐 Plot 的通道排在前面，哪怕它排在别的通道后面", () => {
  const channels = [
    { id: 1, paths: ["entities.0.cubes.0.color.r"], recommendedPanel: "scene3d" },
    { id: 2, paths: ["header.stamp.sec", "width"], recommendedPanel: "scene3d" },
    { id: 3, paths: ["frameTransforms.0.translation.x"], recommendedPanel: "plot" },
    { id: 4, paths: ["accel_mps2", "brake"], recommendedPanel: "plot" },
  ];
  assert.deepEqual(seedSeries(channels), { channelId: 4, path: "accel_mps2" });
});

test("没有推荐 Plot 的通道时取第一个带标量路径的通道", () => {
  assert.deepEqual(seedSeries([{ id: 7, paths: ["x", "y.0"] }]), { channelId: 7, path: "x" });
  // 只看路径，不看推荐里写的是什么
  assert.deepEqual(seedSeries([{ id: 8, paths: ["angle_min"], recommendedPanel: "scene3d" }]), { channelId: 8, path: "angle_min" });
});

test("没有字段路径的包退回 __size：第一个通道", () => {
  assert.deepEqual(seedSeries([{ id: 5 }, { id: 6, paths: [] }]), { channelId: 5, path: "__size" });
  // 只有带下标的路径也一样
  assert.deepEqual(seedSeries([{ id: 9, paths: ["a.0.b"] }]), { channelId: 9, path: "__size" });
});

test("没有通道就没有曲线", () => {
  assert.equal(seedSeries([]), null);
});


test("pathScore：主信号字段高于元数据字段", () => {
  assert.ok(pathScore("speed_kph") > pathScore("header.stamp.secn"));
  assert.ok(pathScore("pose.position.x") > pathScore("header.frame_id"));
  assert.equal(pathScore("header.seq"), -1); // 元数据不参与
  assert.ok(pathScore("throttle") > pathScore("dbs_quality"));
});

test("seedSeries：同通道多个标量字段时挑主信号（速度优先于时间戳/状态位）", () => {
  const channels = [{ id: 12, paths: ["header.stamp.secn", "status", "speed_kph", "steering_deg"], recommendedPanel: "plot" }];
  assert.deepEqual(seedSeries(channels), { channelId: 12, path: "speed_kph" });
  // 位姿通道：位置分量优先于协方差
  const pose = [{ id: 26, paths: ["pose.covariance", "pose.position.x", "pose.position.y"], recommendedPanel: "plot" }];
  assert.deepEqual(seedSeries(pose), { channelId: 26, path: "pose.position.x" });
  // 全是元数据字段：退回第一个标量
  const meta = [{ id: 1, paths: ["header.seq", "status"], recommendedPanel: "plot" }];
  assert.deepEqual(seedSeries(meta), { channelId: 1, path: "header.seq" });
});
