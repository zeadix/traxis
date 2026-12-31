import {test} from "node:test";
import assert from "node:assert/strict";
import {createMediaRenderer, getSharedDevice, isSoftwareDevice, onSharedDeviceLost, prepareMediaCapture} from "./video-pipeline.ts";
import {dimensions, directWallVideo, preferWallGL, softwareAdapter} from "./media.ts";
import {gpuTimer, glTimer} from "./media-timer.ts";

const noop = () => {};
const glOptions = {kind:"image",start:"webgl2"} as const;
const pixels = {width:64,height:32,close:() => assert.fail("borrowed image closed")};

function fakeGL(overrides = {}) {
  const calls: string[] = [];
  const gl = {
    getExtension:()=>null, getParameter:()=>2048, getError:()=>0, NO_ERROR:0,
    createProgram:()=>({}), createTexture:()=>({}), createShader:()=>({}),
    shaderSource:noop, compileShader:noop, attachShader:noop, deleteShader:noop,
    linkProgram:noop, getProgramParameter:()=>true, useProgram:noop,
    bindTexture:noop, texParameteri:noop, pixelStorei:noop, isContextLost:()=>false,
    viewport:()=>calls.push("resize"), texImage2D:()=>calls.push("upload"),
    drawArrays:()=>calls.push("draw"), deleteTexture:()=>calls.push("freeTexture"),
    deleteProgram:()=>calls.push("freeProgram"),
    ...overrides,
  };
  const canvas = Object.assign(new EventTarget(), {
    width:1, height:1, isConnected:true,
    getContext(kind: string) { calls.push(kind); return kind === "webgl2" ? gl : null; },
  });
  return {canvas,calls};
}

test("source readiness and conservative software adapter recognition", () => {
  assert.deepEqual(dimensions({complete:false,naturalWidth:42,naturalHeight:5}),[0,0]);
  assert.deepEqual(dimensions({complete:true,naturalWidth:42,naturalHeight:5}),[42,5]);
  assert.deepEqual(dimensions({displayWidth:20,displayHeight:8,codedWidth:24}),[20,8]);
  assert.equal(softwareAdapter("ANGLE (Google, Vulkan SwiftShader Device)"),true);
  assert.equal(softwareAdapter("LLVMpipe"),true);
  assert.equal(softwareAdapter("Intel",true),true);
  assert.equal(softwareAdapter("NVIDIA GeForce"),false);
  assert.equal(softwareAdapter("generic renderer"),undefined);
});

test("WebGL reuses dimensions, refreshes paused capture without uploading and aborts only once", async () => {
  const abort = new AbortController();
  const {canvas,calls} = fakeGL();
  const renderer = await createMediaRenderer(canvas,{...glOptions,signal:abort.signal,onFailure:assert.fail});
  assert.equal(renderer?.backend,"webgl2");
  assert.equal(renderer.render({width:0,height:10}),false);
  assert.equal(renderer.render(pixels),true);
  assert.equal(renderer.render({...pixels,displayWidth:64,displayHeight:32}),true);
  assert.equal(canvas.width,64);
  assert.equal(canvas.height,32);
  prepareMediaCapture(canvas);
  abort.abort();
  renderer.destroy();
  prepareMediaCapture(canvas);
  canvas.dispatchEvent(new Event("webglcontextlost"));
  assert.equal(renderer.render(pixels),false);
  assert.deepEqual(calls,["webgl2","resize","upload","draw","upload","draw","draw","freeTexture","freeProgram"]);
});

test("unclaimed canvas can fall back to 2D and an aborted attempt never requests a context", async () => {
  const {canvas,calls} = fakeGL();
  assert.equal(await createMediaRenderer(canvas,{...glOptions,signal:AbortSignal.abort()}),null);
  assert.deepEqual(calls,[]);
  const missing = {getContext:() => null};
  assert.equal(await createMediaRenderer(missing,{...glOptions,onFailure:assert.fail}),null);
  const disabled = {getContext:() => { throw Error("GL unavailable"); }};
  assert.equal(await createMediaRenderer(disabled,{...glOptions,onFailure:assert.fail}),null);
});

