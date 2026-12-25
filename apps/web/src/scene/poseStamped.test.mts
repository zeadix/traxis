import assert from "node:assert/strict";
import { test } from "node:test";
import { isRosSceneChannel, poseFrameReady, rosToEntities } from "../ros/scene.ts";
import { parseSceneUpdate, type FrameXform } from "./parse.ts";

const header = { frame_id: "base_link" };
const position = { x: 1, y: 2, z: 3 };
const orientation = { x: 0, y: 0, z: 1, w: 1 }; // Same yaw as a normalized 90 degree rotation.
const message = { header, pose: { position, orientation } };
const decode = (value: unknown, type = "geometry_msgs/PoseStamped") =>
  rosToEntities({ type, value, t: 1, size: 100 });

test("ROS1 and ROS2 stamped poses draw the reported axes and compose TF exactly once", () => {
  for (const [encoding, schemaName] of [["ros1", "geometry_msgs/PoseStamped"], ["cdr", "geometry_msgs/msg/PoseStamped"]]) {
    assert.equal(isRosSceneChannel({ encoding, schemaName }), true);
    const entities = decode(message, schemaName);
    assert.equal(entities.length, 1);
    assert.equal(entities[0].data, message);
    assert.equal(entities[0].frame_id, "base_link");
    const local = parseSceneUpdate({ entities });
    assert.equal(local.stats.poses, 1);
    assert.equal(local.stats.arrows, 1);
    assert.deepEqual([...local.lines.vertexData.slice(0, 3)], [1, 2, 3]);
    assert.deepEqual([...local.lines.vertexData.slice(7, 10)], [1, 5, 3]);
    const transform: FrameXform = { m: Float32Array.of(0, -1, 0, 1, 0, 0, 0, 0, 1), t: [10, -5, 2] };
    const resolve = (frame: string) => frame === "base_link" ? transform : null;
    assert.equal(poseFrameReady("base_link", "map", false, resolve), true);
    const world = parseSceneUpdate({ entities }, resolve);
    assert.deepEqual([...world.lines.vertexData.slice(0, 3)], [8, -4, 5]);
    assert.deepEqual([...world.lines.vertexData.slice(7, 10)], [5, -4, 5]);
    assert.deepEqual(world.unresolvedFrames, []);
    assert.equal(orientation.w, 1, "never normalize a message in place");
  }
});

test("missing fields, invalid quaternions and unrelated frames never get a substitute pose", () => {
  for (const invalid of [
    null, {}, { pose: message.pose }, { header: { frame_id: "  " }, pose: message.pose },
    { header, pose: { position } }, { header, pose: { orientation } },
    { header, pose: { position: { ...position, y: NaN }, orientation } },
    { header, pose: { position: { ...position, x: Number.MAX_VALUE }, orientation } },
    { header, pose: { position: { ...position, z: "0" }, orientation } },
    { header, pose: { position, orientation: { x: 0, y: 0, z: 0, w: 0 } } },
    { header, pose: { position, orientation: { ...orientation, w: Infinity } } },
  ]) assert.deepEqual(decode(invalid), []);
  assert.deepEqual(decode(message, "custom/PoseStamped"), []);
  assert.equal(isRosSceneChannel({ encoding: "json", schemaName: "geometry_msgs/PoseStamped" }), false);
  assert.equal(isRosSceneChannel({ encoding: "protobuf", schemaName: "geometry_msgs/PoseStamped" }), false);
  assert.equal(poseFrameReady("map", "", true), true);
  assert.equal(poseFrameReady("", "", true), false);
  assert.equal(poseFrameReady("map", "", false), false);
  assert.equal(poseFrameReady("map", "map", false), true);
  assert.equal(poseFrameReady("map", "odom", true, () => null), false);
  assert.equal(poseFrameReady("map", "odom", false, () => ({
    m: Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1), t: [NaN, 0, 0],
  })), false);
});
