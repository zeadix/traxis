import test from "node:test";
import assert from "node:assert/strict";
import { LiveDataSource } from "../liveDataSource.ts";
import { isRosImageChannel } from "../ros/scene.ts";

const topic = "/camera/image/compressed";
const ros1 = "sensor_msgs/CompressedImage";
const ros2 = "sensor_msgs/msg/CompressedImage";
const jpeg = { format: "bgr8; jpeg compressed bgr8", header: { frame_id: "cam", seq: 1 },
  data: btoa(String.fromCharCode(255,216,255,224,0,1,255,217)) };
const png = { format: "png", header: { frame_id: "side", seq: 2 }, data: [137,80,78,71,13,10,26,10,0,0] };
function send(ds, msg, t, type = ros1) {
  ds.ingest(topic, type, "json", type, undefined, msg, t);
}

for (const type of [ros1, ros2]) {
  test(type + " keeps its raw JSON and unpacks only the selected ROSBridge frame", () => {
    const ds = new LiveDataSource("synthetic");
    send(ds, png, 200, type);
    send(ds, jpeg, 100, type);
    const [ch] = JSON.parse(ds.channels_json());
    assert.equal(isRosImageChannel(ch), true);
    assert.equal(ch.recommendedPanel, "image");
    assert.deepEqual(ch.paths, ["header.seq"]);
    const before = ds.residentBytes();
    assert.throws(() => ds.image_message_bytes(ch.id, 99), /Missing image/);
    const frame = JSON.parse(ds.image_message(ch.id, 250));
    assert.equal(frame.t, 200);
    assert.equal(frame.frameId, "side");
    assert.equal(frame.format, "png");
    assert.deepEqual([...Buffer.from(frame.base64, "base64")], png.data);
    const prior = JSON.parse(ds.image_message(ch.id, 150));
    assert.equal(prior.t, 100);
    assert.equal(prior.frameId, "cam");
    assert.equal(prior.format, "jpeg");
    assert.equal(prior.base64, jpeg.data);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(ds.raw_message_bytes(ch.id, 150))), jpeg);
    assert.equal(ds.residentBytes(), before);
    send(ds, jpeg, 31_000_000_000, type);
    assert.throws(() => ds.image_message(ch.id, 200), /Missing image/);
    assert.equal(ds.residentBytes(), JSON.stringify(jpeg).length);
  });
}

test("malformed or unsupported images cannot replace the last valid ROSBridge frame on rewind", () => {
  const ds = new LiveDataSource("synthetic");
  send(ds, jpeg, 1);
  let t = 1;
  for (const bad of [{}, {data: ""}, {data: "!"}, {data:[137]}, {data:[255,216,255,1.5]},
      {data:[255,216,255,-1]}, {data:[255,216,255,256]}, {...png, format:"16UC1; compressedDepth png"}]) {
    send(ds, bad, ++t);
    assert.throws(() => ds.image_message_bytes(1, t));
  }
  assert.equal(JSON.parse(ds.image_message(1, 1)).base64, jpeg.data);
  send(ds, new Uint8Array(16 * 1024 * 1024 + 1), ++t);
  assert.equal(ds.droppedOversize(), 1);
  send(ds, png, ++t);
  assert.equal(JSON.parse(ds.image_message(1, t)).format, "png");
});

test("ordinary JSON and recorded JSON with no decoder stay out of ROS image selectors", () => {
  const ds = new LiveDataSource("synthetic");
  send(ds, jpeg, 1, "demo/CompressedImage");
  const [ch] = JSON.parse(ds.channels_json());
  assert.equal(isRosImageChannel(ch), false);
  assert.equal(isRosImageChannel({encoding:"json", schemaName:ros1}), false);
  assert.throws(() => ds.image_message_bytes(ch.id, 1), /Unsupported/);
  assert.equal(isRosImageChannel({encoding:"cdr", schemaName:ros2}), true);
});
