import assert from "node:assert/strict";
import { test } from "node:test";
import { findTarget, sameTarget, targetCurve, targetNumber } from "./trackLinks.ts";

test("object links use explicit business IDs through array reorder",()=>{
  const binding={topic:"/objects",array:"nested.objects",id:"track.key",matchId:""};
  const rows=[{track:{key:"other"}, speed:99},{track:{key:"target"},speed:12}];
  for(const objects of [rows,rows.slice().reverse()]){
    const match=findTarget({nested:{objects}},binding,"target");
    assert.equal(targetNumber(match.value,"speed"),12);
  }
  assert.equal(findTarget({nested:{objects:[rows[1],rows[1]]}},binding,"target").ambiguous,true);
  assert.equal(findTarget({nested:{objects:[rows[0]]}},binding,"target").value,undefined);
  assert.equal(findTarget({nested:{objects:{}}},binding,"target").invalid,true);
  assert.equal(targetNumber(Object.create({speed:12}),"speed"),null);
  assert.equal(sameTarget({channel:1,id:"x"},{channel:2,id:"x"}),false);
});

test("scalar review retains holes and finite-only statistics",()=>{
  const result=targetCurve("/objects","speed",[1,2,3],[5,null,9]);
  assert.deepEqual(result?.data,{times:[1,2,3],values:[5,null,9],min:5,max:9,mean:7,count:2});
  assert.equal(targetCurve("/objects","speed",[1],[null]),undefined);
});
