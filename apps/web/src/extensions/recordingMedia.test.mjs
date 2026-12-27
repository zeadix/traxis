import {test} from "node:test";
import assert from "node:assert/strict";
import {ExtDataSource} from "./extDataSource.ts";
import {materialize} from "./derivedSource.ts";

// Fabricated parameter headers exercise packet indexing only. No recorded frames.
const nals=(...parts)=>btoa(String.fromCharCode(...parts.flatMap(p=>[p.length,0,0,0,...p])));
const configBase64=nals([0x67,66,0,30],[0x68,0]);
const packet=(topic,time,key)=>({topic,encoding:"xvp-avc",logTimeNs:time,
  base64:nals([key?0x65:0x41,1]),video:{key,ptsNs:time+1,...key&&time<=1?{configBase64}:{}}});

test("two interleaved plugin tracks retain global GOP indices, PTS and immutable samples",()=>{
  const ds=new ExtDataSource("demo");
  assert.equal(ds.ingest(packet("/a",0,false)),false);
  assert.equal(ds.ingest({...packet("/a",0,true),base64:"AA=="}),false);
  for(const i of [1,2,3])for(const name of ["/a","/b"])assert.ok(ds.ingest(packet(name,i,i!==2)));
  assert.equal(ds.ingest(packet("/b",3,false)),false);
  ds.finish();
  assert.equal(ds.track_count(),2);
  assert.deepEqual(ds.videoTracks().map(t=>[t.id,t.frames]),[[1,3],[2,3]]);
  assert.equal(ds.frame_first(2),3);
  assert.equal(ds.gop_first_frame(4),3);
  assert.equal(ds.gop_first_frame(5),5);
  assert.equal(ds.frame_pts(1),3);
  assert.deepEqual(JSON.parse(ds.seek_video(1)),{});
  assert.deepEqual(JSON.parse(ds.seek_video(3)),{1:1,2:4});
  assert.equal(ds.video_frame(1,3).length,0);
  ds.video_frame(2,3).fill(0);
  assert.equal(ds.video_frame(2,3)[4],0x65);
  assert.equal(ds.video_extradata(2)[4],0x67);
  assert.equal(ds.end_time_ns(),4);
});

test("TF snapshots require complete transforms and do not leak future data across seeks",()=>{
  const ds=new ExtDataSource("demo");
  const edge=(parent,child,x)=>({parent_frame_id:parent,child_frame_id:child,
    translation:{x,y:0,z:0},rotation:{x:0,y:0,z:0,w:1}});
  ds.ingestJson("/tf_static","foxglove.FrameTransform",2,edge("map","base",2));
  ds.ingestJson("/tf","tf2_msgs/TFMessage",3,{transforms:[edge("base","camera",1)]});
  ds.ingestJson("/tf","tf2_msgs/TFMessage",8,{transforms:[edge("base","camera",4),{parent_frame_id:"map",child_frame_id:"missing"}]});
  const read=time=>JSON.parse(ds.tf_snapshot_multi(Uint16Array.of(1,2),time,"map",4)).frames;
  assert.equal(read(8).camera.mat4[12],6);
  assert.equal(read(8).missing,undefined);
  assert.equal(read(5).camera.mat4[12],3);
  assert.equal(read(2).camera,undefined);
  assert.deepEqual(read(0),{});
});

test("workspace snapshots supply complete numeric series and cancel atomically",async()=>{
  const ds=new ExtDataSource("demo");
  ds.info={startNs:0,endNs:1};
  ds.ingestJson("/m","json",0,{x:2});
  ds.ingestJson("/m","json",1,{x:3});
  const controller=new AbortController();
  const build=()=>materialize(ds,JSON.parse(ds.channels_json()),1,"/twice",async m=>({x:JSON.parse(atob(m.base64)).x*2}),controller.signal);
  const view=await build();
  const next=view.attach(ds);
  assert.deepEqual(JSON.parse(next.numeric_series(view.channel.id,0,1,"x")).values,[4,6]);
  assert.deepEqual(JSON.parse(next.numeric_series(1,0,1,"x")).values,[2,3]);
  assert.equal(JSON.parse(next.raw_message(view.channel.id,1)).channel,view.channel.id);
  ds.ingestJson("/m","json",1,{x:4});
  await assert.rejects(build(),/incomplete/);
  controller.abort();
  await assert.rejects(build(),{name:"AbortError"});
});

import {LiveDataSource} from "../liveDataSource.ts";
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
function liveFixture() {
  const ds=new LiveDataSource("synthetic");
  const push=(x,t)=>ds.ingest("/m","json","json","json",undefined,{x},t);
  push(1,100);
  const make=invoke=>materialize(ds,JSON.parse(ds.channels_json()),1,"/twice",invoke,new AbortController().signal);
  return {ds,push,make};
}
test("live derivation uses source timestamps, including paused, late and duplicate arrivals",async()=>{
  const {ds,push,make}=liveFixture();
  const calls=[];
  const view=await make(async args=>{
    calls.push([args.sequence,args.timeNs,args.mode]);
    const x=JSON.parse(atob(args.base64)).x;
    if(x===3)throw Error("bad sample");
    return {x:x*2};
  });
  const next=view.attach(ds);
  const stop=view.live.start(ds,()=>{});
  ds.freeze(100);
  push(2,110);push(3,111);push(4,105);push(5,110);
  await tick();
  assert.deepEqual(calls,[[1,100,"live"],[2,110,"live"],[3,111,"live"],[4,105,"live"],[5,110,"live"]]);
  assert.deepEqual(view.live.stats,{published:4,dropped:0,errors:1});
  assert.deepEqual(JSON.parse(next.numeric_series(view.channel.id,0,120,"x")).values,[2,8,4,10]);
  assert.deepEqual(JSON.parse(next.numeric_series(1,0,120,"x")).values,[1,4,2,5,3]);
  assert.equal(JSON.parse(next.ros_decode_message(view.channel.id,100)).value.x,2);
  assert.equal(JSON.parse(next.raw_message(view.channel.id,110)).channel,view.channel.id);
  assert.equal(next.isDerivedChannel(view.channel.id),true);
  assert.equal(ds.channel_count(),1);
  await assert.rejects(materialize(next,[view.channel],view.channel.id,"/chain",()=>{},new AbortController().signal),/live input/);
  stop();
  ds.unfreeze();
  push(6,120);
  await tick();
  assert.equal(calls.length,5);
  assert.equal(next.latest_log_time(view.channel.id,150),-1);
});

test("slow live output is bounded and stop discards queued and in-flight jobs",async()=>{
  const {ds,push,make}=liveFixture();
  const calls=[];
  let resolve;
  const view=await make(args=>{calls.push(args);return new Promise(done=>{resolve=done;});});
  const stop=view.live.start(ds,()=>{});
  await tick();
  for(let i=0;i<80;i++)push(i,200+i);
  assert.equal(view.live.stats.dropped,16);
  resolve({x:1});
  await tick();
  assert.equal(calls.length,2);
  assert.equal(calls[1].sequence,18);
  assert.equal(calls[1].dropped,16);
  stop();
  resolve({x:2});
  await tick();
  assert.equal(calls.length,2);
  assert.equal(view.live.stats.published,1);
});
