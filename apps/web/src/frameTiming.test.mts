import { test } from "node:test";
import assert from "node:assert/strict";
import { highRateTrack, panelSample, offsetMs, spreadMs, frameTimeUs, WallRecovery } from "./frameTiming.ts";

test("restore sensor cadence only after a continuous run of healthy wall ticks", () => {
  const recovery=new WallRecovery();
  for (const [elapsed,advancing] of [[0,true],[35,true],[16,false]] as const) {
    for(let i=0;i<11;i++) assert.equal(recovery.ready(16,true),false);
    assert.equal(recovery.ready(elapsed,advancing),false);
  }
  for(let i=0;i<11;i++) assert.equal(recovery.ready(33.4,true),false);
  assert.ok(recovery.ready(17,true));
  assert.equal(recovery.ready(16,false),false);
  assert.equal(recovery.ready(16,true),false);
});

test("a synchronized wall can lag the playhead by 200 ms",()=>{
  const pts=800000;
  assert.equal(offsetMs(pts,1e9),-200);
  assert.equal(spreadMs(pts,pts,6),0);
  assert.equal(spreadMs(pts,pts+15500,2),15.5);
});
test("zero timestamp is valid and missing frames are unknown",()=>{
  assert.equal(frameTimeUs({dataset:{ptsUs:"0"}} as HTMLElement),0);
  assert.ok(Number.isNaN(frameTimeUs(null)));
  assert.ok(Number.isNaN(frameTimeUs({dataset:{ptsUs:""}} as HTMLElement)));
  assert.equal(spreadMs(0,0,1),null);
});

test("dense video uses measured track PTS with nonzero frame offsets",()=>{
  const track=(fps:number,count=360)=>({
    frame_count:()=>count, frame_first:()=>401,
    frame_pts:(index:number)=>index<401 ? NaN : Math.round((index-401)*1e9/fps),
  });
  assert.ok(highRateTrack(track(30),1));
  assert.ok(highRateTrack(track(29.97),1));
  assert.equal(highRateTrack(track(15),1),false);
  assert.equal(highRateTrack(track(30,3),1),false);
  assert.equal(highRateTrack(track(Infinity),1),false);
});

test("mixed multi-camera panel updates do not drift with display ticks",()=>{
  const sample=(ms:number)=>panelSample(ms*1e6,undefined,1,9,false);
  const seen=new Set(Array.from({length:59},(_,i)=>sample(i*17)));
  assert.deepEqual([...seen],Array.from({length:10},(_,i)=>i));
  assert.equal(sample(0),0);
  assert.equal(panelSample(200e6,undefined,1,9,true),undefined);
  assert.equal(panelSample(200e6,undefined,2,9,false),undefined);
  assert.equal(panelSample(200e6,undefined,1,1,false),undefined);
  assert.equal(panelSample(200e6,50e6,.5,9,true),4);
});
