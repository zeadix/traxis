import assert from "node:assert/strict";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { ExtDataSource } from "../extensions/extDataSource.ts";
import { calibrationChannel, suggestCalibration } from "../panels/wallPlan.ts";
import { parseCameraCalibration, projectBox } from "../scene/camera.ts";
import { parseSceneUpdate } from "../scene/parse.ts";
import { cameraPoint, cameras } from "./cityRig.ts";
import { addFusionGeometry } from "./fusionGeometry.ts";
import { activeStreetActor, lastScan, scanPeriodNs, streetActors } from "./lidarCity.ts";
import { createTelemetrySource } from "./source.ts";

const ds = new ExtDataSource("/samples/fusion");
ds.ingestJson("/lidar/state", "state", 0, {});
addFusionGeometry(ds);
ds.finish();
const channels = JSON.parse(ds.channels_json());
const tf = ds.channelIdOf("/tf_static");
const scene = ds.channelIdOf("/perception/objects");
const near = (a, b, tolerance = 1e-9) => assert.ok(Math.abs(a - b) < tolerance, a + " vs " + b);
const snapshot = (frame, ns = 0) => JSON.parse(ds.tf_snapshot(tf, ns, frame, 4));

function transform(m, [x, y, z]) {
  return [0, 1, 2].map(i => m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12]);
}

test("all optical frames resolve through the published static poses and every fixed frame", () => {
  const { transforms } = ds.decodedAt(tf, 0);
  const root = snapshot("");
  assert.equal(root.fixed, "base_link");
  assert.deepEqual(root, JSON.parse(ds.tf_snapshot_multi(Uint16Array.of(1, tf), 30e9, "base_link", 4)));
  assert.equal(transforms.length, cameras.length);
  for (const c of cameras) {
    const name = c.name + "_optical";
    const { parent_frame_id, translation, rotation } = transforms.find(t => t.child_frame_id === name);
    assert.equal(parent_frame_id, root.frames[name].parent);
    assert.deepEqual(translation, { x: c.x, y: c.y, z: c.z });
    // Use the scene decoder to rotate a unit cube by the published quaternion.
    const cube = { pose: { position: translation, orientation: rotation }, size: { x: 1, y: 1, z: 1 } };
    const data = parseSceneUpdate({ entities: [{ cubes: [cube] }] }).meshes.cube.opaque.vertexData;
    for (let i = 0; i < 9; i++) near(data[i], root.frames[name].mat4[(i % 3) * 4 + Math.floor(i / 3)], 1e-6);
    const { fixed, frames, warnings } = snapshot(name);
    assert.equal(fixed, name);
    assert.deepEqual(warnings, []);
    assert.equal(frames[name].parent, "");
    assert.equal(frames.base_link.parent, name);
    for (const [frame, pose] of Object.entries(frames)) {
      assert.equal(pose.ageNs, 0);
      for (const local of [[0, 0, 0], [1, 2, 3], [-2, 0, 10]]) {
        const expected = cameraPoint(c, ...transform(root.frames[frame].mat4, local));
        transform(pose.mat4, local).forEach((v, i) => near(v, expected[i]));
      }
    }
  }
});

