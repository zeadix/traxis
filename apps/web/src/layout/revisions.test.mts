import assert from "node:assert/strict";
import test from "node:test";
import type {WorkspaceLayoutV2} from "../panels/registry.ts";
import {nextNamedLayout,type NamedLayoutState} from "./revisions.ts";

function layout(title:string):WorkspaceLayoutV2 {
  return {version:2,outerTree:"workspace",outerWindows:{},inner:{version:1,tree:"notes",
    windows:{notes:{type:"markdown",id:"notes",bindId:null,title}}}};
}

test("the first save accepts an existing layout record and identical saves do not add history",()=>{
  const baseline={updatedAt:2,layout:layout("before")};
  const modified=layout("after");
  const saved=nextNamedLayout(JSON.parse(JSON.stringify(baseline)),modified,3);
  assert.deepEqual(saved,{updatedAt:3,layout:modified,revisions:[baseline]});
  assert.equal(nextNamedLayout(saved,structuredClone(modified),4),saved);
  assert.deepEqual(nextNamedLayout(undefined,saved.revisions![0].layout,8),{updatedAt:8,layout:baseline.layout});
});

test("layout history retains the eight newest revisions and stays bounded for large layouts",()=>{
  let saved:NamedLayoutState|undefined;
  for(let i=0;i<13;i++) saved=nextNamedLayout(saved,layout(String(i)),i);
  assert.deepEqual(saved?.revisions?.map(row=>row.updatedAt),[11,10,9,8,7,6,5,4]);
  const large=nextNamedLayout(saved,layout("a".repeat(512*1024)),13);
  assert.equal(nextNamedLayout(large,layout("after"),14).revisions,undefined);
});
