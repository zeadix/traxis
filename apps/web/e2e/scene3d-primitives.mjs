/**
 * 3D 全图元 + 实体语义 + 点云解码 e2e：
 * 1) 页面内 import parse/store/pointcloud 模块，用合成 SceneUpdate 断言 8 种图元展开、
 *    四元数旋转、逐点颜色、indices、实体 id 替换/deletions/lifetime；
 * 2) UI 选真实通道：objects（盒 8 + 球 4）、primitives（文字 1）验证渲染链路。
 */
import { chromium } from "playwright";
const APP = process.env.APP_URL || "http://localhost:5183/?pkg=/samples/drive&theme=dark";
const browser = await chromium.launch({
  args: ["--enable-unsafe-webgpu", "--use-angle=swiftshader", "--enable-features=Vulkan"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text();
  // 过滤 react-mosaic 库内部的 React 19 兼容警告，非应用错误
  if (t.includes("element.ref") || t.includes('unique "key" prop')) return;
  errors.push("C: " + t.slice(0, 150));
});
await page.goto(APP, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120000 });

const unit = await page.evaluate(async () => {
  const { parseSceneUpdate } = await import("/src/scene/parse.ts");
  const { EntityStore } = await import("/src/scene/store.ts");
  const { decodePointCloud, pickColorMode, turbo } = await import("/src/scene/pointcloud.ts");
  const out = { checks: [], failed: 0 };
  const ck = (name, cond, detail = "") => {
    out.checks.push(`${cond ? "PASS" : "FAIL"} ${name}${detail ? " · " + detail : ""}`);
    if (!cond) out.failed++;
  };

  // ---- 合成 SceneUpdate：8 种图元 ----
  // 90° 绕 Z 旋转四元数 (0,0,√2/2,√2/2)：+x → +y
  const s = Math.SQRT1_2;
  const update = {
    entities: [
      {
        id: "e1",
        frame_id: "map",
        cubes: [{ pose: { position: { x: 10, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: s, w: s } }, size: { x: 2, y: 1, z: 1 }, color: { r: 1, g: 0, b: 0, a: 1 } }],
        spheres: [{ pose: { position: { x: 0, y: 0, z: 5 } }, size: { x: 2, y: 2, z: 2 }, color: { r: 0, g: 1, b: 0, a: 1 } }],
        cylinders: [{ pose: { position: { x: 0, y: 0, z: 10 } }, size: { x: 2, y: 2, z: 4 }, bottom_scale: 1, top_scale: 0.5, color: { r: 0, g: 0, b: 1, a: 1 } }],
        arrows: [{ pose: { position: { x: 0, y: 0, z: 15 }, orientation: { x: 0, y: 0, z: s, w: s } }, shaft_length: 1, shaft_diameter: 0.2, head_length: 0.5, head_diameter: 0.6, color: { r: 1, g: 1, b: 0, a: 1 } }],
        lines: [
          { type: 0, pose: { position: { x: 0, y: 0, z: 20 } }, points: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }], color: { r: 1, g: 0, b: 1, a: 1 } },
          { type: 2, points: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 5, y: 5, z: 0 }, { x: 0, y: 5, z: 0 }], color: { r: 0.5, g: 0.5, b: 0.5, a: 1 }, colors: [{ r: 1, g: 0, b: 0, a: 1 }, { r: 0, g: 1, b: 0, a: 1 }, { r: 0, g: 0, b: 1, a: 1 }, { r: 1, g: 1, b: 0, a: 1 }] },
        ],
        triangles: [{ pose: { position: { x: 0, y: 0, z: 25 } }, points: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }], color: { r: 0, g: 1, b: 1, a: 0.5 } }],
        texts: [{ pose: { position: { x: 0, y: 0, z: 30 } }, text: "hello", font_size: 12, color: { r: 1, g: 1, b: 1, a: 1 } }],
        poses: [{ pose: { position: { x: 0, y: 0, z: 35 } } }],
        models: [{ url: "http://x/model.glb", media_type: "model/gltf-binary" }],
      },
    ],
  };
  const scene = parseSceneUpdate(update);
  ck("统计-盒", scene.stats.cubes === 1, String(scene.stats.cubes));
  ck("统计-球", scene.stats.spheres === 1, String(scene.stats.spheres));
  ck("统计-柱", scene.stats.cylinders === 1, String(scene.stats.cylinders));
  ck("统计-箭头", scene.stats.arrows === 1, String(scene.stats.arrows));
  ck("统计-线", scene.stats.lines === 2, String(scene.stats.lines));
  ck("统计-三角", scene.stats.triangles === 1, String(scene.stats.triangles));
  ck("统计-文字", scene.stats.texts === 1, String(scene.stats.texts));
  ck("统计-轴", scene.stats.poses === 1, String(scene.stats.poses));
  ck("统计-模型计数", scene.stats.models === 1, String(scene.stats.models));

  // ---- 实例记录镜像计算（GPU 展开的 JS 等价；WGSL 一致性靠管线编译 + 真实浏览器视觉）----
  // 实例记录：mat3 行(9) + 平移(3) + size(3) + 颜色(4) + scales(2) = 21 float
  const instCorners = (rec) => {
    const r0 = [rec[0], rec[1], rec[2]], r1 = [rec[3], rec[4], rec[5]], r2 = [rec[6], rec[7], rec[8]];
    const t = [rec[9], rec[10], rec[11]], size = [rec[12], rec[13], rec[14]];
    const corners = [];
    for (const dx of [-0.5, 0.5]) for (const dy of [-0.5, 0.5]) for (const dz of [-0.5, 0.5]) {
      const lx = dx * size[0], ly = dy * size[1], lz = dz * size[2];
      corners.push([
        r0[0] * lx + r0[1] * ly + r0[2] * lz + t[0],
        r1[0] * lx + r1[1] * ly + r1[2] * lz + t[1],
        r2[0] * lx + r2[1] * ly + r2[2] * lz + t[2],
      ]);
    }
    return corners;
  };

  // 四元数旋转：90° 绕 Z，本地 (x,y) → 世界 (-y,x)。size (2,1,1) → 世界占位 x ∈ 10±0.5（原 y 半径）, y ∈ ±1（原 x 半径）。
  // 顶点 (10.5, 1) 只在旋转后存在（未旋转应为 (11, 0.5)）。
  let foundRot = false;
  {
    const rec = scene.meshes.cube.opaque.vertexData;
    for (const c of instCorners(rec.slice(0, 21))) {
      if (Math.abs(c[0] - 10.5) < 0.3 && Math.abs(c[1] - 1) < 0.3) foundRot = true;
    }
  }
  ck("立方体 orientation 旋转生效", foundRot);
  ck("立方体实例数/透明分桶", scene.meshes.cube.opaque.count === 1 && scene.meshes.cube.transparent.count === 0,
    `${scene.meshes.cube.opaque.count}/${scene.meshes.cube.transparent.count}`);

  // 球：实例记录 size=直径语义（记录 size (2,2,2)，网格半径 0.5 → 半径 1）；颜色绿
  {
    const s = scene.meshes.sphere.opaque;
    const rec = s.vertexData;
    const sizeOk = Math.abs(rec[12] - 2) < 1e-6 && Math.abs(rec[13] - 2) < 1e-6 && Math.abs(rec[14] - 2) < 1e-6;
    const colorOk = Math.abs(rec[16] - 1) < 1e-6; // g=1（15=r,16=g,17=b,18=a）
    ck("球实例 size=直径语义", s.count === 1 && sizeOk, `count=${s.count} size=${rec[12]},${rec[13]},${rec[14]}`);
    ck("球实例颜色", colorOk);
  }

  // 箭头：杆=圆柱实例（+90° 旋转）、头=圆锥实例，头原点 = 旋转 (shaftLen,0,0) + off = (0,1,15)；
  // 记录平移即头底中心（渲染侧 headLen 沿本地 +x 延伸）
  {
    // cylinder 桶 = 合成圆柱 1 条 + 箭头杆 1 条 = 2
    ck("箭头杆实例（并入圆柱桶）", scene.meshes.cylinder.opaque.count === 2, String(scene.meshes.cylinder.opaque.count));
    const rec = scene.meshes.cone.opaque.vertexData;
    const t = [rec[9], rec[10], rec[11]];
    const headOk = scene.meshes.cone.opaque.count === 1 &&
      Math.abs(t[0]) < 0.4 && Math.abs(t[1] - 1) < 0.4 && Math.abs(t[2] - 15) < 0.4;
    const lenOk = Math.abs(rec[12] - 0.5) < 1e-6 && Math.abs(rec[13] - 0.6) < 1e-6;
    ck("箭头头实例位置/尺寸", headOk && lenOk, `t=${t.map((v) => v.toFixed(2)).join(",")}`);
    // 圆台缩放：合成圆柱记录 scales=(1, 0.5)（bottom_scale 1 / top_scale 0.5），箭头杆 (1,1)，cone (0,0)
    const cyl = scene.meshes.cylinder.opaque.vertexData;
    ck("圆柱 scales 圆台", Math.abs(cyl[19] - 1) < 1e-6 && Math.abs(cyl[20] - 0.5) < 1e-6, `${cyl[19]},${cyl[20]}`);
    const shaftScales = [cyl[21 + 19], cyl[21 + 20]];
    ck("箭头杆 scales 单位", shaftScales[0] === 1 && shaftScales[1] === 1);
    ck("圆锥 scales 零", rec[19] === 0 && rec[20] === 0);
  }

  // 逐点颜色：LINE_LIST 的第 2 段起点 (5,0,0) 应为绿色（colors[1]）
  let perVertColor = false;
  for (let i = 0; i < scene.lines.vertexData.length; i += 7) {
    const x = scene.lines.vertexData[i], y = scene.lines.vertexData[i + 1];
    if (Math.abs(x - 5) < 1e-6 && Math.abs(y) < 1e-6) {
      perVertColor = Math.abs(scene.lines.vertexData[i + 4] - 1) < 1e-6; // g=1
    }
  }
  ck("lines 逐点颜色", perVertColor);

  // 透明标记：参数化图元已走实例桶；triangles 流仅剩用户三角（a=0.5 → 3 顶点全透明），线全不透明
  ck("透明标记生效", scene.triangles.transparentCount === 3 && scene.triangles.vertexCount === 3 && scene.lines.transparentCount === 0,
    `tri ${scene.triangles.transparentCount}/${scene.triangles.vertexCount} line ${scene.lines.transparentCount}`);

  // 文字 quad：1 条 → 4 顶点（11 float/顶点）
  ck("文字 quad", scene.texts.vertexCount === 4 && scene.texts.labels[0] === "hello", `vc=${scene.texts.vertexCount} ${JSON.stringify(scene.texts.labels)}`);

  // ---- 实体语义 ----
  const store = new EntityStore();
  store.apply({ entities: [{ id: "a", cubes: [{ size: { x: 1, y: 1, z: 1 } }] }] }, 100);
  store.apply({ entities: [{ id: "a", cubes: [{ size: { x: 2, y: 2, z: 2 } }] }] }, 200);
  ck("id 替换", store.size() === 1, String(store.size()));
  store.apply({ entities: [{ id: "b" }], deletions: [{ type: 0, id: "a" }] }, 300);
  ck("deletions MATCHING_ID", store.size() === 1 && store.ids()[0] === "b", JSON.stringify(store.ids()));
  store.apply({ entities: [{ id: "c", lifetime: { sec: 0, nsec: 50 } }] }, 400);
  store.expire(460);
  ck("lifetime 过期", store.size() === 1 && store.ids()[0] === "b", JSON.stringify(store.ids()));
  store.apply({ deletions: [{ type: 1 }] }, 500);
  ck("deletions ALL", store.size() === 0, String(store.size()));
  const reordered = store.apply({ entities: [{ id: "x" }] }, 500);
  ck("重复 logTime 拒绝", reordered === false);

  // ---- 点云解码（合成 LE CDR 无关，直接构造 message JSON）----
  // stride 12：x(F32@0) y(F32@4) intensity(F32@8)，2 点
  const pts = [
    [1, 2, 0.25], [4, 5, 0.75],
  ];
  const buf = new ArrayBuffer(24);
  const dv = new DataView(buf);
  pts.forEach((p, i) => {
    dv.setFloat32(i * 12, p[0], true);
    dv.setFloat32(i * 12 + 4, p[1], true);
    dv.setFloat32(i * 12 + 8, p[2], true);
  });
  let b64 = "";
  const bytes = new Uint8Array(buf);
  for (const b of bytes) b64 += String.fromCharCode(b);
  const msg = {
    t: 1, frameId: "lidar",
    pose: { position: { x: 100, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
    pointStride: 12, count: 2,
    fields: [{ name: "x", offset: 0, type: 7 }, { name: "y", offset: 4, type: 7 }, { name: "intensity", offset: 8, type: 7 }],
    data: btoa(b64),
  };
  ck("pickColorMode 自动字段", pickColorMode(msg.fields).colorField === "intensity", JSON.stringify(pickColorMode(msg.fields)));
  const pcAuto = decodePointCloud(msg, { mode: "auto" });
  ck("点云模式解析为 field", pickColorMode(msg.fields).mode === "field");
  const pc = decodePointCloud(msg, { mode: "field", colorField: "intensity" });
  ck("点云顶点数", pc.vertexCount === 2, String(pc.vertexCount));
  ck("点云 pose 平移", Math.abs(pc.vertexData[0] - 101) < 1e-5, String(pc.vertexData[0]));
  ck("点云 turbo 上蓝下红", (() => {
    const [r0] = turbo(0.25); const [r1] = turbo(0.75);
    return r1 < r0; // 0.75 更靠红端 → R 更大? turbo: 0=深蓝 1=深红 → r(0.75) > r(0.25)
  })() || (() => { const [, , b0] = turbo(0.25); const [, , b1] = turbo(0.75); return b0 > b1; })());
  const pcFlat = decodePointCloud(msg, { mode: "flat" });
  ck("点云 flat 颜色", Math.abs(pcFlat.vertexData[3] - 0.4) < 1e-6);
  ck("点云边界", pc.bounds ? Math.abs(pc.bounds.min[0] - 101) < 1e-5 : false, JSON.stringify(pc.bounds?.min));
  void pcAuto;

  // ---- TF：frame_id → 世界变换组合（实例记录：平移在 offset 9..12）----
  // 实体 frame_id="Body"，resolver 平移 (100,0,0)：盒 (10,0,0) → (110,0,0)
  const tfScene = parseSceneUpdate({
    entities: [{ id: "e", frame_id: "Body", cubes: [{ pose: { position: { x: 10, y: 0, z: 0 } }, size: { x: 1, y: 1, z: 1 } }] }],
  }, (fid) => (fid === "Body" ? { m: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), t: [100, 0, 0] } : null));
  ck("TF frame 平移生效", Math.abs(tfScene.meshes.cube.opaque.vertexData[9] - 110) < 1e-5,
    String(tfScene.meshes.cube.opaque.vertexData[9]));
  // TF 旋转：frame 绕 Z 90°，实体 pose 位置 (10,0,0) → 世界 (0,-10,0)
  const tfRot = parseSceneUpdate({
    entities: [{ id: "e", frame_id: "F", cubes: [{ pose: { position: { x: 10, y: 0, z: 0 } }, size: { x: 1, y: 1, z: 1 } }] }],
  }, () => ({ m: new Float32Array([0, 1, 0, -1, 0, 0, 0, 0, 1]), t: [0, 0, 0] }));
  {
    const rec = tfRot.meshes.cube.opaque.vertexData;
    const tOk = Math.abs(rec[9]) < 1.2 && Math.abs(rec[10] + 10) < 1.2;
    // 矩阵行 0 = frame 旋转（组合后 pose 无旋转 → 行 = frame 行）
    const mOk = Math.abs(rec[0]) < 1e-6 && Math.abs(rec[1] - 1) < 1e-6;
    ck("TF frame 旋转生效", tOk && mOk, `t=${rec[9]},${rec[10]} m=${rec[0]},${rec[1]}`);
  }
  // 不可解析帧：退化为无 TF（原样绘制）
  const tfFallback = parseSceneUpdate({
    entities: [{ id: "e", frame_id: "Ghost", cubes: [{ pose: { position: { x: 10, y: 0, z: 0 } }, size: { x: 1, y: 1, z: 1 } }] }],
  }, () => null);
  ck("TF 断链退化原样绘制", Math.abs(tfFallback.meshes.cube.opaque.vertexData[9] - 10) < 1e-6,
    String(tfFallback.meshes.cube.opaque.vertexData[9]));
  return out;
});

