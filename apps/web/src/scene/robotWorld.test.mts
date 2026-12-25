import assert from "node:assert/strict";
import test from "node:test";
import { jointState, sample } from "../pro/robot/samples.ts";
import { distance, readFeet } from "../pro/robot/analysis.ts";
import { deviceShape, RotorMotion } from "./device.ts";
import { parseSceneUpdate } from "./parse.ts";
import { resolveSceneStyle } from "./appearance.ts";

const row=(id:string,t:number)=>({value:sample(id,t),ns:Math.round(t*1e9)});
const motion=new RotorMotion();
const shape=(now,history=[],selected="")=>deviceShape(now,history,selected,motion,true);
const close=(a,b,tol=2e-5)=>assert.ok(Math.abs(a-b)<tol,a+" != "+b);
const xyz=prim=>Object.values(prim.pose.position);

for(const id of ["bimanual","mobile-pick"]) {
  test(id+" keeps the workcell outline without a second floor grid",()=>{
    const cell=shape(row(id,1)).world.layers.environment[0];
    const floor=cell.cubes.find(c=>c.sceneRole==="lane");
    assert.ok(floor.pose.position.z+floor.size.z/2<0);
    const outline=cell.lines.filter(l=>l.sceneRole==="lane");
    assert.deepEqual(outline.map(l=>[l.type,l.points.length]),[[1,4]]);
  });

  test(id+" holds link lengths and emits matching encoder, command and gripper poses across all ticks",()=>{
    let prior,part,moving=0;
    const dual=id==="bimanual";
    for(let tick=0;tick<=3000;tick++) {
      const s=sample(id,tick/100);
      const measured=jointState(s), command=jointState(s,true);
      assert.deepEqual(command.name,measured.name);
      assert.equal(measured.name.length,dual?12:6);
      assert.ok(command.position.every(Number.isFinite));
      assert.equal(command.effort,undefined);
      assert.ok(measured.position.every(Number.isFinite));
      if(prior)for(const [j,motor] of s.motors.entries()) {
        close(motor.rpm,(measured.position[j]-prior[j])*100*30/Math.PI,.00051);
        assert.equal(motor.effort,measured.effort[j]);
      }
      prior=measured.position;
      const arms=s.arms??[s.mobile];
      for(const [i,a] of arms.entries()) {
        const tip=a.position??a.tool;
        close(distance(a.shoulder,a.elbow),.37);
        close(distance(a.elbow,a.wrist),.37);
        close(distance(a.wrist,tip),.14);
        const [yaw,lift,bend,tilt,pan,pitch]=measured.position.slice(i*6,i*6+6);
        close(yaw+pan,a.yaw);
        close(tilt+lift+bend,0);
        close(pitch,a.pitch);
        const reach=.37*(Math.cos(lift)+Math.cos(lift+bend));
        close(a.shoulder[0]+reach*Math.cos(yaw),a.wrist[0]);
        close(a.shoulder[1]+reach*Math.sin(yaw),a.wrist[1]);
        close(a.shoulder[2]-.37*(Math.sin(lift)+Math.sin(lift+bend)),a.wrist[2]);
        if(a.grip) {
          close(distance(tip,s.workpiece.center),dual?.048:0);
          assert.ok(a.widthM<=.033);
        }
      }
      if(part && distance(part,s.workpiece.center)>0) {
        moving++;
        assert.ok(arms.some(a=>a.grip));
      }
      part=s.workpiece.center;
    }
    assert.ok(moving>250);
  });
}

test("tool trajectories and picks are replayable, frame-safe and cut at gaps",()=>{
  const now=row("bimanual",10);
  const history=[row("bimanual",9.96),row("bimanual",9.92)];
  const view=shape(now,history,"arm:L");
  assert.equal(view.frame,"workcell");
  assert.deepEqual(view.picks.map(p=>p.id),["arm:L","LJ1","LJ2","LJ3","LJ4","LJ5","LJ6","arm:R","RJ1","RJ2","RJ3","RJ4","RJ5","RJ6"]);
  assert.deepEqual(view.picks[0].center,now.value.arms[0].position);
  assert.equal(view.entity.texts[0].font_size,15);
  assert.deepEqual(view.world.layers.trail[0].lines.map(l=>l.points.length),[3,3]);
  assert.deepEqual(xyz(view.world.layers.targets[0].cubes[0]),now.value.workpiece.center);
  assert.ok(shape(now,[],"RJ3").entity.texts.some(t=>t.text==="RJ3" && t.sceneRole==="selected"));
  shape(row("mobile-pick",28),[row("mobile-pick",27.96)],"J1");
  motion.clear();
  assert.deepEqual(shape(now,history,"arm:L"),view);
  for(const bad of [row("bimanual",10.1),row("bimanual",9.6),row("mobile-pick",9.96)])
    assert.equal(shape(now,[bad,...history]).world.layers.trail[0].lines.length,0);
  const invalid=row("bimanual",9.96);
  invalid.value.arms[0].frame_id="other";
  assert.equal(shape(invalid),undefined);
  assert.equal(shape(now,[invalid,...history]).world.layers.trail[0].lines.length,0);
  const duplicate=row("bimanual",10);
  duplicate.value.arms[0].id="R";
  assert.equal(shape(duplicate),undefined);
  const mismatch=row("mobile-pick",10);
  mismatch.value.tool_pose={header:{frame_id:"arm"},pose:{position:[1,2,3]}};
  assert.equal(shape(mismatch),undefined);
  for(const deviceType of ["bimanual","mobile-pick"])assert.equal(shape({ns:1,value:{deviceType}}),undefined);
});

