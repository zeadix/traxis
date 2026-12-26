import assert from "node:assert/strict";
import {test} from "node:test";
import {createMediaRenderer, prepareMediaCapture} from "./video-pipeline.ts";

test("native WebGPU video retains one clone for capture, falls back and releases it on teardown", async () => {
  const events: string[] = [];
  const lost = Promise.withResolvers();
  let reject = false;
  let buildingUpload = false;
  let parallel = false;
  const layouts: boolean[] = [];
  function frame(id: number) {
    return {
      displayWidth:1920, displayHeight:1080, timestamp:id,
      clone:() => ({id, close:() => events.push("close"+id)}),
      close:() => assert.fail("source owned by the player"),
    };
  }
  const device = {
    lost:lost.promise,
    createShaderModule:({code}) => ({external:code.includes("texture_external")}),
    createRenderPipelineAsync:async ({fragment}) => {
      const {external} = fragment.module;
      if (external) parallel = buildingUpload;
      else {
        buildingUpload = true;
        await Promise.resolve();
        buildingUpload = false;
      }
      return {external, getBindGroupLayout:() => { layouts.push(external); return {external}; }};
    },
    importExternalTexture:({source}) => {
      events.push("import"+source.id);
      if (reject) throw Error("unsupported video");
      return {};
    },
    createBindGroup:() => ({}),
    createCommandEncoder:() => ({
      beginRenderPass:() => ({
        setPipeline:p => events.push(p.external ? "sample" : "blit"),
        setBindGroup(){}, draw(){}, end(){},
      }),
      finish:() => ({}),
    }),
    createTexture:() => ({destroy:() => events.push("free"), createView:() => ({})}),
    pushErrorScope(){}, popErrorScope:async () => null,
    queue:{copyExternalImageToTexture:() => events.push("upload"), submit(){}},
  };
  const canvas = {
    getContext:() => ({
      configure(){}, unconfigure(){}, getCurrentTexture:() => ({createView:() => ({})}),
    }),
  };
  const prior = navigator.gpu;
  navigator.gpu = {
    requestAdapter: async () => ({info:{vendor:"nvidia"}, requestDevice:async () => device}),
    getPreferredCanvasFormat:() => "bgra8unorm",
  };
  try {
    const renderer = await createMediaRenderer(canvas,{kind:"video",onFailure:assert.fail});
    assert.equal(renderer?.backend,"webgpu");
    assert.ok(parallel, "compile the video and fallback shaders concurrently");
    assert.ok(renderer?.render(frame(1)));
    prepareMediaCapture(canvas);
    assert.ok(renderer?.render(frame(2)));
    assert.deepEqual(events,["import1","sample","sample","import2","close1","sample"]);
    events.length = 0;
    reject = true;
    assert.ok(renderer?.render(frame(3)));
    prepareMediaCapture(canvas);
    renderer?.destroy();
    assert.deepEqual(events,["import3","close3","close2","upload","blit","blit","free"]);
    events.length = 0;
    reject = false;
    const abort = new AbortController();
    const next = await createMediaRenderer(canvas,{kind:"video",signal:abort.signal,onFailure:assert.fail});
    assert.ok(next?.render({width:1920, height:1080}));
    assert.ok(next?.render(frame(4)));
    abort.abort();
    next?.destroy();
    prepareMediaCapture(canvas);
    assert.deepEqual(events,["upload","blit","import4","free","sample","close4"]);
    assert.deepEqual(layouts.sort(),[false,true], "one layout per pipeline across frames and canvases");
  } finally {
    lost.resolve({reason:"destroyed"});
    if (prior) navigator.gpu = prior;
    else delete navigator.gpu;
  }
});
