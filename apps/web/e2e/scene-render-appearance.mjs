/** Synthetic pixel probes. Repaint each backend in place, without loading any recordings. */
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch({args: [
  "--enable-unsafe-webgpu", "--use-angle=vulkan", "--use-vulkan=swiftshader",
  "--enable-features=Vulkan", "--enable-unsafe-swiftshader",
]});
try {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  // Use the local Vite origin but keep the application and playback out of these measurements.
  await page.route("**/render-test", route => route.fulfill({contentType: "text/html", body: "<body></body>"}));
  await page.goto(new URL("/render-test", base).href);
  const report = await page.evaluate(async () => {
    const {createSceneRenderer, createPointSelector} = await import("/src/scene/renderer.ts");
    const {createSceneRenderer2D} = await import("/src/scene/renderer2d.ts");
    const {createSceneRendererWebGL2} = await import("/src/scene/rendererWebGL2.ts");
    const {appendEnvTriangles} = await import("/src/scene/environment.ts");
    const {resolveSceneStyle} = await import("/src/scene/appearance.ts");
    const select = createPointSelector();
    const points = {
      vertexCount: 6, vertexData: new Float32Array(42), sizes: new Float32Array([2,3,4,5,6,7]),
      chunks: [
        {start: 0, count: 2, min: [5,5,5], max: [6,6,6]},
        {start: 2, count: 4, min: [0,0,0], max: [1,1,1]},
      ],
    };
    const matrix = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
    const selected = [...select({...points, budget: 2}, matrix).sizes];
    const visible = [...select(points, matrix).sizes];
    const fallback = select({...points, sizes: new Float32Array(1)}, matrix).sizes === undefined;
    const adapter = await navigator.gpu?.requestAdapter();
    const device = await adapter?.requestDevice();
    const errors = [];
    device?.addEventListener("uncapturederror", e => errors.push(e.error.message));
    const camera = {yaw: 0, pitch: 0, dist: 10, target: [0,0,0], mode2D: true, pointSize: 3};
    const empty = {vertexCount: 0, vertexData: new Float32Array(), transparent: new Uint8Array(), transparentCount: 0, count: 0};
    const mesh = {opaque: empty, transparent: empty};
    const day = {
      mode: "light", background: "#ffffff", text: "#222222", border: "#939393",
      axisX: "#ffff00", axisY: "#ff0000", axisZ: "#00ff00", grid: "#222222",
      skyTop: "#116688", skyHorizon: "#116688", ground: "#cccccc", groundFar: "#eeffaa", light: .7, shadow: .5,
    };
    const night = {...day, mode: "dark", background: "#000000", grid: "#aaaaff", ground: "#222222", groundFar: "#883322"};
    const base = {
      showGrid: false, appearance: day, center: [0,0,0], radius: .8, lines: empty, triangles: empty,
      texts: {...empty, labels: []}, meshes: {cube: mesh, sphere: mesh, cylinder: mesh, cone: mesh},
    };
    const output = {errors, selected, visible, fallback};
    for (const backend of ["2d", "webgl2", "webgpu"]) {
      const canvas = document.body.appendChild(document.createElement("canvas"));
      canvas.style.cssText = "width:300px;height:300px";
      const renderer = backend === "webgpu" ? await createSceneRenderer(canvas, async () => device)
        : backend === "2d" ? createSceneRenderer2D(canvas) : createSceneRendererWebGL2(canvas);
      if (!renderer) {
        if (backend !== "webgpu" || device) errors.push("failed to initialize " + backend);
        continue;
      }
      try {
        const reader = document.createElement("canvas");
        reader.width = reader.height = 300;
        const ctx = reader.getContext("2d", {willReadFrequently: true});
        const render = (scene, view = camera) => {
          renderer.render(scene, view);
          ctx.drawImage(canvas, 0, 0, 300, 300);
          const d = ctx.getImageData(0, 0, 300, 300).data;
          return (x,y) => [...d.slice((y*300+x)*4, (y*300+x)*4+3)];
        };
        const environment = appearance => appendEnvTriangles({...base, showGrid: true, carShadow: true,
          appearance:{...appearance,backdrop:"horizon",customBackdrop:true,gradientStrength:1}});
        const view = {...camera,mode2D:false,pitch:.205};
        const backdrop = (mode, style, showGrid = false) => render(appendEnvTriangles({
          ...base, appearance:resolveSceneStyle(style,mode).environment,showGrid,
        }),view);
        const dusk = backdrop("dark", {});
        const morning = backdrop("light", {});
        const withGrid = backdrop("dark", {}, true);
        const flat = backdrop("dark", {backdrop:"flat"}, true);
        const zero = backdrop("dark", {gradientStrength:0});
        const half = backdrop("dark", {gradientStrength:.41});
        const soft = backdrop("dark", {backdrop:"soft"});
        const blue = backdrop("dark", {backdrop:"horizon"});
        const labels = ["AEB"];
        renderer.setTextAtlas(labels);
        const label = (color, style) => render({
          ...base, appearance:resolveSceneStyle({backdrop:"flat", ...style},"dark").environment,
          texts:{vertexCount:4,labels,vertexData:new Float32Array(
            [0,1,2,3].flatMap(()=>[0,0,0,0,0,color,color,color,1,18,18])),
          },
        })(150,140);
        const plates = [label(1,{}), label(0,{}), label(1,{mode:"original"}),label(1,{contrast:false})];
        const field = render(environment(day));
        const shade = render(environment({...day, shadow: 1}));
        const dark = render(environment(night));
        const sky = render(environment(day), {...camera, mode2D: false});
        const zenith = render(environment(day), {...camera, mode2D: false, pitch: -.8, target: [0,0,10]});
        const reset = render({...base, appearance: night});
        const alpha = render({...base, lines: {
          vertexCount: 4, widths: new Float32Array([6]),
          vertexData: new Float32Array([
            -3,0,0,1,0,0,.5, 3,0,0,1,0,0,.5,
            -3,-1,0,0,1,0,1, 3,-1,0,0,1,0,1,
          ]),
        }, overlayLineVertices: 2});
        const point = sizes => render({...base, points: {
          vertexCount: 1, vertexData: new Float32Array([0,0,0,1,0,0,.5]), sizes,
        }});
        const sized = point(new Float32Array([10]));
        const small = point(undefined);
        const cube = (x,a) => ({
          count: 1, vertexData: new Float32Array([1,0,0,0,1,0,0,0,1,x,0,0,1.5,1.5,1.5,0.5,0.2,0,a,1,1]),
        });
        const object = light => render({...base, appearance: {...day, light},
          meshes: {...base.meshes, cube: {opaque: cube(-2,1), transparent: cube(2,.5)}}});
        const low = object(0);
        const high = object(1);
        const silent = render({...base, meshes: {...base.meshes, cube: {...mesh, transparent: cube(0,0)}}});
        // Same draw order, opposite physical depth. A later blue joint and
        // green wire must not bleed through the red cover in front of them.
        const occlusion = z => {
          const joint = {count:1, vertexData:new Float32Array([
            1,0,0,0,1,0,0,0,1,0,0,z,.95,.95,.95,0,0,1,1,1,1])};
          const cover = cube(0,1);
          cover.vertexData[15]=1;
          cover.vertexData[16]=0;
          return render({...base, meshes:{...base.meshes,
            cube:{...mesh,opaque:cover}, sphere:{...mesh,opaque:joint}},
            lines:{vertexCount:2,widths:new Float32Array([4]),
              vertexData:new Float32Array([-2,0,-2,0,1,0,1,2,0,-2,0,1,0,1])}});
        };
        const hidden=occlusion(-1.5), exposed=occlusion(1.5);
        output[backend] = {
          plates,
          backdrop: {
            dusk:dusk(216,96), above:dusk(216,5), below:dusk(216,292),
            grid:withGrid(216,5), flat:flat(216,5), zero:zero(216,96), half:half(216,96),
            morning:morning(216,96), daylight:morning(216,5), blue:blue(216,96),
            center:soft(147,90), edge:soft(298,90),
          },
          cover:hidden(150,150), wire:hidden(115,150), joint:exposed(150,150),
          day: field(36,37), night: dark(36,37), reset: reset(150,150), sky: sky(100,80), zenith: zenith(100,40),
          shadow: field(163,157), deepShadow: shade(163,157),
          stroke: alpha(150,152), narrow: alpha(150,154), sized: sized(154,150), small: small(154,150),
          dim: low(97,149), bright: high(97,149), translucent: high(201,149), silent: silent(150,150),
        };
        if (backend === "webgl2") {
          const gl = canvas.getContext("webgl2");
          const err = gl.getError();
          if (err !== gl.NO_ERROR) errors.push("WebGL error " + err);
        }
        if (backend === "webgpu") await device.queue.onSubmittedWorkDone();
      } finally {
        renderer.destroy();
        canvas.remove();
      }
    }
    await new Promise(resolve => requestAnimationFrame(resolve));
    return output;
  });
  assert.deepEqual([...errors, ...report.errors], []);
  assert.deepEqual(report.selected, [5,7]);
  assert.deepEqual(report.visible, [4,5,6,7]);
  assert.equal(report.fallback, true);
  for (const backend of ["2d", "webgl2", "webgpu"]) {
    const r = report[backend];
    if (!r) {
      console.log("SKIP", backend, "adapter unavailable");
      continue;
    }
    assert.deepEqual(r.day, [204,204,204], backend + " day");
    assert.deepEqual(r.night, [34,34,34], backend + " night");
    assert.deepEqual(r.reset, [0,0,0], backend + " grid off");
    const b = r.backdrop;
    assert.deepEqual(r.plates,[[24,32,45],[255,255,255],[52,67,85],[52,67,85]],backend+" adaptive label plates");
    assert.deepEqual(b.above,b.grid,backend+" disabling the grid must preserve the sky");
    assert.deepEqual(b.flat,[52,67,85],backend+" flat with grid");
    assert.deepEqual(b.zero,b.flat,backend+" zero strength");
    assert.ok(b.dusk[0]>b.above[0]+80 && b.dusk[0]>b.below[0]+80,backend+" dusk horizon");
    assert.ok(b.dusk[0]>b.dusk[2]+15 && b.blue[0]<b.blue[2]-15,backend+" warm and cool horizon");
    assert.ok(b.morning[0]>b.daylight[0]+50 && b.morning[0]>b.dusk[0]+30,backend+" light horizon");
    assert.ok(b.center[0]>b.edge[0]+40,backend+" radial falloff");
    assert.ok(b.half.every((value,i)=>Math.abs(value-(b.zero[i]+b.dusk[i])/2)<3),backend+" strength");
    for (const key of Object.keys(b)) {
      const ref = report["2d"].backdrop[key];
      assert.ok(b[key].every((v,i)=>Math.abs(v-ref[i])<=3),backend+" "+key+" "+b[key]+" vs "+ref);
    }
    assert.deepEqual(r.sky, [17,102,136], backend + " sky");
    assert.deepEqual(r.zenith, [17,102,136], backend + " sky above the horizon");
    assert.ok(r.shadow[0] < 204 && r.deepShadow[0] < r.shadow[0] - 20, backend + " shadow");
    assert.ok(r.bright[0] > r.dim[0] + 20 && r.bright[0] < 200, backend + " light");
    assert.ok(r.translucent[1] > 75 && r.translucent[1] < 220, backend + " mixed alpha");
    assert.ok(r.stroke[1] > 70 && r.stroke[1] < 170 && r.narrow[1] === 255, backend + " line width");
    assert.ok(r.sized[1] > 70 && r.sized[1] < 170 && r.small[1] === 255, backend + " size reset");
    assert.ok(r.cover[0]>100 && r.cover[1]<8 && r.cover[2]<8, backend+" rear joint and wire hidden "+r.cover);
    assert.ok(r.wire[1]>180 && r.wire[0]<8, backend+" wire outside cover "+r.wire);
    assert.ok(r.joint[2]>100 && r.joint[0]<8, backend+" front joint visible "+r.joint);
    assert.deepEqual(r.silent, [255,255,255], backend + " invisible fill");
    console.log("PASS", backend, "depth, theme, lighting, shadow, alpha, line width, point size and cleanup");
  }
} finally {
  await browser.close();
}
