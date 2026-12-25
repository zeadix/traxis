import { test } from "node:test";
import assert from "node:assert/strict";
import { denseMarks, emitStrokes, hitTarget, isLinked, normalizeMarks, type OverlayBatch, type Stroke } from "./overlayBatch.ts";

const screen={left:30,top:10,width:600,height:200};
const ink={color:"#ee7700",selected:"#ee0099"};

test("overlay batching is adaptive, validates marks and preserves prior source limits",()=>{
  assert.equal(denseMarks([]),false);
  assert.equal(denseMarks(Array(42).fill({})),false);
  assert.equal(denseMarks(Array(43).fill({})),true);
  const source=Object.freeze({id:"p",points:Array(2080).fill({x:1,y:2})});
  assert.equal(denseMarks([source]),true);
  const data=normalizeMarks([source,{x:NaN},{type:"flow",dy:Infinity},{id:"0",x:8,w:-20}],13);
  assert.equal(data.length,2);
  assert.equal(data[0].points.length,2048);
  assert.equal(source.points.length,2080);
  assert.equal(data[1].w,0);
  assert.equal(normalizeMarks(Array(2010).fill({x:1,y:1}),14).length,2000);
  assert.deepEqual(normalizeMarks([],14),[]);
});

test("hit testing reverses display translation and nonuniform scale, respects frontmost IDs",()=>{
  const batch:OverlayBatch={width:300,height:50,targets:normalizeMarks([
    {id:"back",x:10,y:2,w:100,h:30},
    {id:"front",x:60,y:10,w:20,h:10},
    {x:60,y:10,w:20,h:10},
    {id:"mask",type:"mask",points:[{x:120,y:0},{x:200,y:0},{x:180,y:40}]},
    {id:"flow",type:"flow",x:220,y:10,dx:-20,dy:20},
    {id:"path",points:[{x:230,y:10},{x:260,y:20},{x:270,y:40}]},
  ],42)};
  const pick=(x:number,y:number)=>hitTarget(batch,screen,30+x*2,10+y*4)?.id;
  assert.equal(pick(70,12),"front");
  assert.equal(pick(30,16),"back");
  assert.equal(pick(169,14),"mask");
  assert.equal(pick(125,42),undefined);
  assert.equal(pick(212,20),"flow");
  assert.equal(pick(245,16),"path");
  assert.equal(pick(275,5),undefined);
  assert.equal(pick(301,0),undefined);
  assert.equal(hitTarget(batch,{...screen,width:0},45,12),undefined);
  assert.equal(hitTarget(batch,screen,30+2*242,10+4*4,()=>40)?.id,"path");
});

test("projection batches retain source colors and selection is scoped by channel",()=>{
  const c="rgb(100,150,0)";
  const box={channel:9,id:"car",x:12,y:15,w:80,h:35,c};
  const batch:OverlayBatch={width:300,height:50,targets:[box],lines:[{x1:0,y1:20,x2:200,y2:5,c}]};
  assert.ok(!isLinked(box,{channel:12,id:"car"}));
  const strokes:Parameters<Stroke>[]=[];
  emitStrokes(batch,ink,null,(...s)=>strokes.push(s));
  assert.deepEqual(strokes,[[0,20,200,5,2,c,.9]]);
  strokes.length=0;
  emitStrokes(batch,ink,box,(...s)=>strokes.push(s));
  assert.equal(strokes.length,6);
  assert.deepEqual(strokes[1],[12,32.5,92,32.5,35,c,.22]);
  assert.ok(strokes.slice(2).every(s=>s[4]===4 && s[5]===c));
  assert.equal(hitTarget(batch,screen,90,110),box);
});

test("mask loops, flow and keypoint rings render in both selected and unselected states",()=>{
  const batch:OverlayBatch={width:300,height:50,targets:normalizeMarks([
    {id:"mask",type:"mask",points:[{x:40,y:0},{x:90,y:0},{x:60,y:20}]},
    {id:"flow",type:"flow",x:40,y:20,dx:5,dy:2},
    {id:"point",points:[{x:12,y:20}]},
  ],2)};
  const strokes:Parameters<Stroke>[]=[];
  emitStrokes(batch,ink,{channel:2,id:"flow"},(...s)=>strokes.push(s));
  assert.equal(strokes.length,6);
  assert.deepEqual(strokes[2],[60,20,40,0,2,ink.color,1]);
  assert.deepEqual(strokes[3],[40,20,45,22,4,ink.selected,1]);
  assert.deepEqual(strokes[4],[40,20,2,0,-4,ink.selected,1]);
  assert.deepEqual(strokes[5],[12,20,3,0,-2,ink.color,1]);
});