test("link, upload and context loss fail once after a claimed WebGL canvas and release resources", async () => {
  for (const problem of ["link","upload","loss"]) {
    const failures = [];
    const {canvas,calls} = fakeGL({
      getProgramParameter:()=>problem !== "link",
      getError:()=>problem === "upload" ? 0x505 : 0,
    });
    const renderer = await createMediaRenderer(canvas,{...glOptions,onFailure:f=>failures.push(f)});
    assert.equal(!!renderer,problem !== "link");
    if (problem === "upload") assert.equal(renderer.render(pixels),false);
    canvas.dispatchEvent(new Event("webglcontextlost"));
    canvas.dispatchEvent(new Event("webglcontextlost"));
    renderer?.destroy();
    assert.deepEqual(failures,["webgl2"]);
    assert.deepEqual(calls.filter(c=>c.startsWith("free")),["freeTexture","freeProgram"]);
  }
});

test("camera startup yields to frame requests and avoids driver flushes and releases cancelled canvases", async () => {
  const options = {kind:"video",start:"webgl2",onFailure:assert.fail};
  const abort = new AbortController(), during = new AbortController();
  const skipped = fakeGL();
  const first = createMediaRenderer(skipped.canvas,{...options,signal:abort.signal});
  const order = [];
  const cameras = [0,1,2].map(i => fakeGL({
    flush: assert.fail,
    linkProgram() { order.push("link" + i); if (i === 2) during.abort(); },
    getProgramParameter() { order.push("status" + i); return true; },
  }));
  const tasks = cameras.map(({canvas},i) =>
    createMediaRenderer(canvas,{...options,signal:i === 2 ? during.signal : undefined}));
  await Promise.resolve();
  abort.abort();
  assert.deepEqual(order,[]);
  assert.equal(await first,null);
  assert.deepEqual(skipped.calls,[]);
  const views = await Promise.all(tasks);
  try {
    assert.deepEqual(order,["link0","status0","link1","status1","link2","status2"]);
    assert.equal(views[2],null);
    assert.deepEqual(cameras[2].calls,["webgl2","freeTexture","freeProgram"]);
    assert.ok(views[0].render(pixels) && views[1].render(pixels));
  } finally { for (const view of views) view?.destroy(); }
});

test("closed or unsupported GL timing never probes the driver during startup", () => {
  let probes = 0;
  const dataset = {};
  globalThis.document = {documentElement:{dataset}};
  try {
    const clock = glTimer({getExtension(){ probes++; return null; }},assert.fail);
    assert.equal(clock.start(),false);
    assert.equal(probes,0);
    dataset.renderMonitor = "open";
    assert.equal(clock.start(),false);
    assert.equal(clock.start(),false);
    clock.dispose();
    assert.equal(probes,1);
  } finally { delete globalThis.document; }
});

test("multi-camera budget reserves GL contexts and releases slots on teardown", async () => {
  const renderers = await Promise.all(Array.from({length:10},()=>createMediaRenderer(fakeGL().canvas,glOptions)));
  const {canvas,calls} = fakeGL();
  let budget = 0;
  const options = {...glOptions,onBudget:()=>budget++,onFailure:assert.fail};
  try {
    assert.ok(renderers.every(Boolean));
    assert.equal(await createMediaRenderer(canvas,options),null);
    assert.equal(budget,1);
    assert.equal(calls.length,0);
    renderers.pop().destroy();
    renderers.push(await createMediaRenderer(canvas,options));
    assert.ok(renderers.at(-1));
    assert.equal(budget,1);
  } finally { for (const renderer of renderers) renderer?.destroy(); }
});

