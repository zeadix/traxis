/**
 * 性能基准（P3）：测量关键路径耗时，输出可对比的 JSON。
 * 覆盖：包打开、索引解析、通道枚举、numeric_series 全量扫描、SceneUpdate 解析、点云解码。
 */
import { chromium } from "playwright";

const APP = process.env.APP_URL || "http://localhost:5183/?pkg=/samples/drive&theme=dark";
const browser = await chromium.launch({ args: ["--enable-unsafe-webgpu", "--use-angle=swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(APP, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });

const bench = await page.evaluate(async () => {
  const { loadXvModule } = await import("/src/wasm.ts");
  const { openXvpDirPackage, ensurePack } = await import("/src/loader.ts");
  const { parseSceneUpdate } = await import("/src/scene/parse.ts");
  const { decodePointCloud } = await import("/src/scene/pointcloud.ts");

  const time = (label, fn, iters = 1) => {
    const t0 = performance.now();
    let out;
    for (let i = 0; i < iters; i++) out = fn();
    return { label, ms: +( (performance.now() - t0) / iters ).toFixed(3), out };
  };

  const t0 = performance.now();
  const g = await loadXvModule();
  const tWasm = performance.now() - t0;

  const t1 = performance.now();
  const lp = await openXvpDirPackage("/samples/drive", g.XvpPackage);
  const tOpen = performance.now() - t1;

  const t2 = performance.now();
  for (const p of lp.packPaths) { try { await ensurePack(lp, "/samples/drive", p); } catch {} }
  const tPacks = performance.now() - t2;

  const channels = JSON.parse(lp.pkg.channels_json());
  const sceneCh = channels.find((c) => c.recommendedPanel === "scene3d") ?? channels.find((c) => c.encoding === "json");

  // SceneUpdate 解析（取一条消息）
  const raw = JSON.parse(lp.pkg.raw_message(sceneCh.id, lp.info.startNs + 1e9));
  const msgBytes = Uint8Array.from(atob(raw.base64), (c) => c.charCodeAt(0));
  const update = JSON.parse(new TextDecoder().decode(msgBytes));
  const tParse = time("parseSceneUpdate", () => parseSceneUpdate(update), 20);

  // numeric_series 全量扫描
  const tSeries = time("numeric_series(__size, 全时段)", () => lp.pkg.numeric_series(1, lp.info.startNs, lp.info.endNs, "__size", ""), 5);

  // 点云合成基准（10 万点）
  const N = 10_000;
  const stride = 16;
  const buf = new ArrayBuffer(N * stride);
  const dv = new DataView(buf);
  for (let i = 0; i < N; i++) {
    dv.setFloat32(i * stride, (i % 1000) * 0.1, true);
    dv.setFloat32(i * stride + 4, ((i / 1000) | 0) * 0.1, true);
    dv.setFloat32(i * stride + 8, (i % 7) * 0.3, true);
    dv.setFloat32(i * stride + 12, i % 255, true);
  }
  const bytes = new Uint8Array(buf);
  let latin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    latin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  const b64 = btoa(latin);
  const pcMsg = {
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
  // 自检：base64 解码长度必须等于 N*stride
  const decodedLen = atob(pcMsg.data).length;
  if (decodedLen !== N * stride) {
    throw new Error(`点云缓冲长度不符：${decodedLen} != ${N * stride}`);
  }
  const tPoint = time(`decodePointCloud(${N.toLocaleString()} 点)`, () => decodePointCloud(pcMsg, { mode: "field", colorField: "intensity" }), 3);

  return {
    wasmInitMs: +tWasm.toFixed(2),
    openPackageMs: +tOpen.toFixed(2),
    loadAllPacksMs: +tPacks.toFixed(2),
    packCount: lp.packPaths.length,
    channelCount: channels.length,
    messageCount: lp.info.messageCount,
    parseSceneUpdateMs: tParse.ms,
    numericSeriesMs: tSeries.ms,
    decodePointCloudMs: tPoint.ms,
    pointCount: N,
  };
});

console.log(JSON.stringify(bench, null, 2));
await browser.close();