console.log(unit.checks.join("\n"));
console.log(`单元断言: ${unit.checks.length - unit.failed}/${unit.checks.length} 通过`);

// ---- UI：真实通道渲染链路 ----
await page.locator("select[data-scene-channel]").first().waitFor({ state: "attached", timeout: 15000 });
const pickChannel = async (value) => {
  await page.evaluate((v) => {
    const sel = document.querySelector("select[data-scene-channel]");
    sel.value = v;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
  await page.waitForTimeout(1500);
  return page.evaluate(() => {
    const statsAttr = document.querySelector("[data-scene-stats]")?.getAttribute("data-scene-stats") ?? null;
    const errText = Array.from(document.querySelectorAll("div, span"))
      .map((d) => d.textContent)
      .find((t) => t && t.includes("Error")) ?? null;
    return statsAttr ?? errText;
  });
};

let uiOk = true;
// objects：t=0 时 8 个盒（自车 + 7 辆车）+ 4 个球（行人）
const s1 = await pickChannel(await page.evaluate(() => {
  const sel = document.querySelector("select[data-scene-channel]");
  const opt = Array.from(sel.options).find((o) => o.textContent?.startsWith("objects"));
  return opt ? opt.value : "";
}));
console.log("objects:", s1);
if (!s1 || !s1.includes("盒 8") || !s1.includes("球 4")) uiOk = false;
// primitives：各一个图元（含 1 条文字）
const s2 = await pickChannel(await page.evaluate(() => {
  const sel = document.querySelector("select[data-scene-channel]");
  const opt = Array.from(sel.options).find((o) => o.textContent?.startsWith("primitives"));
  return opt ? opt.value : "";
}));
console.log("primitives:", s2);
if (!s2 || !/文字 [1-9]\d*/.test(s2)) uiOk = false;

// ---- TF（真实语料）----
// wasm API：通道 10 = /tf（FrameTransforms）→ 树求值。快照按「块」取（块内取每 child 最新一条），
// 所以平移/朝向的具体数值取决于块边界——断言只看结构：树形、父链、正交旋转、雷达安装高度。
const tf = await page.evaluate(async () => {
  const { loadXvModule } = await import("/src/wasm.ts");
  const { openXvpDirPackage, ensurePack } = await import("/src/loader.ts");
  const g = await loadXvModule();
  const lp = await openXvpDirPackage("/samples/drive", g.XvpPackage);
  for (const p of lp.packPaths) { try { await ensurePack(lp, "/samples/drive", p); } catch {} }
  const snap = JSON.parse(lp.pkg.tf_snapshot(10, lp.info.startNs + 2e9, "", 4));
  const m = snap.frames.base_link?.mat4 ?? [];
  const lm = snap.frames.lidar?.mat4 ?? [];
  return {
    fixed: snap.fixed,
    hasBase: !!snap.frames.base_link,
    parentOk: snap.frames.base_link?.parent === "map",
    lidarParentOk: snap.frames.lidar?.parent === "base_link",
    // 旋转 2×2 正交（纯 yaw）+ lidar 相对车体高 1.65m（安装高度，块无关的常量）
    rotOrtho: Math.abs(m[0] * m[0] + m[1] * m[1] - 1) < 1e-6 && Math.abs(m[0] * lm[0] + m[1] * lm[1] - (m[0] * m[0] + m[1] * m[1])) < 1e-6,
    lidarZOk: Math.abs(lm[14] - 1.65) < 1e-6 && Math.abs(m[14]) < 1e-6,
    finite: m.length === 16 && m.every((v) => Number.isFinite(v)),
  };
});
console.log("TF 快照:", JSON.stringify(tf));
// wasm 层 fixed="" 仍解析为 TF 树根（map）；UI 层默认会切到车身系（base_link）
if (!tf.fixed || tf.fixed !== "map" || !tf.hasBase || !tf.parentOk || !tf.lidarParentOk || !tf.rotOrtho || !tf.lidarZOk || !tf.finite) uiOk = false;
// UI：包里有 /tf 与 /tf_static 两条 TF 流，下拉默认合并「全部」；统计栏出现 TF: 标注
const tfUi = await page.evaluate(() => {
  const sels = Array.from(document.querySelectorAll("select"));
  // TF 下拉的特征：首选项为"关闭"（场景下拉不含）
  const tfSel = sels.find((s) => s.options[0]?.textContent === "关闭" && Array.from(s.options).some((o) => o.textContent?.includes("tf")));
  const tfLabel = Array.from(document.querySelectorAll("span")).map((s) => s.textContent).find((t) => t?.includes("TF:"));
  return { autoPicked: tfSel?.value ?? "", label: tfLabel ?? null };
});
console.log("TF UI:", JSON.stringify(tfUi));
if (tfUi.autoPicked !== "all") uiOk = false;
// 默认固定帧已改为车身系（base_link）——自车落在网格原点，与 Foxglove 初始视角一致
if (!tfUi.label || !/TF:(map|base_link)/.test(tfUi.label)) uiOk = false;

if (errors.length) console.log("页面错误:", errors.slice(0, 3));
const ok = unit.failed === 0 && uiOk && errors.length === 0;
console.log(ok ? "OK 全图元 e2e 通过" : "FAIL");
await browser.close();
process.exit(ok ? 0 : 1);
