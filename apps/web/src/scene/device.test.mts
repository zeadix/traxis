import assert from "node:assert/strict";
import {test} from "node:test";
import {deviceShape,RotorMotion} from "./device.ts";
import {sample as robot} from "../pro/robot/samples.ts";
import {sample as nav} from "../pro/nav/samples.ts";
import {textTriangles} from "./textAtlas.ts";
import {buildUnitCylinder} from "./unitMeshes.ts";
import {readFeet} from "../pro/robot/analysis.ts";

const row=(t:number,id="quadruped")=>({ns:t*1e9,value:robot(id,t)});
const pose=(t:number,id:string)=>({ns:t*1e9,value:nav(id,t)});

test("device geometry uses measured joints and respects contact gaps",()=>{
  const m=new RotorMotion();
  const q=deviceShape(row(.2),[row(.19),row(.18)],"FL",m)!;
  assert.equal(q.frame,"odom");
  assert.equal(q.entity.triangles?.[0].points?.length,6);
  assert.equal(q.entity.cylinders?.length,8);
  const first=readFeet(row(.2).value)[0];
  const bone=q.entity.cylinders![0];
  assert.deepEqual(Object.values(bone.pose!.position),first.hip);
  const {x,y,z,w}=bone.pose!.orientation!;
  const axis=[2*(x*z+w*y),2*(y*z-w*x),1-2*(x*x+y*y)];
  const zs=buildUnitCylinder().filter((_,i)=>i%6===2);
  assert.equal(Math.min(...zs),0);
  assert.equal(Math.max(...zs),1);
  for(let i=0;i<3;i++)assert(Math.abs(first.hip![i]+axis[i]*bone.size!.z-first.knee![i])<1e-6);
  assert.equal(q.entity.texts?.find(t=>t.text==="FL")?.font_size,15);
  assert.equal(q.entity.lines?.filter(l=>l.points?.length===3).length,4);
  assert.equal(q.picks.length,4);
  const after=deviceShape(row(.2),[row(.4)],"",m)!;
  assert.equal(after.entity.lines?.filter(l=>l.type===0).length,0);
  const gap=deviceShape(row(12.1,"hexapod"),[],"ML",m)!;
  assert.equal(gap.picks.length,5);
  assert(!gap.picks.some(p=>p.id==="ML"));
  assert.equal(gap.entity.triangles?.length,0);
  assert.equal(deviceShape({ns:1,value:{}},[],"",m),undefined);
  assert.equal(deviceShape({ns:1,value:{feet:[{position:[0,0,0],id:"L"}]}},[],"",m),undefined);
  for(const id of ["wheel-leg","tracked"]){
    const shape=deviceShape(row(3,id),[],"",m)!;
    assert.equal(shape.picks.length,4);
    assert(shape.picks.every(p=>p.radius>.06));
  }
});

test("biped tracks the whole body and the sliding payload follows its own position",()=>{
  const m=new RotorMotion();
  const body=row(12.5,"biped");
  const figure=deviceShape(body,[],"L",m)!;
  assert.deepEqual(figure.picks.map(p=>p.id),["L","R"]);
  assert.ok(figure.origin![2]>.55 && figure.origin![2]<.7);
  const missing={...body.value,wrists:[]};
  const partial=deviceShape({...body,value:missing},[],"L",m)!;
  assert.equal(figure.entity.cylinders!.length-partial.entity.cylinders!.length,2);
  for(const t of [5,13,21]){
    const sample=row(t,"quad-load");
    const [x,y,z]=sample.value.payload_center_m as number[];
    const shape=deviceShape(sample,[],"FL",m)!;
    assert.ok(shape.entity.cubes!.some(c=>c.pose?.position?.x===x && c.pose.position.y===y && c.pose.position.z===z));
  }
});

test("attitude and marine heading use distinct frames and measured rudder",()=>{
  const m=new RotorMotion();
  const f=pose(14,"fixed-wing");
  const plane=deviceShape(f,[],"M1",m)!;
  assert.equal(plane.mode,"attitude");
  assert.equal(plane.rpy?.[2],(90-Number(f.value.heading_deg))*(Math.PI/180));
  assert.equal(plane.picks.length,1);
  assert.ok(Number.isFinite(plane.rpm));
  assert.equal(deviceShape(pose(9,"quad-flight"),[],"",m)?.picks.length,4);
  const ship=deviceShape(pose(13,"usv"),[],"",m)!;
  assert.equal(ship.mode,"heading");
  assert.equal(ship.picks.length,2);
  assert(!ship.entity.texts?.some(t=>t.text?.endsWith("°")));
  const helm=deviceShape(pose(13,"harbor-ais"),[],"",m)!;
  assert.equal(helm.picks.length,1);
  assert(helm.entity.texts?.some(t=>t.text?.endsWith("°")));
  assert.equal(deviceShape({ns:1,value:{deviceType:"usv",cog_deg:32}},[],"",m),undefined);
  assert.equal(deviceShape({ns:1,value:{deviceType:"fixed-wing",heading_deg:11}},[],"",m),undefined);
});

test("rotor integration stops across gaps, rewind and cleanup",()=>{
  const m=new RotorMotion(), speed=new Map([["P",60]]);
  assert.equal(m.at(0,speed).get("P"),0);
  assert.equal(m.at(250e6,speed).get("P"),Math.PI/2);
  assert.equal(m.at(100e6,speed).get("P"),0);
  assert.equal(m.at(2e9,speed).get("P"),0);
  m.clear();
  assert.equal(m.at(2.1e9,speed).get("P"),0);
  assert.equal(m.at(2.2e9,new Map()).size,0);
});

test("GPU labels preserve anchor, glyph dimensions and atlas identity across rebuilds",()=>{
  const src=new Float32Array(3*4*11);
  for(let i=0;i<12;i++){
    src[i*11]=Math.floor(i/4);
    src[i*11+9]=src[i*11+10]=12;
  }
  const a={u0:.25,v0:.5,u1:.5,v1:.625};
  const b={u0:.5,v0:.5,u1:1,v1:.625};
  const missing={u0:0,v0:0,u1:0,v1:0};
  const maps=[a,missing,b];
  const out=textTriangles(src,maps);
  assert.equal(out.length,2*6*11);
  assert.equal(out[0],0);
  assert.equal(out[6*11],2);
  assert.deepEqual([...out.slice(9,11)],[-12,6]);
  assert.deepEqual([...out.slice(6*11+9,6*11+11)],[-24,6]);
  assert.equal(textTriangles(src,maps),out);
  const backed=textTriangles(src,maps,true);
  assert.equal(backed.length,2*out.length);
  assert.deepEqual([...backed.slice(3,5)],[-1,-1]);
  assert.deepEqual([...backed.slice(9,11)],[-16,8]);
  assert.deepEqual(backed.slice(66,132),out.slice(0,66));
  assert.equal(textTriangles(src,maps,true),backed);
  assert.deepEqual(textTriangles(src,maps,false),out);
  assert.notEqual(textTriangles(src,[b,missing,a]),out);
  assert.equal(textTriangles(src,[missing]).length,0);
  assert.equal(src[9],12);
});
