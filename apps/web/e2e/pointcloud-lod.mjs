/** 点云 LOD e2e：分块 AABB、视锥裁剪命中率、预算抽稀、百万点解码耗时。 */
import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--enable-unsafe-webgpu"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
await page.goto((process.env.APP_URL ?? "http://localhost:5183") + "/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });

const r = await page.evaluate(async () => {
  const { decodePointCloud, CHUNK_POINTS } = await import("/src/scene/pointcloud.ts");
  const { createPointSelector, frustumPlanes, aabbInFrustum, buildCamera } = await import("/src/scene/renderer.ts");

  // 生成 N 点（球形分布，跨度 ±100m）
  const N = 1_000_000;
  const stride = 16;
  const buf = new ArrayBuffer(N * stride);
  const dv = new DataView(buf);
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    const ph = Math.acos(1 - (2 * (i + 0.5)) / N);
    const rad = 20 + (i % 50) * 1.6;
    dv.setFloat32(i * stride, rad * Math.sin(ph) * Math.cos(t), true);
    dv.setFloat32(i * stride + 4, rad * Math.sin(ph) * Math.sin(t), true);
    dv.setFloat32(i * stride + 8, rad * Math.cos(ph), true);
    dv.setFloat32(i * stride + 12, i % 255, true);
  }
  const bytes = new Uint8Array(buf);
  let latin = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) latin += String.fromCharCode(...bytes.subarray(i, i + CH));
  const b64 = btoa(latin);

  const msg = {
    t: 0,
    frameId: "lidar",
    pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
    pointStride: stride,
    count: N,
    fields: [
      { name: "x", offset: 0, type: 7 },
      { name: "y", offset: 4, type: 7 },
      { name: "z", offset: 8, type: 7 },
      { name: "intensity", offset: 12, type: 7 },
    ],
    data: b64,
  };

  const t0 = performance.now();
  const pc = decodePointCloud(msg, { mode: "field", colorField: "intensity" });
  const decodeMs = performance.now() - t0;

  // 分块
  const chunkCount = pc.chunks.length;
  const chunkOk = chunkCount === Math.ceil(pc.vertexCount / CHUNK_POINTS);
  // 每块 AABB 有效
  const boundsOk = pc.chunks.every((c) => c.min[0] <= c.max[0] && c.min[1] <= c.max[1] && c.min[2] <= c.max[2]);

  // 视锥裁剪：相机在原点附近、朝 +z 看，应只命中部分块
  const scene = { center: [0, 0, 0], radius: 100 };
  // 相机置于点云内部附近（dist 小于点云半径）→ 身后的块应被裁剪
  const cam = { yaw: 0, pitch: 0.2, dist: 25, mode2D: false };
  const mvp = buildCamera(scene, cam, 1.6);
  const planes = frustumPlanes(mvp);
  const visible = pc.chunks.filter((c) => aabbInFrustum(planes, c.min, c.max));
  const visiblePoints = visible.reduce((a, c) => a + c.count, 0);

  // 预算抽稀
  const budget = 500_000;
  const visibleChunks = visible.length;
  const select = createPointSelector();
  const result = select({...pc, budget}, mvp);
  const drawnPoints = result.stats.drawn;
  const limited = decodePointCloud(msg, {mode:"flat", maxPoints:123457});
  if (limited.vertexCount !== 123457 || limited.vertexData.length !== 123457 * 7 ||
      limited.chunks.at(-1).start + limited.chunks.at(-1).count !== 123457 ||
      result.data.length !== drawnPoints * 7 || result.stats.visibleChunks !== visibleChunks)
    throw new Error("Point budget or buffer length mismatch");

  return {
    N,
    decoded: pc.vertexCount,
    chunks: chunkCount,
    chunkOk,
    boundsOk,
    decodeMs: +decodeMs.toFixed(1),
    msPerMillion: +decodeMs.toFixed(1),
    visibleChunks,
    culledChunks: chunkCount - visibleChunks,
    visiblePoints,
    cullRatio: +(visiblePoints / pc.vertexCount).toFixed(3),
    drawnPoints,
    budget,
    underBudget: drawnPoints === Math.min(visiblePoints, budget),
  };
});
console.log(JSON.stringify(r, null, 1));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok =
  r.decoded === r.N && r.chunkOk && r.boundsOk &&
  r.visibleChunks > 0 && r.culledChunks > 0 && r.cullRatio < 0.95 &&
  r.underBudget && errors.length === 0;
console.log(ok ? `OK 点云 LOD（${r.N.toLocaleString()} 点 / 解码 ${r.decodeMs}ms / 裁剪掉 ${r.culledChunks} 块 / 绘制 ${r.drawnPoints.toLocaleString()}）` : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