test("only the measured automatic wall selects native GL and a refused context leaves WebGPU available", async () => {
  const ua = "Mozilla/5.0 (X11; Linux x86_64) Chrome/151.0";
  assert.ok(preferWallGL(ua,"NVIDIA"));
  assert.ok(!preferWallGL(ua,"intel"));
  assert.ok(!preferWallGL(ua));
  assert.ok(!preferWallGL("Linux Android Chrome/151","nvidia"));
  assert.ok(!preferWallGL("Linux Firefox/150","nvidia"));
  assert.ok(!preferWallGL("Windows Chrome/151","nvidia"));
  const lost = Promise.withResolvers();
  const device = {lost:lost.promise,createShaderModule:()=>({}),
    createRenderPipelineAsync:async()=>({getBindGroupLayout:()=>({})})};
  const before = Object.getOwnPropertyDescriptor(navigator,"userAgent");
  Object.defineProperty(navigator,"userAgent",{value:ua,configurable:true});
  navigator.gpu = {
    requestAdapter:async()=>({info:{vendor:"nvidia"},requestDevice:async()=>device}),
    getPreferredCanvasFormat:()=>"bgra8unorm",
  };
  try {
    const options = {kind:"video",denseWall:true,onFailure:assert.fail};
    const {canvas,calls} = fakeGL();
    const gl = await createMediaRenderer(canvas, options);
    assert.equal(gl?.backend,"webgl2");
    assert.deepEqual(calls,["webgl2"]);
    gl.destroy();
    for (const denseWall of [false,true]) {
      const requests = [];
      const onlyGPU = {getContext(name,attr) {
        requests.push(name);
        if (name === "webgl2") { assert.ok(attr.failIfMajorPerformanceCaveat); return null; }
        return {configure:noop,unconfigure:noop};
      }};
      const gpu = await createMediaRenderer(onlyGPU,{...options,denseWall});
      assert.equal(gpu?.backend,"webgpu");
      assert.deepEqual(requests,denseWall ? ["webgl2","webgpu"] : ["webgpu"]);
      gpu.destroy();
    }
  } finally {
    lost.resolve({reason:"destroyed"});
    await lost.promise;
    if (before) Object.defineProperty(navigator,"userAgent",before);
    else delete navigator.userAgent;
    delete navigator.gpu;
  }
});

test("WebGPU requests coalesce, optional timing can fail, and bound failures do not reuse the canvas", async () => {
  let adapterRequests = 0;
  const lost = Promise.withResolvers();
  const device = {
    lost:lost.promise,
    createShaderModule:()=>({}),
    createRenderPipelineAsync:async()=>({getBindGroupLayout:()=>({})}),
  };
  navigator.gpu = {
    requestAdapter: async () => {
      adapterRequests++;
      return {
        info:{description:"Vulkan SwiftShader"},
        features:new Set(["timestamp-query"]),
        requestDevice: async options => {
          if (options) throw Error("optional feature unavailable");
          return device;
        },
      };
    },
    getPreferredCanvasFormat:()=>"bgra8unorm",
  };
  try {
    const abort = new AbortController();
    const unused = fakeGL();
    const canceled = createMediaRenderer(unused.canvas,{kind:"image",signal:abort.signal});
    abort.abort();
    const [a,b] = await Promise.all([getSharedDevice(),getSharedDevice()]);
    assert.equal(a,device);
    assert.equal(a,b);
    assert.equal(isSoftwareDevice(device),true);
    assert.equal(isSoftwareDevice({}),undefined);
    assert.equal(adapterRequests,2);
    assert.equal(await canceled,null);
    assert.deepEqual(unused.calls,[]);
    const {canvas,calls} = fakeGL();
    const gl = await createMediaRenderer(canvas,{kind:"image",onFailure:assert.fail});
    assert.equal(gl?.backend,"webgl2");
    assert.deepEqual(calls,["webgpu","webgl2"]);
    gl.destroy();

    const bound = [];
    const broken = {
      getContext(name) {
        bound.push(name);
        return {configure() { throw Error("device lost"); },unconfigure() { bound.push("dispose"); }};
      },
    };
    assert.equal(await createMediaRenderer(broken,{kind:"image",onFailure:f=>bound.push("failed "+f)}),null);
    assert.deepEqual(bound,["webgpu","dispose","failed webgpu"]);

    const losses = [];
    const unsubscribe = onSharedDeviceLost(unexpected=>losses.push(unexpected));
    async function lose(reason) {
      const d = Promise.withResolvers();
      navigator.gpu.requestAdapter = async () => ({requestDevice: async () => ({lost:d.promise})});
      assert.ok(await getSharedDevice());
      d.resolve({reason});
      await d.promise;
    }
    lost.resolve({reason:"destroyed"});
    await lost.promise;
    await lose("unknown");
    await lose("unknown");
    assert.equal(await getSharedDevice(),null);
    assert.deepEqual(losses,[false,true,true]);
    unsubscribe();
  } finally {
    delete navigator.gpu;
    lost.resolve({});
    await lost.promise;
  }
});

