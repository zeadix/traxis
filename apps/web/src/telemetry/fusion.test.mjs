import assert from "node:assert/strict";
import test from "node:test";
import {createTelemetrySource} from "./source.ts";
import {demoInner, demoId, supportsInstrument} from "./projects.ts";
import {channelsFor} from "../pro/signals.ts";
import {readImage} from "../imageFetch.ts";
import {cameras} from "./cityRig.ts";

const url="/samples/fusion";
const tick=1e8;
test("fusion exposes four indexed cameras, calibrated scene, cloud and speed in both layouts",async()=>{
  const ctl=new AbortController();
  assert.equal(demoId(url),"fusion");
  assert.equal(demoId("https://example.invalid"+url),undefined);
  const ds=await createTelemetrySource(url,ctl.signal);
  const channels=JSON.parse(ds.channels_json());
  const image=channels.filter(c=>c.kind==="image");
  assert.deepEqual(image.map(c=>c.topic),cameras.map(c=>"/cameras/"+c.name+"/image"));
  assert.equal(ds.info.endNs,30e9);
  assert.equal(ds.samplePeriodNs,tick);
  const cloud=ds.channelIdOf("/lidar/points"), state=ds.channelIdOf("/fusion/state");
  const scene=ds.channelIdOf("/perception/objects");
  for (const [i,c] of image.entries()) {
    assert.equal(c.recommendedPanel,"image");
    assert.equal(c.count,301);
    const meta=ds.decodedAt(c.id,14e9+tick-1);
    assert.equal(meta.scan,ds.decodedAt(cloud,14e9).scan);
    assert.equal(meta.frame_id,cameras[i].name+"_optical");
    assert.equal(meta.stamp_ns,14e9);
    assert.equal(ds.image_message(c.id,-1),"");
    assert.equal(ds.image_message_bytes(c.id,NaN).length,0);
  }
  assert.equal(ds.image_message(cloud,0),"");
  assert.equal(ds.decodedAt(state,14e9).speed_mps,0);
  assert.equal(ds.decodedAt(state,14e9).steering_deg,32);
  assert.equal(supportsInstrument("fusion","demoCockpit"),false);
  const unrelated=[{id:77,topic:"/vehicle/state",paths:["speed_kph","steering_deg"]}];
  for (const id of ["fusion","lidar"]) {
    const {demoCockpit}=demoInner(id,0,unrelated).windows;
    assert.equal(demoCockpit.bindId,null);
    assert.deepEqual(channelsFor(demoCockpit,unrelated),[]);
  }
  for (const mode of [false,true,"side"]) {
    const a=demoInner("fusion",0,channels,mode);
    const b=demoInner("fusion",1,channels,mode);
    for (const {windows:w,tree} of [a,b]) {
      assert.deepEqual(w.scene3d.settings.sceneChannels,[scene,cloud]);
      assert.equal(w.scene3d.settings.robotFixedFrame,"base_link");
      assert.equal(w.plot.bindId,state);
      assert.equal(w.plot.settings.series[0].path,"speed_mps");
      assert.equal(w.demoCockpit.settings.steeringFocus,true);
      assert.deepEqual(channelsFor(w.demoCockpit,channels).map(c=>c.id),[state]);
      if(mode)assert.equal(tree.children[1].tabs[0],"demoCockpit");
    }
    assert.equal(a.windows.wall.settings.wallPlan.projection.scene,"/perception/objects");
    assert.equal(b.windows.image.bindId,image[0].id);
    assert.equal(b.windows.image.settings.overlayScene,scene);
  }
  ctl.abort();
  await assert.rejects(createTelemetrySource(url,ctl.signal),{name:"AbortError"});
});

test("a partial or stale exposure is never published, packed reads work and all URLs are released", async t=>{
  const workers=[],decodes=[],urls=new Set();
  const original=globalThis.Worker, originalImage=globalThis.Image;
  t.after(()=>{
    if (original) globalThis.Worker=original; else delete globalThis.Worker;
    if (originalImage) globalThis.Image=originalImage; else delete globalThis.Image;
  });
  t.mock.method(URL,"createObjectURL",()=>{const url="blob:"+decodes.length+"-"+urls.size;urls.add(url);return url;});
  t.mock.method(URL,"revokeObjectURL",url=>assert.ok(urls.delete(url)));
  globalThis.Image=class {
    decode(){return new Promise((resolve,reject)=>decodes.push({resolve,reject}));}
    removeAttribute(){}
  };
  globalThis.Worker=class {
    constructor(url){this.camera=url.pathname.includes("cityCamera");workers.push(this);}
    terminate(){this.closed=true;}
    postMessage(index) {
      const images=this.camera ? cameras.map((_,i)=>Uint8Array.of(i,index%256)) : undefined;
      queueMicrotask(()=>this.onmessage({data:{index,images}}));
    }
  };
  const ctl=new AbortController();
  const ds=await createTelemetrySource(url,ctl.signal);
  const id=ds.channelIdOf("/cameras/front/image");
  const first=ds.prewarm(3e9);
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  await flush();
  assert.equal(workers.length,2);
  assert.equal(urls.size,12);
  for (const d of decodes.slice(0,3)) d.resolve();
  await flush();
  assert.equal(ds.preparedImage(id,3e9),undefined);
  const later=ds.prewarm(14e9);
  await flush();
  for (const d of decodes) d.resolve();
  await Promise.all([first,later]);
  assert.equal(ds.preparedImage(id,3e9),undefined);
  assert.equal(ds.preparedImage(id,14e9+999).info.t,14e9);
  assert.equal(ds.preparedImage(id,14e9+tick).info.t,14e9+tick);
  const {info,bytes}=readImage(ds,id,14e9);
  assert.equal(info.frameId,"front_optical");
  assert.deepEqual(Array.from(bytes),[0,140]);
  assert.equal(JSON.parse(ds.image_message(id,14e9)).base64,btoa(String.fromCharCode(...bytes)));
  const fail=ds.prewarm(30e9);
  await flush();
  decodes.at(-1).reject(Error("decode failure"));
  await fail;
  assert.equal(ds.preparedImage(id,30e9),undefined);
  assert.equal(readImage(ds,id,30e9).info.t,30e9);
  const abandoned=ds.prewarm(24e9);
  await flush();
  ctl.abort();
  await abandoned;
  assert.equal(urls.size,0);
  assert.ok(workers.every(w=>w.closed));
  assert.equal(ds.image_message_bytes(id,14e9).length,0);
  assert.equal(ds.preparedImage(id,14e9),undefined);
});
