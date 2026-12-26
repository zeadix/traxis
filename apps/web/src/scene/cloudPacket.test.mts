import assert from "node:assert/strict";
import test from "node:test";
import {unpackCloud,needsCloudTransform} from "./pointcloud.ts";
import {pickPoint} from "./cloudTools.ts";

test("framed clouds share their packed payload and reject truncated samples",()=>{
  const header=new TextEncoder().encode(JSON.stringify({fields:[],pointStride:12,count:2}));
  const packet=new Uint8Array(4+header.length+24);
  new DataView(packet.buffer).setUint32(0,header.length,true);
  packet.set(header,4);
  assert.equal(unpackCloud(packet).data.buffer,packet.buffer);
  assert.throws(()=>unpackCloud(packet.subarray(0,packet.length-1)));
  assert.throws(()=>unpackCloud(new Uint8Array(2)));
  assert.equal(needsCloudTransform("lidar","map",false),true);
  assert.equal(needsCloudTransform("lidar","",false),false);
  assert.equal(needsCloudTransform("lidar","",true),true);
  assert.equal(needsCloudTransform("map","map",true),false);
});
test("point measurement only sees retained, opaque, on-screen points and keeps original IDs",()=>{
  const points=new Float32Array([0,0,0,1,0,0,1, .03,0,.5,1,1,1,1, 0,0,0,0,0,0,0]);
  const m=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const pick=(ids:number[])=>pickPoint(points,m,100,100,50,50,10,Uint32Array.from(ids));
  assert.equal(pick([1,2])?.index,1);
  assert.equal(pick([2]),undefined);
  assert.equal(pick([]),undefined);
  assert.equal(pick([1,0])?.index,0);
});
import {CloudQueue} from "./cloudQueue.ts";

test("one in-flight scan, one pending target, no late callbacks after dispose",()=>{
  const calls:string[]=[],seen:number[]=[];
  const worker={postMessage:({budget})=>seen.push(budget), terminate:()=>calls.push("disposed"),onmessage:null,onerror:null};
  const queue=new CloudQueue(()=>worker as unknown as Worker);
  function enqueue(budget:number){
    queue.offer({key:String(budget),job:{message:{data:new Uint8Array(0)},budget},finish:()=>calls.push(String(budget))});
  }
  enqueue(1);enqueue(2);enqueue(3);
  assert.deepEqual(seen,[1]);
  worker.onmessage({data:{points:{},style:{}}});
  assert.deepEqual(seen,[1,3]);assert.deepEqual(calls,["1"]);
  queue.dispose();worker.onmessage({data:{points:{},style:{}}});
  assert.deepEqual(calls,["1","disposed"]);
});