test("auto-matched CameraInfo and 3D detections project to the same pixels as the street renderer", () => {
  const candidates = channels.filter(calibrationChannel);
  assert.equal(candidates.length, cameras.length+1);
  const offset=ds.decodedAt(ds.channelIdOf("/exercise/front/shifted_info"),0);
  assert.equal(offset.k[2],cameras[0].width/2+42);
  assert.equal(offset.p[2],cameras[0].width/2+42);
  for (const c of cameras) {
    const ch = suggestCalibration("/cameras/" + c.name + "/image", candidates);
    assert.equal(ch.topic, "/cameras/" + c.name + "/camera_info");
    assert.equal(ch.count, 1);
    const raw = JSON.parse(ds.raw_message(ch.id, 30e9));
    const bytes = ds.raw_message_bytes(ch.id, 30e9);
    assert.deepEqual(Uint8Array.from(Buffer.from(raw.base64, "base64")), bytes);
    const calib = parseCameraCalibration(bytes);
    const { value, size } = JSON.parse(ds.ros_decode_message(ch.id, 30e9));
    assert.equal(size, bytes.byteLength);
    assert.deepEqual(value, ds.decodedAt(ch.id, 0));
    assert.equal(value.header.frame_id, calib.frameId);
    assert.equal(value.distortion_model, calib.model);
    for (const key of ["width", "height", "d", "k", "r", "p"]) assert.deepEqual(value[key], calib[key]);
    assert.equal(calib.frameId, c.name + "_optical");
    assert.equal(calib.source, "camerainfo");
    assert.deepEqual([calib.width, calib.height], [c.width, c.height]);
    assert.deepEqual(calib.d, [0, 0, 0, 0, 0]);
    const m = snapshot(calib.frameId).frames.base_link.mat4;
    calib.t = m.map((_, i) => m[i % 4 * 4 + Math.floor(i / 4)]);
    const seen = new Set();
    for (const index of [0, 35, 90, 140, 210, 280, lastScan]) {
      const bytes = ds.raw_message_bytes(scene, index * scanPeriodNs);
      const cubes = parseSceneUpdate(JSON.parse(new TextDecoder().decode(bytes))).meshes.cube.opaque;
      for (const a of streetActors(index).filter(activeStreetActor)) {
        if (a.id === "ego") continue;
        const instance = cubes.entityIds.indexOf(a.id);
        assert.ok(instance >= 0);
        const box = projectBox(calib, cubes.vertexData, instance * 21);
        const [x, y, z] = cameraPoint(c, a.x, a.y, a.z);
        const u = c.width / 2 + c.focal * x / z, v = c.height / 2 + c.focal * y / z;
        if (z <= 0 || u < 0 || u > c.width || v < 0 || v > c.height) continue;
        assert.equal(box?.edges.length, 12);
        assert.ok(box.x < u && box.x + box.w > u && box.y < v && box.y + box.h > v);
        // Check the first rotated corner independently of the mesh decoder.
        const [right, down, depth] = cameraPoint(c,
          a.x - a.length / 2 * Math.cos(a.yaw) + a.width / 2 * Math.sin(a.yaw),
          a.y - a.width / 2 * Math.cos(a.yaw) - a.length / 2 * Math.sin(a.yaw), a.z - a.height / 2);
        near(box.edges[0].x1, c.width / 2 + c.focal * right / depth, .001);
        near(box.edges[0].y1, c.height / 2 + c.focal * down / depth, .001);
        seen.add(a.id);
      }
    }
    assert.ok(seen.size > 0, c.name);
    if (c.name === "front") assert.ok(seen.has("lead") && seen.has("express") && seen.has("crosswalk"));
  }
});

// The panel modules use extensionless imports, and their dependencies include
// TypeScript parameter properties. Resolve only during import, without a dev server.
async function sceneModules() {
  const src = new URL("../", import.meta.url).href;
  const hooks = registerHooks({
    resolve(id, ctx, next) {
      const local = ctx.parentURL?.startsWith(src) && id.startsWith(".") && !/\.\w+$/.test(id);
      return next(local ? id + ".ts" : id, ctx);
    },
    load(url, ctx, next) {
      const m = next(url, ctx);
      if (!url.startsWith(src) || !url.endsWith(".ts")) return m;
      const source = stripTypeScriptTypes(Buffer.from(m.source).toString(), { mode: "transform" });
      return { ...m, format: "module", source };
    },
  });
  try {
    return await Promise.all([import("../scene/projection.ts"), import("../scene/store.ts")]);
  } finally {
    hooks.deregister();
  }
}