test("mobile gripper fingers open and close on the workpiece, missing wrist and targets stay absent",()=>{
  const run=(t:number)=>shape(row("mobile-pick",t),[],"arm:tool");
  const open=run(12),closed=run(19);
  const pads=view=>view.entity.cubes.filter(c=>c.size.x===.024);
  for(const [view,width] of [[open,.089],[closed,.028]]) {
    const [a,b]=pads(view);
    close(Math.abs(a.pose.position.y-b.pose.position.y)-.014,width);
    assert.equal(view.picks[0].id,"arm:tool");
  }
  assert.ok(pads(closed).every(c=>c.sceneRole==="contact"));
  const raw=row("mobile-pick",19);
  delete raw.value.mobile.wrist;
  delete raw.value.mobile.target;
  const partial=shape(raw);
  assert.equal(pads(partial).length,0);
  assert.equal(partial.world.layers.targets[0].lines.length,0);
  assert.deepEqual(partial.picks.map(p=>p.id),["arm:tool","J1","J2","J3"]);
});

test("stationary toes do not slide at start, stop or delayed landing",()=>{
  for(const id of ["quadruped","hexapod"]) {
    let previous;
    for(let i=0;i<=3000;i++) {
      const feet=readFeet(sample(id,i/100));
      for(const [j,f] of feet.entries()) {
        if(f.contact && previous?.[j].contact)assert.deepEqual(f.position,previous[j].position);
        if(f.position && previous?.[j].position)assert.ok(distance(f.position,previous[j].position)<.026);
      }
      previous=feet;
    }
  }
});

test("force vectors require known SI direction, trails break on missing legs and tread phase follows encoders",()=>{
  const q=row("quadruped",12.08);
  const view=shape(q,[row("quadruped",12.07)],"RR");
  const forces=view.world.layers.sensors[0].arrows;
  assert.equal(forces.length,4);
  for(const [i,f] of readFeet(q.value).entries())close(forces[i].shaft_length+forces[i].head_length,f.force*.00128);
  assert.equal(view.world.layers.trail[0].lines.length,4);
  assert.equal(view.entity.lines.some(l=>l.sceneRole==="path"),false);
  const unknown={...q.value};
  delete unknown.demoCourse;
  assert.equal(shape({...q,value:unknown}).world,undefined);
  const hex=shape(row("hexapod",13.6),[row("hexapod",13.59),row("hexapod",13.58)]);
  assert.equal(hex.world.layers.trail[0].lines.length,5);
  const slope=row("tracked",5),turn=row("tracked",12.08);
  assert.ok(slope.value.groundZ>.25);
  assert.ok(slope.value.feet[0].position[2]>slope.value.feet[2].position[2]);
  assert.ok(turn.value.body[1]>.05);
  assert.ok(turn.value.feet[0].rotationRad<turn.value.feet[1].rotationRad);
  const a=shape(turn);
  assert.ok(a.entity.cubes.length>=64);
  assert.notDeepEqual(a.entity.cubes,shape(row("tracked",14)).entity.cubes);
  assert.deepEqual(a.entity.cubes,shape(row("tracked",12.08)).entity.cubes);
});

test("all eight demos have finite geometry on both palettes and independently selectable overlays",()=>{
  for(const id of ["quadruped","quad-load","hexapod","biped","wheel-leg","tracked","bimanual","mobile-pick"]) {
    const result=shape(row(id,12.08),[row(id,12.04)]);
    assert.equal(result.world.kind,"robot");
    assert.equal(result.world.synthetic,true);
    assert.ok(result.world.layers.environment[0].lines.length);
    assert.ok(result.picks.length);
    for(const mode of ["light","dark"]) {
      const style=resolveSceneStyle({},mode).forTopic();
      const scene=parseSceneUpdate({entities:[result.entity,...Object.values(result.world.layers).flat()]},undefined,undefined,undefined,style);
      for(const v of [scene.lines,scene.triangles,scene.texts,...Object.values(scene.meshes).flatMap(m=>[m.opaque,m.transparent])])
        assert.ok(v.vertexData.every(Number.isFinite));
    }
  }
});
