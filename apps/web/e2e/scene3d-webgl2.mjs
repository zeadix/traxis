/**
 * H4 回归：WebGL2 回退渲染器的「几何/主题语义」断言。
 *
 * 背景：像素计数类测试抓不到下面两类错误——它们都真实出现过并逃过了全部 e2e：
 *  - 浅色主题下画布背景是纯黑（颜色解析不认 hex + 只在创建时读一次主题色）；
 *  - 地面网格被画成 (x,0,z) 的竖直墙（场景是 Z-up，地面应为 z=0）；
 *  - 实例化图元（盒子 / 球 / 圆柱 / 圆锥）顶点步长读错、画之前没绑回实例化程序——盒子全没了，
 *    顶点堆在世界原点。
 * 这里按世界坐标采样：把世界点用渲染器同一套 buildCamera 投到屏幕，核对画布像素。
 */
import { chromium } from "playwright";
import { addCanvasHelper } from "./helpers/canvas.mjs";

const PKG = process.env.APP_URL || "http://localhost:5183/?pkg=/samples/drive&theme=light&t=6";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
addCanvasHelper(page);
await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "gpu", {get:()=>undefined, configurable:true}));
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};

/** 世界点 → 屏幕像素邻域里「非背景」像素数（与渲染器同一套 buildCamera + 当前实际相机） */
const probeAt = (wx, wy, wz, r = 2) =>
  page.evaluate(
    async ([x, y, z, rad]) => {
      const camMod = await import("/src/scene/renderer.ts");
      const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
        t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
      );
      const canvas = window.axisProbe ?? tile?.querySelector("canvas");
      const buffers = window.__xvScene;
      const camera = window.probeCamera ?? window.__xvCamera;
      if (!canvas || !buffers || !camera) return null;
      const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      const m = camMod.buildCamera(buffers, camera, aspect);
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (cw <= 0.001) return { offscreen: true };
      const sx = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw * 0.5 + 0.5) * canvas.width;
      const sy = (1 - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / cw * 0.5 + 0.5)) * canvas.height;
      const px = Math.round(sx), py = Math.round(sy);
      if (px < rad + 1 || py < rad + 1 || px >= canvas.width - rad - 1 || py >= canvas.height - rad - 1) return { offscreen: true };
      const d = window.__readCanvas(canvas);
      const bg = window.axisProbe ? window.axisBackground : window.sceneBackground;
      let non = 0, sr = 0, sg = 0, sb = 0, peak = null, peakSat = -1;
      for (let yy = py - rad; yy <= py + rad; yy++) {
        for (let xx = px - rad; xx <= px + rad; xx++) {
          const o = (yy * canvas.width + xx) * 4;
          const diff = Math.abs(d[o] - bg[o]) + Math.abs(d[o + 1] - bg[o + 1]) + Math.abs(d[o + 2] - bg[o + 2]);
          if (diff > 24) {
            non++;
            sr += d[o]; sg += d[o + 1]; sb += d[o + 2];
            const c = [d[o], d[o + 1], d[o + 2]];
            const sat = Math.max(...c) - Math.min(...c);
            if (sat > peakSat) { peakSat = sat; peak = c; }
          }
        }
      }
      return { offscreen: false, non, avg: non ? [sr / non, sg / non, sb / non] : null, peak };
    },
    [wx, wy, wz, r],
  );