test("timestamp sampling stays dormant with a closed monitor and ignores late completions", async () => {
  let freed = 0, created = 0;
  const dataset = {};
  globalThis.document = {documentElement:{dataset}};
  try {
    const results = [];
    const device = {
      features:new Set(["timestamp-query"]),
      createQuerySet:()=>{ created++; return {destroy(){freed++;}}; },
      createBuffer:()=>({
        mapAsync:async()=>{}, unmap:noop, destroy(){freed++;},
        getMappedRange:()=>new BigUint64Array([124n,2500124n]).buffer,
      }),
    };
    assert.equal(gpuTimer(device),undefined);
    for (const late of [false,true]) {
      const timer = gpuTimer(device,ms=>results.push(ms));
      dataset.renderMonitor = "closed";
      assert.equal(timer.begin(),undefined);
      assert.equal(freed,created * 3);
      dataset.renderMonitor = "open";
      assert.ok(timer.begin());
      timer.encode({resolveQuerySet:noop,copyBufferToBuffer:noop});
      const read = timer.readback();
      assert.equal(timer.begin(),undefined);
      if (late) timer.dispose();
      await read;
      timer.dispose();
    }
    assert.deepEqual(results,[2.5]);
    assert.equal(freed,6);
  } finally { delete globalThis.document; }
});

test("GL elapsed queries filter disjoint clocks, support paused images and release on close", async () => {
  const results = [];
  let deleted = 0;
  globalThis.document = {documentElement:{dataset:{renderMonitor:"open"}}};
  try {
    for (const mode of ["valid","disjoint","dispose"]) {
      const gl = {
        getExtension:()=>({TIME_ELAPSED_EXT:1,GPU_DISJOINT_EXT:2}),
        getParameter:()=>mode === "disjoint",
        QUERY_RESULT_AVAILABLE:3, QUERY_RESULT:4,
        createQuery:()=>({}), beginQuery:noop, endQuery:noop,
        deleteQuery:()=>deleted++, isContextLost:()=>false,
        getQueryParameter:(_,property)=>property === 3 ? true : 4_125_000,
      };
      const timer = glTimer(gl,ms=>results.push(ms));
      assert.ok(timer.start());
      timer.stop();
      assert.equal(timer.start(),false);
      if (mode === "dispose") timer.dispose();
      await new Promise(resolve => setTimeout(resolve,48));
      timer.dispose();
      assert.equal(timer.start(),false);
    }
    assert.equal(deleted,3);
    assert.deepEqual(results,[4.125]);
  } finally { delete globalThis.document; }
});

test("wall stages one exact frame, restores paused capture and backs off after a miss", async () => {
  const {createMediaGL}=await import("./media-gl.ts");
  const uploads=[];
  const {canvas,calls}=fakeGL({texImage2D(...args){uploads.push(args.at(-1));}});
  const a={displayWidth:64,displayHeight:32,timestamp:300};
  const b={...a}, c={...a};
  let closed=0;
  const paused={...a,close(){closed++;}};
  const surface=createMediaGL(canvas,{kind:"video",captureFrame:()=>paused},assert.fail,true);
  surface.draw(a,64,32);
  surface.stage(b, 1);
  assert.equal(uploads.length,1);
  surface.stage(b, 12);
  surface.stage(c, 12);
  surface.redraw();
  assert.equal(closed,1);
  assert.equal(uploads[2],paused);
  surface.stage(b, 12);
  surface.draw({...b},64,32,b);
  assert.equal(uploads.length,4);
  surface.stage(a, 12);
  surface.draw(c,64,32,c);
  assert.equal(uploads[5],c);
  surface.stage(a, 12);
  assert.equal(uploads.length,6);
  surface.dispose();
  surface.stage(a, 12);
  assert.equal(uploads.length,6);
  assert.equal(calls.filter(c=>c==="freeTexture").length,1);
});

test("a slow GL upload defers speculation until a longer idle slot", async t => {
  const {createMediaGL}=await import("./media-gl.ts");
  let now=0, count=0;
  t.mock.method(performance,"now",()=>now);
  const {canvas}=fakeGL({texImage2D(){count++; now+=8;}});
  const surface=createMediaGL(canvas,{kind:"video", captureFrame:noop},assert.fail,true);
  const f={displayWidth:64,displayHeight:32};
  surface.draw(f,64,32);
  surface.stage(f, 6);
  assert.equal(count,1);
  surface.stage(f, 10);
  assert.equal(count,2);
  surface.dispose();
});

