import { chromium } from "playwright";
import assert from "node:assert/strict";
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(process.env.XV_BASE ?? "http://localhost:5183");
  const result = await page.evaluate(async () => {
    const { FoxgloveConnection } = await import("/src/ros/foxglove.ts");
    const { pcmAudio, annexB } = await import("/src/ros/liveMedia.ts");
    const { LiveDataSource } = await import("/src/liveDataSource.ts");
    const { loadXvModule } = await import("/src/wasm.ts");
    const ds = new LiveDataSource("");
    ds.setWasm((await loadXvModule()).XvpPackage.new_live());
    const events = [];
    const conn = new FoxgloveConnection({
      url: "ws://127.0.0.1:17659",
      protocol: "foxglove",
      onStatus: (s) => events.push(s),
      onServiceResult: (name, value) => events.push({ name, value }),
      onMessage: (topic, bytes, time) => {
        const { type, encoding, schemaName, schema } = conn.channelInfoOf(topic);
        ds.ingest(topic, type, encoding, schemaName, schema, bytes, time);
      },
    });
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    for (const name of ["image", "cloud", "echo", "tf", "audio", "video"]) conn.subscribe("/xv_test/" + name, "");
    conn.connect();
    const service = "/xv_test/trigger";
    for (let i = 0; i < 60 && !conn.listServices().some((s) => s.name === service); i++) await pause(100);
    const key = "/xv_roundtrip.marker";
    const initial = await conn.callService(service);
    const set = conn.setParam(key, 29);
    await pause(600);
    const get = conn.getParam(key);
    const sent = conn.publishMessage("/xv_test/in", "std_msgs/msg/String", { data: "xv loop" });
    for (let i = 0; i < 12 && !ds.channelIdOf("/xv_test/echo"); i++) {
      await pause(200);
      conn.publishMessage("/xv_test/in", "std_msgs/msg/String", { data: "xv loop" });
    }
    const updated = await conn.callService(service);
    const result = { events, initial, updated, sent, set, get, channels: ds.channel_count() };
    try {
      const image = JSON.parse(ds.image_message(ds.channelIdOf("/xv_test/image"), 0));
      const bmp = await createImageBitmap(await (await fetch("data:image/bmp;base64," + image.base64)).blob());
      result.image = [image.frameId, bmp.width, bmp.height];
      bmp.close();
      const cloud = ds.ros_pointcloud2_framed(ds.channelIdOf("/xv_test/cloud"), 0);
      result.cloud = [
        ...new Float32Array(cloud.buffer, cloud.byteOffset + 4, 3),
        new TextDecoder().decode(cloud.subarray(32)),
      ];
      result.echo = JSON.parse(ds.ros_decode_message(ds.channelIdOf("/xv_test/echo"), 0)).value;
      const pcm = pcmAudio(ds.raw_message_bytes(ds.channelIdOf("/xv_test/audio"), 0), "cdr");
      result.pcm = [pcm.length, pcm.getChannelData(0)[0], pcm.getChannelData(1)[0]];
      const pkt = annexB(ds.raw_message_bytes(ds.channelIdOf("/xv_test/video"), 0), "cdr");
      const decoder = new VideoDecoder({
        output: (f) => {
          result.video = [f.displayWidth, f.displayHeight];
          f.close();
        },
        error: (e) => (result.error = String(e)),
      });
      decoder.configure({ codec: pkt.codec, optimizeForLatency: true });
      decoder.decode(new EncodedVideoChunk({ type: "key", data: pkt.bytes, timestamp: 0 }));
      await decoder.flush();
      decoder.close();
      const tfId = ds.channelIdOf("/xv_test/tf");
      const snapshot = JSON.parse(ds.tf_snapshot(tfId, ds.end_time_ns(), "map", 4));
      result.tf = snapshot.frames.lidar?.mat4[12] ?? ds.ros_decode_message(tfId, 0);
    } catch (e) {
      result.error = String(e);
    }
    conn.disconnect();
    return result;
  });
  console.log(JSON.stringify(result));
  assert.deepEqual(result.image, ["cam", 2, 1]);
  assert.deepEqual(result.cloud, [1, 2, 3, "lidar"]);
  assert.deepEqual(result.video, [96, 64]);
  assert.deepEqual(result.pcm, [800, 0.5, -0.5]);
  assert.equal(result.tf, 1.25);
  assert.equal(result.echo.data, "xv loop");
  assert.equal(result.initial.message, "17");
  assert.equal(result.updated.message, "29");
  assert.ok(result.events.some((e) => e.name?.startsWith("get-") && e.value?.[0]?.value === 29));
} finally {
  await browser.close();
}