// Independent Canvas2D reference for the WebGL2 clip-space mesh. Check the
// resolved appearance against the actual CSS tokens before comparing pixels.
async function checkBackdrop(theme) {
  await page.waitForFunction(mode => window.__xvSceneRef?.appearance?.mode === mode, theme);
  const report = await page.evaluate(async () => {
    const {sceneBackdrop,drawBackdrop} = await import("/src/scene/backdrop.ts");
    const env = window.__xvSceneRef.appearance;
    const css = getComputedStyle(document.documentElement);
    const tokens = {skyTop:"3d-sky-top",skyHorizon:"3d-sky-horizon",ground:"3d-ground",
      groundFar:"3d-ground-far",background:"canvas-bg",grid:"3d-grid"};
    const matches = Object.entries(tokens).every(([key, token]) =>
      css.getPropertyValue("--xv-"+token).trim().toLowerCase().replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3") === env[key].toLowerCase());
    const canvas = document.querySelector(".xv-scene-canvas");
    const {width, height} = canvas;
    const ctx = new OffscreenCanvas(width,height).getContext("2d");
    drawBackdrop(ctx,width,height,sceneBackdrop(env,window.__xvCamera));
    const bg = window.sceneBackground = ctx.getImageData(0,0,width,height).data;
    // Compare the backdrop pass in isolation. The adaptive grid spans the far plane.
    const {createSceneRendererWebGL2} = await import("/src/scene/rendererWebGL2.ts");
    const layer = document.createElement("canvas");
    Object.assign(layer.style,{position:"fixed",left:"-4000px",width:width+"px",height:height+"px"});
    document.body.appendChild(layer);
    const renderer = createSceneRendererWebGL2(layer);
    const empty = {count:0,vertexCount:0,vertexData:new Float32Array()};
    const mesh = {opaque:empty,transparent:empty};
    renderer.render({...window.__xvSceneRef, showGrid:false, lines:empty, triangles:empty, texts:empty, points:undefined,
      meshes:{cube:mesh,sphere:mesh,cylinder:mesh,cone:mesh}},window.__xvCamera);
    const pixels = window.__readCanvas(layer);
    renderer.destroy();
    layer.remove();
    const bandCoverage = [.02,.25,.75,.98].map(y => {
      let hits = 0;
      for (let x=0;x<width;x++) {
        const o = 4 * (Math.floor(y*height)*width+x);
        if ([0,1,2].every(k => Math.abs(pixels[o+k]-bg[o+k])<= 5)) hits++;
      }
      return hits/width;
    });
    return { matches, style:env.backdrop, strength:env.gradientStrength, bandCoverage };
  });
  check(`${theme} 主题环境色及渐变像素`, report.matches && report.style === "twilight" &&
    report.strength === .82 && report.bandCoverage.every(n=>n>.5), JSON.stringify(report));
}

try {
  await page.goto(PKG, { waitUntil: "domcontentloaded" });
  check("Readback-friendly atlas retains changing labels and empty masks", await page.evaluate(async () => {
    const {buildAtlas} = await import("/src/scene/textAtlas.ts");
    const proto = OffscreenCanvas.prototype;
    const get = proto.getContext;
    let readable = 0;
    proto.getContext = function(kind, options) {
      if (kind === "2d" && options?.willReadFrequently) readable++;
      return get.call(this,kind,options);
    };
    try {
      const a = buildAtlas(["12 m"],128,64);
      const b = buildAtlas(["13 m"],128,64);
      const empty = buildAtlas([],128,64);
      return readable === 3 && a.placed === 1 && b.placed === 1 && a.data.some(Boolean)
        && a.data.some((v,i) => v !== b.data[i]) && !empty.data.some(Boolean);
    } finally { proto.getContext = get; }
  }));
  await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
  await page.waitForFunction(() =>
    !!window.__xvSceneRef?.appearance && !!window.__xvCamera && document.querySelector("[data-scene-backend]")?.dataset.sceneBackend,
    null, { timeout: 15000 },
  );

  const backend = await page.evaluate(() => {
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
    );
    const c = tile?.querySelector("canvas");
    return c?.getContext("webgl2") ? "webgl2" : "other";
  });
  if (backend !== "webgl2") {
    if (await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"))) {
      throw new Error("WebGL2 is available but the fallback did not use it");
    }
    console.log("SKIP WebGL2 语义用例：当前环境无 WebGL2");
    await browser.close();
    process.exit(0);
  }
  check("渲染后端为 WebGL2", true);

  // ---- 1. 背景跟随主题环境（浅色）----
  await checkBackdrop("light");

  await page.evaluate(async()=>{
    const {createSceneRendererWebGL2} = await import("/src/scene/rendererWebGL2.ts");
    const src = document.querySelector("[data-scene-stats] canvas");
    const c = window.axisProbe = document.createElement("canvas");
    Object.assign(c.style,{position:"fixed",left:"-4000px",width:src.clientWidth+"px",height:src.clientHeight+"px"});
    document.body.appendChild(c);
    const r = window.axisRenderer = createSceneRendererWebGL2(c);
    const empty = {count:0,vertexCount:0,vertexData:new Float32Array()};
    const mesh = {opaque:empty,transparent:empty};
    const blank = {...window.__xvScene, showGrid:false, lines:empty, triangles:empty, texts:empty, points:undefined,
      meshes:{cube:mesh,sphere:mesh,cylinder:mesh,cone:mesh}};
    // A low fixed eye puts the test points above the horizon, even with an extended grid.
    window.probeCamera = {...window.__xvCamera,yaw:0.8,pitch:0.12,dist:35,target:[0,0,0]};
    r.render(blank,window.probeCamera);
    window.axisBackground = window.__readCanvas(c);
    r.render({...blank,showGrid:true},window.probeCamera);
  });
  // ---- 2. 地面网格在 z=0 水平面：主网格线上的点都在线上 ----
  const groundPts = [
    [-5, -5, 0], [-10, -5, 0], [-5, -10, 0], [-10, -10, 0], [0, -10, 0], [-10, 0, 0],
    [5, -10, 0], [-10, 5, 0], [-15, -5, 0], [-5, -15, 0],
  ];
  let groundOn = 0;
  let groundSeen = 0;
  for (const [x, y, z] of groundPts) {
    const p = await probeAt(x, y, z);
    if (!p || p.offscreen) continue;
    groundSeen++;
    if (p.non >= 3) groundOn++;
  }
  check("地面网格：主网格线上的点都在线上（z=0 水平面）", groundSeen >= 6 && groundOn / groundSeen >= 0.8, `${groundOn}/${groundSeen}`);

  // ---- 3. 地面上方是空的（曾把网格画成竖直的墙：x∈{0,±5,10} 的整条竖线都在线上）----
  // z≥10 高于观察点，视线向上，不会与地面相交。
  let skyOn = 0;
  let skySeen = 0;
  for (const x of [0, -5, 5, 10]) {
    for (const z of [10, 12, 14]) {
      const p = await probeAt(x, 0, z);
      if (!p || p.offscreen) continue;
      skySeen++;
      if (p.non >= 3) skyOn++;
      if (process.env.XV_SKY_DBG) console.log(`  sky (${x},0,${z}): non=${p.non} avg=${JSON.stringify(p.avg)}`);
    }
  }
  check("地面上方无网格（网格不是竖直的墙）", skySeen >= 6 && skyOn === 0, `${skyOn}/${skySeen} 个采样点在线上`);

  // ---- 4. 坐标轴 x 红 / y 绿 / z 蓝（z 竖直）----
  // The moving vehicle occludes (2,0,0) at this timestamp. Exercise the same
  // renderer with an unobstructed grid, then check actual scene meshes below.
  const ax = await probeAt(2, 0, 0);
  const ay = await probeAt(0, 2, 0);
  const az = await probeAt(0, 0, 2);
  check("X 轴红色", !!ax?.peak && ax.peak[0] > 200 && ax.peak[0] - ax.peak[1] > 80, JSON.stringify(ax?.peak));
  check("Y 轴绿色", !!ay?.peak && ay.peak[1] > 200 && ay.peak[1] - ay.peak[0] > 80, JSON.stringify(ay?.peak));
  check("Z 轴蓝色（竖直）", !!az?.peak && az.peak[2] > 230 && az.peak[2] - az.peak[0] > 100, JSON.stringify(az?.peak));

  await page.evaluate(()=>{
    window.axisRenderer.destroy();
    window.axisProbe.remove();
    delete window.probeCamera;
    delete window.axisRenderer;
    delete window.axisProbe;
    delete window.axisBackground;
  });
  // ---- 5. 切到深色主题：背景跟随，网格仍在地面 ----
  await page.locator(".xv-appbar .xv-theme-toggle").click();
  await checkBackdrop("dark");
  let darkOn = 0;
  for (const [x, y, z] of groundPts.slice(0, 6)) {
    const p = await probeAt(x, y, z);
    if (p && !p.offscreen && p.non >= 3) darkOn++;
  }
  check("深色主题：地面网格仍可见", darkOn >= 4, `${darkOn}/6`);

  // ---- 6. 实例化图元画在各自的位置上、用各自的颜色 ----
  // 按实例记录里的平移与颜色逐个核对屏幕像素：图元没画出来（位置上是背景）或颜色不对都挂
  const inst = await page.evaluate(async () => {
    const camMod = await import("/src/scene/renderer.ts");
    const { INSTANCE_STRIDE } = await import("/src/scene/parse.ts");
    const tile = Array.from(document.querySelectorAll(".mosaic-tile")).find((t) =>
      t.querySelector(".mosaic-window-title")?.textContent?.includes("3D 场景"),
    );
    const canvas = tile?.querySelector("canvas");
    const buffers = window.__xvScene;
    const camera = window.__xvCamera;
    if (!canvas || !buffers || !camera) return null;
    const m = camMod.buildCamera(buffers, camera, canvas.clientWidth / Math.max(1, canvas.clientHeight));
    const d = window.__readCanvas(canvas);
    const out = { total: 0, probed: 0, onColor: 0, offscreen: 0, bad: [] };
    for (const [name, set] of Object.entries(buffers.meshes)) {
      const v = set.opaque.vertexData;
      for (let i = 0; i < set.opaque.count; i++) {
        out.total++;
        const o = i * INSTANCE_STRIDE;
        // 记录：mat3(9) + 平移(3) + 尺寸(3) + 颜色(4) + 圆台缩放(2)
        const [x, y, z] = [v[o + 9], v[o + 10], v[o + 11]];
        const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
        if (cw <= 0.001) {
          out.offscreen++;
          continue;
        }
        const sx = Math.round(((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw * 0.5 + 0.5) * canvas.width);
        const sy = Math.round((1 - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / cw * 0.5 + 0.5)) * canvas.height);
        if (sx < 2 || sy < 2 || sx >= canvas.width - 2 || sy >= canvas.height - 2) {
          out.offscreen++;
          continue;
        }
        // 3×3 均色（和，9 个像素）。着色系数在 0.45–1 之间，所以每个通道要落在 [0.45c, c] 附近
        const px = [0, 0, 0];
        for (let yy = sy - 1; yy <= sy + 1; yy++) {
          for (let xx = sx - 1; xx <= sx + 1; xx++) {
            const at = (yy * canvas.width + xx) * 4;
            px[0] += d[at];
            px[1] += d[at + 1];
            px[2] += d[at + 2];
          }
        }
        out.probed++;
        const tol = 36;
        const ok = px.every((p, c) => {
          const base = v[o + 15 + c] * 255;
          return p >= (base * 0.45 - tol) * 9 && p <= (base + tol) * 9;
        });
        if (ok) {
          out.onColor++;
        } else if (out.bad.length < 4) {
          out.bad.push({
            name,
            at: [x, y, z].map((n) => +n.toFixed(1)),
            color: [v[o + 15], v[o + 16], v[o + 17]].map((n) => Math.round(n * 255)),
            px: px.map((n) => Math.round(n / 9)),
          });
        }
      }
    }
    return out;
  });
  check(
    "实例化图元在各自的位置上、颜色正确",
    !!inst && inst.total > 0 && inst.probed >= 3 && inst.onColor / inst.probed >= 0.75,
    inst ? `${inst.onColor}/${inst.probed} 个在屏实例颜色相符（共 ${inst.total}，屏外 ${inst.offscreen}）${inst.bad.length ? ` 不符=${JSON.stringify(inst.bad)}` : ""}` : "没有 3D 面板 / 场景 / 相机",
  );

  check("无页面错误", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL WebGL2 语义：${failed} 项未通过` : `OK WebGL2 语义全部通过（${results.length} 项）`);
process.exit(failed ? 1 : 0);
