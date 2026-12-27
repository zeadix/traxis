import { test } from "node:test";
import assert from "node:assert/strict";
import { expandBatch } from "./historyBatch.ts";
import { HistoryQueue } from "./historyQueue.ts";
import { createHistoryReader } from "./historyReader.ts";
import { memberChoices, memberGroup, memberRows } from "./signals.ts";

const channel = { id: 0, topic: "/fleet/state", schemaName: "Fleet", encoding: "json" };
const peer = { ...channel, id: 2, topic: "/fleet/feedback" };
const packet = (ns, value) => ({ channel, ns, type: "json", bytes: new TextEncoder().encode(JSON.stringify(value)) });
const batch = (frames, settings = {}) => ({ frames, primary: 0, t0: 0, maxAge: 3, settings });
const one = ns => batch([{ ns, packets: [packet(ns, { torque: ns })] }]);

test("device discovery rejects collisions and round trips nested IDs including zero", () => {
  const row = { channel, ns: 1, value: { fleet: { members: [
    { device:{id:0}, rpm:120 }, {device:{id:1}}, {device:{id:"1"}},
  ] } } };
  const found = memberChoices(row);
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "0");
  assert.notEqual(memberGroup("/fleet",found[0]),memberGroup("/fleet",{...found[0],id:"1"}));
  assert.equal(found[0].arrayPath, "fleet.members");
  assert.equal(memberRows([row], found[0], 0)[0].value.rpm, 120);
  assert.deepEqual(memberChoices(), []);
  assert.deepEqual(memberChoices({...row, value: { rows: [{id:0,name:"a"},{id:"0",name:"b"}] }}), []);
  assert.deepEqual(memberChoices({...row, value: { rows: Array(4097).fill({id:2}) }}), []);
  const raw = { ...row, value: { devices:[{ meta: { vin:"test" } }] } };
  assert.equal(memberChoices(raw, "devices", "meta.vin")[0].id, "test");
  assert.deepEqual(memberChoices(raw, "devices", "constructor.name"), []);
});

test("history batches carry only past unexpired readings and keep malformed packets as gaps", () => {
  const feedback = { channel: peer, ns: 5, type:"ros", text:JSON.stringify({value:{rpm:99}}) };
  const sent = { channel, ns: 6, type:"base64", text:JSON.stringify({base64:btoa('{"target":3}')}) };
  const bad = { ...sent, ns: 7, text: "invalid" };
  const frames = [4,5,6,7,9].map(ns => ({ns, packets:[feedback, ns===7 ? bad : sent]}));
  const results = expandBatch(batch(frames));
  assert.deepEqual(results.map(p=>p.data.rpm), [undefined,99,99,99,undefined]);
  assert.deepEqual(results.map(p=>p.data.target), [undefined,undefined,3,undefined,3]);
  assert.equal(results[1].data.$topics[peer.topic], results[2].data.$topics[peer.topic]);
  assert.deepEqual(expandBatch(batch([])), []);
});

test("history packets preserve channel identity, member binding, scale and missing IDs", () => {
  const source = { topic:channel.topic, schema:channel.schemaName, encoding:channel.encoding };
  const settings = { deviceMember:{...source,arrayPath:"list",idPath:"id",id:"a"},
    mapping:{ speed:{...source,path:"v",scale:3.6} } };
  const a={id:"a",v:2}, b={id:"b",v:5};
  const frames = [[a,b],[b,a],[a,a],[b]].map((list,ns)=>({ns,packets:[packet(ns,{list})]}));
  assert.deepEqual(expandBatch(batch(frames,settings)).map(p=>p.data.speed), [7.2,7.2,undefined,undefined]);
});

function mock() {
  const pending = [];
  const worker = {
    ended:0,
    postMessage({id,batch}) { const handle=worker.onmessage;pending.push(()=>handle({data:{id,points:expandBatch(structuredClone(batch))}})); },
    terminate() { worker.ended++; },
  };
  return { pending, worker, queue:new HistoryQueue(()=>worker) };
}

test("one worker shared between panels drops cancelled, stale and malformed replies", () => {
  const {queue,worker,pending} = mock();
  const release = queue.retain(), second = queue.retain();
  const got = [];
  const add = ns => queue.run(one(ns), points => got.push(points[0].data.torque));
  const drop = add(1);
  const remove = add(2);
  add(3);
  assert.equal(pending.length, 1);
  drop();
  remove();
  pending.shift()();
  worker.onmessage({data:{id:1,points:[]}});
  assert.deepEqual(got, []);
  pending.shift()();
  assert.deepEqual(got,[3]);
  release();
  assert.equal(worker.ended,0);
  add(4);
  worker.onmessageerror();
  assert.deepEqual(got,[3,4]);
  assert.equal(worker.ended,1);
  second();
  second();
  pending.shift()();
  assert.deepEqual(got,[3,4]);
});

test("worker creation failure uses the same non-detaching processing path", async()=>{
  const queue=new HistoryQueue(()=>{throw new Error("unavailable");});
  const release=queue.retain();
  const source=one(2), bytes=source.frames[0].packets[0].bytes;
  const result=await new Promise(done=>queue.run(source,done));
  assert.equal(result[0].data.torque, 2);
  assert.ok(bytes.byteLength>0);
  release();
});

test("history reader coalesces forward ticks, reverses, reuses samples and closes in flight", ()=>{
  const {queue,worker,pending}=mock();
  const seen=[];
  const reader=createHistoryReader({
    channels:[channel], t0:0, maxAge:3, primary:0, settings:{},
    read:(_,ns)=>ns<0?undefined:packet(ns,{speed:ns}),
    publish:(points,full)=>seen.push([points.map(p=>p.ns),full])
  },queue);
  reader.seek(3); reader.seek(5); reader.seek(2);
  pending.shift()();
  assert.equal(seen.length,0);
  pending.shift()();
  assert.deepEqual(seen[0],[[0,1,2],true]);
  reader.seek(3); reader.seek(5);
  pending.shift()(); pending.shift()();
  assert.deepEqual(seen.at(-1),[[0,1,2,3,4,5],true]);
  reader.seek(6);
  reader.dispose(); reader.dispose();
  pending.shift()();
  assert.equal(seen.length,3);
  assert.equal(worker.ended,1);
});
