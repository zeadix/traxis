import assert from "node:assert/strict";
import { test } from "node:test";
import { LifecycleLimit, TargetLifecycle, type LifecycleInput } from "./targetLifecycle.ts";

const base = 1_775_000_000_000_000_000n;
const ns = (offset:number) => (base + BigInt(offset)).toString();
const input: LifecycleInput = { mode:"scene", id:"vehicle-2", list:"targets", key:"track.id", gapNs:100n, trustHeaderClock:false };
const entity = (value={} as Record<string,unknown>) => ({ entities:[{ id:input.id, ...value }] });
const snapshot = (id?:string) => ({ targets:id ? [{ track:{ id } }] : [] });
const intervals = (track:TargetLifecycle) => track.spans.map(row=>[row.fromNs,row.lastSeenNs,row.untilNs,row.reason,row.observations]);

test("scene deltas preserve exact clock, same-nanosecond replacement and lifetime", ()=>{
  const track = new TargetLifecycle(input);
  track.append(ns(23),entity({ timestamp:{sec:"1775000000",nsec:23}, lifetime:{nsec:19} }));
  track.append(ns(40),{ entities:[{id:"other"}] });
  track.append(ns(70),entity());
  track.append(ns(71),{ deletions:[{type:0,id:input.id}], ...entity() });
  track.append(ns(88),{ deletions:[{type:"ALL"}] });
  track.finish(base+200n,"end");
  assert.deepEqual(intervals(track),[
    [ns(23),ns(23),ns(42),"expired",1],
    [ns(70),ns(70),ns(71),"deleted",1],
    [ns(71),ns(71),ns(88),"deleted",1],
  ]);
  assert.equal(track.spans[0].deadlineClock,"log");
  assert.equal(track.spans[0].headerNs,ns(23));
  assert.equal(track.observations,3);
});

test("a different header clock is retained without mixing it with log time", ()=>{
  const message = entity({ timestamp:{sec:40,nsec:37}, lifetime:{nsec:3} });
  const track = new TargetLifecycle(input);
  track.append(ns(3),message);
  track.append(ns(60),{entities:[]});
  track.finish(base+99n,"end");
  assert.equal(track.spans[0].headerNs,"40000000037");
  assert.equal(track.spans[0].deadlineNs,"40000000040");
  assert.equal(track.spans[0].deadlineClock,"header");
  assert.deepEqual(intervals(track),[[ns(3),ns(3),ns(3),"end",1]]);
  const expired = new TargetLifecycle({...input,trustHeaderClock:true});
  expired.append(ns(3),message);
  expired.finish(base+90n,"end");
  assert.deepEqual(intervals(expired),[[ns(3),ns(3),ns(3),"expired",1]]);
});

test("complete lists mark true absence, missing observations and uncertain IDs separately", ()=>{
  const track = new TargetLifecycle({...input,mode:"snapshot"});
  track.append(ns(0),snapshot(input.id));
  track.append(ns(1),snapshot(input.id));
  track.append(ns(2),snapshot("other"));
  track.append(ns(3),snapshot(input.id));
  track.append(ns(200),snapshot(input.id));
  track.append(ns(201),{ targets:[{ track:{ id:Number.MAX_SAFE_INTEGER+1 } }] });
  track.append(ns(203),snapshot(input.id));
  track.append(ns(204),{ targets:[{ track:{id:input.id} }, { track:{id:input.id} }] });
  track.append(ns(205),snapshot(input.id));
  track.skip();
  track.append(ns(206),snapshot(input.id));
  track.finish(base+300n,"limit");
  assert.deepEqual(intervals(track),[
    [ns(0),ns(1),ns(2),"absent",2],
    [ns(3),ns(3),ns(3),"gap",1],
    [ns(200),ns(200),ns(200),"invalid",1],
    [ns(203),ns(203),ns(203),"invalid",1],
    [ns(205),ns(205),ns(205),"gap",1],
    [ns(206),ns(206),ns(206),"limit",1],
  ]);
  assert.equal(track.gaps,2);
  assert.equal(track.invalid,2);
});

test("empty, unordered and oversized input have distinct outcomes", ()=>{
  const track = new TargetLifecycle({...input,mode:"snapshot"});
  track.append(ns(1),snapshot());
  assert.throws(()=>track.append(ns(0),snapshot()),/unordered/);
  assert.throws(()=>track.append(ns(2),{targets:Array(5001).fill({})}),LifecycleLimit);
  track.finish(base+43n,"limit");
  assert.deepEqual(track.spans,[]);
  assert.equal(track.invalid,0);
});

test("scene touches the same entity twice at an exactly equal recorded time", ()=>{
  const track = new TargetLifecycle(input);
  track.append(ns(17),entity());
  track.append(ns(17),entity({ frame_id:"base",lifetime:{nsec:13} }));
  track.finish(base+20n,"end");
  assert.deepEqual(intervals(track),[[ns(17),ns(17),ns(17),"end",2]]);
  assert.equal(track.spans[0].frameId,"base");
});