test("repeated wall misses back off without delaying direct draws, then recover", async t => {
  const {createMediaGL}=await import("./media-gl.ts");
  let now=0;
  t.mock.method(performance,"now",()=>now);
  const {canvas,calls}=fakeGL();
  const surface=createMediaGL(canvas,{kind:"video", captureFrame:noop},assert.fail,true);
  const f={displayWidth:64,displayHeight:32};
  const uploads=()=>calls.filter(c=>c==="upload").length;
  const stage=(expected:boolean)=>{
    const before=uploads();
    surface.stage(f,12);
    assert.equal(uploads()-before,Number(expected));
  };
  const draw=(hit:boolean)=>surface.draw(f,64,32,hit ? f : {});
  draw(false);
  stage(true); draw(false);
  now=999; stage(false); draw(false);
  now=1000; stage(true); draw(true);
  stage(true); draw(false);
  now=2999; stage(false);
  now=3000;
  for (let i=0;i<4;i++) { stage(true); draw(true); }
  stage(true); draw(false);
  now=4000; stage(true);
  surface.dispose();
});

test("wall continues direct uploads after a failed speculative upload",async()=>{
  const {createMediaGL}=await import("./media-gl.ts");
  let count=0;
  const {canvas}=fakeGL({texImage2D(){if (++count===2) throw Error("upload");}});
  const surface=createMediaGL(canvas,{kind:"video",captureFrame:noop},assert.fail,true);
  const f={displayWidth:64,displayHeight:32};
  surface.draw(f,64,32);
  surface.stage(f, 12);
  surface.stage(f, 12);
  assert.equal(surface.draw(f,64,32,f),true);
  assert.equal(count,3);
  surface.dispose();
});

test("a native camera wall rebuilds the same canvas once, never reuses a lost texture", async () => {
  const {createMediaGL} = await import("./media-gl.ts");
  let missing = false, restored = 0, failed = 0;
  const {canvas,calls} = fakeGL({isContextLost:()=>missing});
  const video = {displayWidth:64, displayHeight:32, timestamp:0};
  const surface = createMediaGL(canvas, {kind:"video", captureFrame:noop, onRestored:()=>restored++},
    () => failed++, true);
  assert.ok(surface.draw(video,64,32));
  surface.stage(video,10);
  missing = true;
  assert.equal(surface.draw(video,64,32),false);
  assert.equal(canvas.dispatchEvent(new Event("webglcontextlost",{cancelable:true})),false);
  assert.equal(surface.draw(video,64,32),false);
  surface.redraw();
  missing = false;
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  assert.equal(restored,1);
  assert.ok(surface.draw(video,64,32,video));
  assert.equal(calls.filter(c=>c==="upload").length,3);
  canvas.dispatchEvent(new Event("webglcontextlost"));
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  assert.equal(failed,1);
  assert.equal(restored,1);
  surface.dispose();
  assert.equal(calls.filter(c=>c==="freeTexture").length,2);
});

test("a native wall timeout falls back once, while unmount cancels pending recovery", async () => {
  const {createMediaGL} = await import("./media-gl.ts");
  let failures = 0;
  const rows = [0,1].map(() => {
    const {canvas} = fakeGL();
    const surface = createMediaGL(canvas, {kind:"video",onRestored:assert.fail}, () => failures++, true);
    canvas.dispatchEvent(new Event("webglcontextlost"));
    return {surface, canvas};
  });
  rows[0].surface.dispose();
  await new Promise(resolve=>setTimeout(resolve,150));
  for (const {canvas, surface} of rows) {
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    surface.dispose();
  }
  assert.equal(failures,1);
});

test("a refused context rebuild signals fallback only once and leaves no live canvas", async () => {
  const {createMediaGL} = await import("./media-gl.ts");
  let failures = 0;
  const {canvas,calls} = fakeGL();
  const surface = createMediaGL(canvas, {kind:"video",onRestored:assert.fail}, () => failures++, true);
  canvas.dispatchEvent(new Event("webglcontextlost"));
  canvas.getContext = () => null;
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  canvas.dispatchEvent(new Event("webglcontextrestored"));
  assert.equal(surface.draw(pixels,64,32),false);
  surface.dispose();
  assert.equal(failures,1);
  assert.equal(calls.filter(c=>c==="freeTexture").length,1);
});

test("direct VideoFrame import is restricted to the measured native driver",()=>{
  const ua="X11 Linux Chrome/148";
  const native="ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 4060, OpenGL 4.5)";
  assert.equal(directWallVideo(ua,native),true);
  assert.equal(directWallVideo(ua,"ANGLE (NVIDIA, SwiftShader)"),false);
  assert.equal(directWallVideo(ua,"Intel"),false);
  assert.equal(directWallVideo(ua,""),false);
  assert.equal(directWallVideo("Windows Chrome/148",native),false);
});
