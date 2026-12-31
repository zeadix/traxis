import test from "node:test";
import assert from "node:assert/strict";
import { jointDiagram } from "./jointDiagram.ts";

const origin=(x=0,y=0,z=0)=>({xyz:[x,y,z],rpy:[0,0,0]});
const link=(name,type)=>({name,visuals:[{type,size:[.16,.16,.4],origin:origin(0,0,.2)}]});
const joint=(name,parent,child,x,y)=>({name,parent,child,origin:origin(x,y),axis:[0,0,1],type:"revolute"});
const model={
  root:"base",
  links:[link("base","box"),link("front","cylinder"),link("tip","sphere"),link("back","box")],
  joints:[joint("pivot","base","front",0,-.8),joint("grip","front","tip",.5,0),joint("elbow","base","back",0,.8)],
};
const state=(angle=0)=>new Map([["pivot",{position:angle}],["grip",{position:.1}],["elbow",{position:-.1}]]);

test("joint diagrams project measured FK, preserve depth order and return exactly on reverse seeks",()=>{
  const a=jointDiagram(model,state(),false), b=jointDiagram(model,state(Math.PI/2),false);
  assert.equal(a.missing,false);
  assert.deepEqual([...new Set(a.pieces.map(p=>p.link))],["back","base","front","tip"]);
  const tip=diagram=>diagram.pivots.find(p=>p.joint==="grip");
  assert.notEqual(tip(a).x,tip(b).x);
  assert.deepEqual(jointDiagram(model,state(),false),a);
  assert.notEqual(tip(jointDiagram(model,state(),true)).x,tip(a).x);
  assert.doesNotMatch(JSON.stringify(a),/NaN|Infinity/);
});

test("missing or nonfinite feedback hides dependent segments without resetting them to zero",()=>{
  assert.equal(jointDiagram(model,new Map(),true),undefined);
  const rows=state();
  rows.get("pivot").position=NaN;
  const partial=jointDiagram(model,rows,true);
  assert.equal(partial.missing,true);
  assert.deepEqual(partial.pivots.map(p=>p.joint),["elbow"]);
  assert.ok(partial.pieces.every(p=>["base","back"].includes(p.link)));
  const mesh={...model,links:model.links.map(l=>link(l.name,"mesh"))};
  assert.equal(jointDiagram(mesh,state(),true),undefined);
});
