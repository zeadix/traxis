import { test } from "node:test";
import assert from "node:assert/strict";
import { offsetMs, spreadMs, frameTimeUs } from "./frameTiming.ts";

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