test("four-camera projection and the 3D entity store agree across the full recording and seeks", async t => {
  const [{ projectScene }, { EntityStore }] = await sceneModules();
  const ctl = new AbortController();
  t.after(() => ctl.abort());
  const source = await createTelemetrySource("/samples/fusion", ctl.signal);
  const channels = JSON.parse(source.channels_json());
  const channel = source.channelIdOf("/perception/objects");
  const store = new EntityStore();
  const seen = new Set();
  for (const index of [...Array(lastScan + 1).keys(), 140, 0, 280, 35]) {
    const ns = index * scanPeriodNs;
    if (ns < store.lastAppliedLogTime) store.reset();
    store.apply(source.decodedAt(channel, ns), ns);
    const ids = store.ids();
    assert.deepEqual(ids, streetActors(index).filter(a => a.id !== "ego" && activeStreetActor(a)).map(a => a.id));
    for (const c of cameras) {
      const imageTopic = "/cameras/" + c.name + "/image";
      const imageFrame = source.decodedAt(source.channelIdOf(imageTopic), ns).frame_id;
      const request = { ds: source, channels, scene: channel, imageTopic, imageFrame, ns };
      const { warning, boxes, lines } = projectScene(request);
      assert.equal(warning, undefined);
      assert.equal(lines.length, 12 * boxes.length);
      for (const b of boxes) assert.ok(ids.includes(b.id));
      if (boxes.length) seen.add(c.name);
      if (c.name === "front" && index === 140) {
        assert.ok(boxes.some(b => b.id === "crosswalk"));
        assert.equal(projectScene({ ...request, imageFrame: "unknown" }).warning, "wall.mismatch");
      }
    }
  }
  assert.equal(seen.size, 4);
});

test("every 10 Hz scene replaces stale detections, including on skipped frames and backward seeks", () => {
  const ch = channels.find(c => c.id === scene);
  assert.equal(ch.schemaName, "foxglove.SceneUpdate");
  assert.equal(ch.count, 301);
  for (let index = lastScan; index >= 0; index--) {
    const ns = index * scanPeriodNs;
    const { entities, deletions } = ds.decodedAt(scene, ns + scanPeriodNs - 1);
    const timestamp = { sec: Math.floor(ns / 1e9), nsec: ns % 1e9 };
    assert.deepEqual(deletions, [{ type: 1, timestamp }]);
    const actors = streetActors(index).filter(a => a.id !== "ego" && activeStreetActor(a));
    assert.deepEqual(entities.map(e => e.id), actors.map(a => a.id));
    entities.forEach((e, i) => {
      assert.equal(e.frame_id, "base_link");
      assert.deepEqual(e.timestamp, timestamp);
      const a = actors[i];
      assert.deepEqual(e.cubes[0].pose.position, { x: a.x, y: a.y, z: a.z });
      assert.deepEqual(e.cubes[0].size, { x: a.length, y: a.width, z: a.height });
    });
  }
});

test("missing time, transform and out-of-order ingestion are surfaced", () => {
  assert.equal(ds.decodedAt(scene, -1), undefined);
  const empty = JSON.parse(ds.tf_snapshot_multi(new Uint16Array(), 0, "", 4));
  for (const result of [empty, snapshot("", -1), snapshot("", NaN), snapshot("unknown")]) {
    assert.deepEqual(result.frames, {});
    assert.ok(result.warnings.length > 0);
  }
  const occupied = new ExtDataSource("occupied");
  const m = { topic: "/cameras/front/camera_info", schemaName: "sensor_msgs/msg/CameraInfo", encoding: "cdr", logTimeNs: 1 };
  const bytes = ds.raw_message_bytes(ds.channelIdOf(m.topic), 0), value = ds.decodedAt(ds.channelIdOf(m.topic), 0);
  assert.equal(occupied.ingestDecoded(m, new Uint8Array(), value), false);
  assert.equal(occupied.ingestDecoded(m, bytes, null), false);
  assert.equal(occupied.ingestDecoded({ ...m, logTimeNs: NaN }, bytes, value), false);
  assert.equal(occupied.channel_count(), 0);
  assert.ok(occupied.ingestDecoded(m, bytes, value));
  assert.equal(occupied.ingestDecoded({ ...m, schemaName: "other" }, bytes, value), false);
  assert.throws(() => addFusionGeometry(occupied));
  assert.equal(occupied.version, 1);
  assert.equal(occupied.channelIdOf("/perception/objects"), null);
});
