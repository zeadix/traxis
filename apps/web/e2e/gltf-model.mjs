/** B9 glTF e2e：构造最小 glb（三角形）→ 解析 → SceneUpdate models 渲染 → 三角形计数。 */
import { chromium } from "playwright";
const browser = await chromium.launch({ args: ["--enable-unsafe-webgpu"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });

const r = await page.evaluate(async () => {
  const { parseGlb } = await import("/src/scene/glbParser.ts");
  const { loadModel } = await import("/src/scene/gltf.ts");
  const { parseSceneUpdate } = await import("/src/scene/parse.ts");

  // 构造最小 glb：1 个三角形（3 顶点 POSITION + 3 索引）
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const posBytes = new Uint8Array(positions.buffer);
  const idxBytes = new Uint8Array(indices.buffer);
  // 对齐到 4 字节
  const pad = (n) => (4 - (n % 4)) % 4;
  const posPad = pad(posBytes.length);
  const idxPad = pad(idxBytes.length);
  const binLen = posBytes.length + posPad + idxBytes.length + idxPad;
  const json = {
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.length },
      { buffer: 0, byteOffset: posBytes.length + posPad, byteLength: idxBytes.length },
    ],
    buffers: [{ byteLength: binLen }],
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = pad(jsonBytes.length);
  const jsonLen = jsonBytes.length + jsonPad;

  const total = 12 + 8 + jsonLen + 8 + binLen;
  const glb = new Uint8Array(total);
  const dv = new DataView(glb.buffer);
  dv.setUint32(0, 0x46546c67, true); // glTF
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // JSON
  glb.set(jsonBytes, 20);
  for (let i = 0; i < jsonPad; i++) glb[20 + jsonBytes.length + i] = 0x20;
  const binOff = 20 + jsonLen;
  dv.setUint32(binOff, binLen, true);
  dv.setUint32(binOff + 4, 0x004e4942, true); // BIN
  glb.set(posBytes, binOff + 8);
  glb.set(idxBytes, binOff + 8 + posBytes.length + posPad);

  const mesh = parseGlb(glb);
  // 转 base64 走 loadModel 路径
  let b64 = "";
  for (const b of glb) b64 += String.fromCharCode(b);
  const loaded = await loadModel({ data: btoa(b64) });

  // SceneUpdate 带 models：应展开为三角流
  const scene = parseSceneUpdate(
    {
      entities: [
        {
          id: "m1",
          models: [{ pose: { position: { x: 5, y: 0, z: 0 } }, scale: { x: 2, y: 2, z: 2 }, data: btoa(b64), media_type: "model/gltf-binary" }],
        },
      ],
    },
    undefined,
    undefined,
    () => mesh,
  );

  return {
    parsed: !!mesh,
    vertexCount: mesh?.vertexCount,
    triangleCount: mesh?.triangleCount,
    color: mesh?.color,
    loadedViaBase64: !!loaded,
    sceneTriangles: scene.triangles.vertexCount,
    sceneStatsModels: scene.stats.models,
    firstVertex: scene.triangles.vertexCount > 0 ? [scene.triangles.vertexData[0], scene.triangles.vertexData[1], scene.triangles.vertexData[2]] : null,
  };
});
console.log("glTF:", JSON.stringify(r));
console.log("JS 错误:", errors.length ? errors.slice(0, 2) : "无");
const ok =
  r.parsed && r.vertexCount === 3 && r.triangleCount === 1 &&
  JSON.stringify(r.color) === "[1,0,0,1]" &&
  r.loadedViaBase64 && r.sceneTriangles === 3 && r.sceneStatsModels === 1 &&
  errors.length === 0;
console.log(ok ? "OK glTF 模型（解析+加载+场景展开）通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
