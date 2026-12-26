import test from "node:test";
import assert from "node:assert/strict";
import { ImageSwap } from "../imageFetch.ts";
import { setPlayheadValue } from "../playheadStore.ts";
import { joinCameraBatch } from "./cameraBatch.ts";

test("a slow decode still publishes during playback, seeks and unmount suppress stale frames", async () => {
  const decodes: (()=>void)[] = [];
  const old = globalThis.Image;
  const source = {}, published:number[] = [];
  class MockImage {
    src = "";
    decode(){ return new Promise<void>(done=>decodes.push(done)); }
    removeAttribute(){ this.src=""; }
  }
  globalThis.Image = MockImage as unknown as typeof Image;
  const swap = new ImageSwap();
  function show(t:number) {
    const info = {channel:1,t,topic:"camera",frameId:"camera",format:"png",width:null,height:null,pixelEncoding:null,size:1};
    swap.show({info,bytes:Uint8Array.of(t)},(_,f)=>published.push(f.t),assert.fail,{source,tick:t});
  }
  try {
    for (let i=0;i<20;i++)show(i);
    assert.equal(decodes.length,1);
    decodes[0](); await Promise.resolve();
    assert.deepEqual(published,[0]);
    assert.equal(decodes.length,2);
    decodes[1](); await Promise.resolve();
    assert.deepEqual(published,[0,19]);
    show(20); show(21);
    setPlayheadValue(22,true);
    show(22);
    decodes[2](); decodes[3](); await Promise.resolve();
    assert.deepEqual(published,[0,19,22]);
    show(23);
    swap.clear();
    decodes[4](); await Promise.resolve();
    assert.deepEqual(published,[0,19,22]);
  } finally {
    swap.clear();
    globalThis.Image = old;
  }
});

test("camera batches wait only for simultaneous samples in one source and generation", async () => {
  const ds={}, out:number[]=[];
  const first=joinCameraBatch(ds,1,0,2), second=joinCameraBatch(ds,1,1_000_000,2);
  first.ready(()=>out.push(1));
  assert.deepEqual(out,[]);
  joinCameraBatch(ds,1,0,3).ready(()=>out.push(2));
  joinCameraBatch(ds,1,3_000_000,2).ready(()=>out.push(3));
  joinCameraBatch({},1,0,2).ready(()=>out.push(4));
  assert.deepEqual(out,[2,3,4]);
  second.ready(()=>out.push(5));
  assert.deepEqual(out,[2,3,4,1,5]);
  const a=joinCameraBatch(ds,2,0,2), b=joinCameraBatch(ds,2,0,2);
  a.ready(()=>out.push(6));
  await new Promise(r=>setTimeout(r,18));
  assert.deepEqual(out,[2,3,4,1,5,6]);
  b.ready(()=>out.push(7));
  assert.deepEqual(out,[2,3,4,1,5,6,7]);
  const c=joinCameraBatch(ds,3,0,2), d=joinCameraBatch(ds,3,0,2);
  c.ready(()=>out.push(8)); d.cancel();
  assert.equal(out.at(-1),8);
});
