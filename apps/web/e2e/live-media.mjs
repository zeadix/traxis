import { chromium } from "playwright";
import { packets } from "./lib/annexb.mjs";
import assert from "node:assert/strict";
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183") + "/");
  await page.evaluate(async (packets) => {
    const { default: React } = await import("/node_modules/.vite/deps/react.js");
    const {
      default: { createRoot },
    } = await import("/node_modules/.vite/deps/react-dom_client.js");
    const { LiveDataSource } = await import("/src/liveDataSource.ts");
    const { LiveVideo } = await import("/src/LiveVideo.tsx");
    const { playPcm } = await import("/src/liveAudio.ts");
    const { pcmAudio } = await import("/src/ros/liveMedia.ts");
    const ds = (window.ds = new LiveDataSource(""));
    const el = document.createElement("div");
    document.body.append(el);
    const uint = (n) => (n < 128 ? [n] : [128 | (n & 127), ...uint(Math.floor(n / 128))]);
    const text = (s) => Array.from(new TextEncoder().encode(s));
    const field = (id, b) => [id * 8 + 2, ...uint(b.length), ...b];
    window.feed = (i) =>
      ds.ingest(
        "/camera",
        "",
        "protobuf",
        "foxglove.CompressedVideo",
        undefined,
        Uint8Array.from([...field(3, packets[i]), ...field(4, text("h264"))]),
        (10 + i) * 1e8,
      );
    window.feed(0);
    createRoot(el).render(React.createElement(LiveVideo, { source: ds, id: 1, encoding: "protobuf" }));
    const pcm = Uint8Array.from([
      ...field(2, [0, 64, 0, 192, ...Array(636).fill(0)]),
      ...field(3, text("pcm-s16")),
      32,
      ...uint(8000),
      40,
      2,
    ]);
    const buffer = pcmAudio(pcm, "protobuf");
    if (buffer.getChannelData(0)[0] !== 0.5 || buffer.getChannelData(1)[0] !== -0.5) throw Error("PCM");
    const ctx = new AudioContext();
    await ctx.resume();
    const starts = [];
    const { start } = AudioBufferSourceNode.prototype;
    AudioBufferSourceNode.prototype.start = function (t) {
      starts.push(t);
      start.call(this, t);
    };
    const stop = playPcm(ds, 2, "protobuf", ctx, () => {
      throw Error("PCM queue");
    });
    for (let i = 0; i < 5; i++) ds.ingest("/mic", "", "protobuf", "foxglove.RawAudio", undefined, pcm, 1e9 + i * 2e7);
    if (starts.length !== 5 || starts.some((t, i) => Math.abs(t - starts[0] - i * 0.02) > 1e-6))
      throw Error("Audio gaps");
    stop();
    await ctx.close();
    const tf = (n, x, child, parent = "map", topic = "/tf") =>
      ds.ingest(
        topic,
        "",
        "json",
        "",
        undefined,
        { transforms: [{ child_frame_id: child, parent_frame_id: parent, translation: { x } }] },
        n * 1e9,
      );
    tf(3, 3, "base");
    tf(1, 1, "base");
    tf(4, 2, "lidar", "base", "/tf_static");
    const snapshot = JSON.parse(ds.tf_snapshot_multi(new Uint16Array([3, 4]), 2e9, "lidar", 4));
    if (snapshot.frames.map.mat4[12] !== -3 || snapshot.frames.base.ageNs !== 0) throw Error(JSON.stringify(snapshot));
  }, packets);
  const pts = (n) =>
    page.waitForFunction((n) => Number(document.querySelector(".xv-live-video")?.dataset.ptsUs) === n, n, {
      timeout: 5000,
    });
  await pts(1000000);
  for (let i = 1; i < 6; i++) await page.evaluate((i) => window.feed(i), i);
  await pts(1500000);
  await page.evaluate(() => window.ds.freeze(1200000000));
  await pts(1200000);
  await page.evaluate(() => {
    for (let i = 6; i < 12; i++) window.feed(i);
  });
  await pts(1200000);
  await page.evaluate(() => window.ds.unfreeze());
  await pts(2100000);
  const bytes = await page.evaluate(() => {
    for (let i = 0; i < 10; i++)
      window.ds.ingest("/bulk" + i, "", "raw", "", undefined, new Uint8Array(2 ** 21), 5e9 + i * 5000);
    return window.ds.residentBytes();
  });
  assert.ok(bytes <= 16 * 1024 * 1024 && bytes > 12 * 1024 * 1024);
  assert.deepEqual(errors, []);
  console.log("OK Annex B, seek, resume, PCM, inverse TF, global byte limit", bytes);
} finally {
  await browser.close();
}
