import test from "node:test";
import assert from "node:assert/strict";
import events from "../showcase/events.json" with {type:"json"};
import {moments,sampleTime} from "../showcase/guide.ts";

test("only registered, ordered landmarks with all five translations can be offered",()=>{
  for (const key of ["constructor","__proto__","https://example.org/",""]) assert.equal(moments(key,"en"),undefined);
  for (const [id,rows] of Object.entries(events)) {
    let prev=-1;
    for (const [time,labels] of rows) {
      assert.ok(time>prev && time<=30,id);
      const names=labels.split("|");
      assert.equal(names.length,5,id);
      assert.ok(names.every(name=>name.trim()),id);
      prev=time;
    }
    assert.ok(moments(id,"ja").length);
  }
});
test("time hints preserve zero, reject non-finite values and respect the source extent",()=>{
  for(const hint of [null,""," ","NaN","-1","30.1","Infinity"]) assert.equal(sampleTime(hint,30,8),8);
  assert.equal(sampleTime("0",30,8),0);
  assert.equal(sampleTime("9.1",30,8),9.1);
});
import {ownCandidate} from "../showcase/session.ts";
test("a paired sample releases exactly once on abort, manual unload or a superseded open",()=>{
  const ctl=new AbortController();
  let released=0,removed=0;
  const bind=()=>ownCandidate({dispose:()=>++released},ctl.signal,()=>++removed);
  bind().dispose();
  const current=bind();
  ctl.abort();
  current.dispose();
  assert.equal(bind(),undefined);
  assert.equal(released,3);
  assert.equal(removed,1);
});
