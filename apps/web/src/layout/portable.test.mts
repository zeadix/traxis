import assert from "node:assert/strict";
import test from "node:test";
import {portableLayout,resolveLayout} from "./portable.ts";

const channels=[
  {id:0,topic:"/ego",schemaName:"State",encoding:"json",count:2},
  {id:1,topic:"/camera",trackId:9,encoding:"h264"},
  {id:2,topic:"/objects",encoding:"json"},
  {id:3,topic:"/calibration",encoding:"json"},
  {id:4,topic:"/unused",encoding:"cdr"},
];
const layout={version:2,layoutEntry:"local:name",timeline:{t:2},inner:{version:1,tree:"plot",windows:{
  plot:{type:"plot",bindId:0,settings:{series:[{channelId:0,path:"value"}]}},
  video:{type:"video",bindId:9,settings:{overlayScene:2,calibChannel:3}},
  scene:{type:"scene3d",bindId:2,settings:{sceneChannels:[2,0]}},
  map:{type:"map",bindId:0,settings:{mapExtra:[{channel:2,topic:"/objects"}]}},
}}};
const saved=portableLayout(layout,channels);
test("portable layouts retain only referenced descriptors and never mutate the source",()=>{
  assert.deepEqual(saved.bindingSources.map(s=>s.id),[0,1,2,3]);
  assert.ok(!JSON.stringify(saved).includes("count"));
  assert.equal(saved.timeline,undefined);
  assert.equal(saved.layoutEntry,undefined);
  const next=channels.map(c=>({...c,id:c.id+5,trackId:c.trackId===9?0:undefined}));
  const {inner:{windows:w},missing}=resolveLayout(saved,next,[0]);
  assert.deepEqual(missing,[]);
  assert.equal(w.video.bindId,0);
  assert.deepEqual(w.video.settings,{overlayScene:7,calibChannel:8});
  assert.equal(w.plot.settings.series[0].channelId,5);
  assert.deepEqual(w.scene.settings.sceneChannels,[7,5]);
  assert.equal(w.map.settings.mapExtra[0].channel,7);
  assert.equal(layout.inner.windows.plot.settings.series[0].channelId,0);
  assert.equal(layout.inner.windows.video.bindId,9);
});
test("reject mismatched schemas, reused IDs, duplicate topics and unavailable tracks",()=>{
  const {inner:{windows:w},missing}=resolveLayout(saved,[
    {...channels[0],schemaName:"Other"},channels[1],channels[2],{...channels[2],id:10},
    {...channels[3],topic:"/unrelated"},
  ],[]);
  assert.deepEqual(missing.sort(),["/calibration","/camera","/ego","/objects"]);
  assert.equal(w.video.bindId,null);
  assert.equal(w.video.settings.unbound,true);
  assert.equal(w.video.settings.overlayScene,null);
  assert.equal(w.video.settings.calibChannel,null);
  assert.deepEqual(w.plot.settings.series,[]);
  assert.deepEqual(w.scene.settings.sceneChannels,[]);
  assert.deepEqual(w.map.settings.mapExtra,[]);
});
test("legacy recording-specific layouts still load unchanged, empty datasets remain unbound",()=>{
  assert.equal(resolveLayout(layout,[],[]).inner,layout.inner);
  assert.equal(resolveLayout(saved,[],[]).missing.length,4);
});
test("signal A/B use their own topic identities, including when one side disappears",()=>{
  const src={...layout,inner:{...layout.inner,windows:{plot:{type:"signals",bindId:null,settings:{a:0,b:2,pa:"v",pb:"a"}}}}};
  const dual=portableLayout(src,channels);
  const swapped=[{...channels[0],id:2},{...channels[2],id:0}];
  const resolved=resolveLayout(dual,swapped,[]);
  assert.deepEqual(resolved.inner.windows.plot.settings,{a:2,b:0,pa:"v",pb:"a"});
  const missing=resolveLayout(dual,swapped.slice(1),[]);
  assert.deepEqual(missing.missing,["/ego"]);
  assert.equal(missing.inner.windows.plot.settings.a,null);
  assert.equal(src.inner.windows.plot.settings.a,0);
});
