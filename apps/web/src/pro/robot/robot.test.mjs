import assert from "node:assert/strict";
import test from "node:test";
import { moments, sample, jointState } from "./samples.ts";
import { limbId, limbGroups, limbSide, jointLoad } from "./limbs.ts";
import { depth, footMarkers, legLayers, nearSide } from "./figureLayers.ts";
import { readFeet, phases, thresholdFoot, slip, distance, supportHull, readArms, posePairStatus, tactile, gripOffset, frame, mobilePose, commonPose } from "./analysis.ts";
import words from "./words.json" with { type: "json" };

const walk=(id,start,stop)=>Array.from({length:stop-start+1},(_,i)=>{
  const t=(start+i)/100;
  return {t,data:sample(id,t)};
});
const near=(a,b,tolerance=1e-6)=>assert.ok(Math.abs(a-b)<=tolerance, a + " != " + b);

test("rig depth keeps the axle pair on opposite sides of the chassis, including raised wheels",()=>{
  for (const [id,t] of [["wheel-leg",12.08],["quadruped",12],["tracked",2],["tracked",14],
    ["hexapod",4],["hexapod",12.08],["quad-load",13],["biped",12.5]]) {
    const data=sample(id,t), feet=readFeet(data);
    const before=feet.map(f=>f.id);
    const {far,near,farTrack,nearTrack}=legLayers(feet,data.body);
    assert.equal(farTrack,"L");
    assert.equal(nearTrack,"R");
    assert.ok(far.length && far.every(f=>f.id.endsWith("L")),id);
    assert.ok(near.length && near.every(f=>f.id.endsWith("R")),id);
    assert.equal(far.length+near.length,feet.filter(f=>f.position).length);
    // Moving the camera to the other side swaps complete track assemblies.
    const opposite=legLayers(feet.toReversed(),data.body,p=>-depth(p));
    assert.deepEqual(opposite.near,far.toReversed());
    assert.deepEqual(opposite.far,near.toReversed());
    assert.equal(opposite.nearTrack,farTrack);
    assert.deepEqual(before,feet.map(f=>f.id));
  }
  const {shoulders}=sample("biped",12.5);
  assert.equal(nearSide(...shoulders),1);
  assert.equal(nearSide(...shoulders,p=>-depth(p)),0);
  assert.deepEqual(legLayers([{id:"FL"}]).order,[]);
  const unpaired={id:"ankle",position:[0,1,0],hip:[0,1,1]};
  assert.deepEqual(legLayers([unpaired],[0,0,1]).far,[unpaired]);
});

test("contact labels stay off the nearest knee and inside the drawing",()=>{
  const markers=footMarkers([
    {id:"RL",toe:[140,97],radius:20},
    {id:"FR",toe:[180,174],knee:[142,128],hip:[184,106],radius:20},
    {id:"RR",toe:[4,203],radius:11},
  ],false);
  assert.ok(markers[0].leader && markers[0].x<120);
  assert.ok(markers.every(m=>m.x>=16 && m.x<=304 && m.y>=14 && m.y<=214));
  assert.deepEqual(footMarkers([],true),[]);
});

test("leg state follows foot IDs through reordering and missing telemetry",()=>{
  const demo=sample("quadruped",12.08);
  const actual=jointState(demo), target=jointState(demo,true);
  assert.equal(actual.name.length,8);
  assert.deepEqual(actual.name,target.name);
  assert.equal(target.effort,undefined);
  const knee=actual.name.indexOf("RR_knee");
  assert.ok(Math.abs(actual.position[knee]-target.position[knee])>.035);
  const other=jointState({...demo,feet:[...demo.feet].reverse()});
  near(actual.position[knee],other.position[other.name.indexOf("RR_knee")]);
  const feet=jointState(sample("hexapod",12.08));
  assert.equal(feet.name.length,12);
  assert.equal(feet.position[feet.name.indexOf("ML_hip")],null);
  assert.equal(feet.effort[feet.name.indexOf("ML_knee")],null);
  assert.deepEqual(jointState({}),{name:[],position:[],effort:[]});
});

test("joint grouping separates humanoid feet, arms and jaws, with explicit effort limits",()=>{
  const groups=limbGroups(["RR_hip","front_left_knee","RR_knee","left_hip","leftWrist","left_ankle","waist_yaw"]);
  assert.deepEqual(groups.get("RR"),["RR_hip","RR_knee"]);
  assert.deepEqual(groups.get("L"),["left_hip","left_ankle"]);
  assert.deepEqual(groups.get("arm:L"),["leftWrist"]);
  assert.deepEqual(groups.get("body"),["waist_yaw"]);
  assert.equal(limbSide(limbId("front_left_knee")),"left");
  assert.equal(limbId("robot_1/right/shoulder_pitch"),"arm:R");
  assert.equal(limbGroups(["shoulder_pan","wrist_roll","right_finger_joint"]).size,1);
  assert.equal(limbId("FL_RR_hip"),"other");
  near(jointLoad(-9,10),.9);
  near(jointLoad(12,10),1.2);
  for (const limit of [0,NaN,undefined,-10]) assert.equal(jointLoad(9,limit),undefined);
  assert.equal(jointLoad(undefined,10),undefined);
});

test("robot generators have deterministic events, stable IDs and no user-source fallback",()=>{
  assert.deepEqual(Object.keys(moments).sort(),["bimanual","biped","hexapod","mobile-pick","quad-load","quadruped","tracked","wheel-leg"]);
  for (const [id,events] of Object.entries(moments)) {
    assert.equal(events.length,3);
    for (const t of [0,...events,30]) {
      const first=sample(id,t);
      assert.equal(first.deviceType,id==="quad-load" ? "quadruped" : id);
      assert.deepEqual(JSON.parse(JSON.stringify(first)),first);
      sample(id,29);
      assert.deepEqual(first,sample(id,t));
      const ids=first.motors.map(m=>m.id);
      assert.ok(ids.length>0);
      assert.equal(new Set(ids).size,ids.length);
    }
    for (const t of [-.1,30.01,NaN,Infinity]) assert.deepEqual(sample(id,t),{});
  }
  for (const n of ["__proto__","humanoid","random"]) assert.deepEqual(sample(n,1),{});
  for (const [zh,en] of Object.values(words)) assert.ok(zh.trim() && en.trim());
});

test("right rear contact occurs at 12.08 s, 80 ms after its planned edge, even after a reverse seek",()=>{
  const timeline=walk("quadruped",900,1400);
  const read=through=>phases(timeline.filter(p=>p.t<=through),{}).find(f=>f.id==="RR");
  const landing=read(12.08).landings.at(-1);
  assert.equal(landing.t,12.08);
  assert.equal(landing.plan,12);
  assert.equal(landing.delay,80);
  near(landing.error,.026);
  assert.equal(sample("quadruped",12.08).center_of_pressure[2],0);
  assert.equal(read(12.07).latest.contact,false);
  assert.equal(read(12.07).latest.planned,true);
  assert.equal(read(12.08).latest.contact,true);
  assert.equal(read(14).landings.at(-1).delay,0);
  assert.deepEqual(read(12.08).landings.at(-1),landing);
  const other=phases(timeline,{}).filter(row=>row.id!=="RR");
  assert.ok(other.every(row=>row.landings.every(e=>e.delay===0)));
  near(readFeet(sample("quadruped",12.08)).reduce((sum,f)=>sum+f.force,0),293,.003);
});

test("missing leg samples break the timeline and cannot fabricate a landing or support polygon",()=>{
  const timeline=walk("hexapod",1100,1450);
  const missing=readFeet(sample("hexapod",12.08));
  const invalid=missing.find(f=>f.id==="ML");
  assert.equal(invalid.force,undefined);
  assert.equal(invalid.contact,undefined);
  assert.equal(sample("hexapod",12.08).center_of_pressure,undefined);
  assert.equal(supportHull(missing).length,0);
  const track=phases(timeline,{}).find(row=>row.id==="ML");
  assert.equal(track.actual.some(s=>s.start<13.6 && s.end>11.6),false);
  assert.equal(track.landings.some(e=>e.t===13.6),false);
  assert.equal(phases([{t:1,data:{feet:[{id:"A",contact:false}]}},
    {t:2,data:{feet:[{id:"A",contact:true}]}}],{})[0].landings.length,0);
  assert.equal(readFeet({feet:[{id:"a",forceN:2},{id:"a",forceN:8}]}).length,0);
});

test("raw foot counts stay uncalibrated, and threshold hysteresis requires calibrated force",()=>{
  const unitree={foot_force:[9,14,19,2],foot_position_body:[1,2,3,4,5,6,7,8,9,10,11,12]};
  const settings={contactThresholdN:10,contactHysteresisN:3};
  const raw=readFeet(unitree);
  assert.equal(frame(unitree),"body");
  assert.equal(raw[1].id,"F2");
  assert.equal(raw[1].raw,14);
  assert.equal(raw[1].force,undefined);
  assert.deepEqual(raw[1].position,[4,5,6]);
  assert.equal(thresholdFoot(raw[1],settings).contact,undefined);
  const series=[9,11,8,7,9,12].map((force,i)=>({t:i*.01,
    data:{foot_force_N:[force],foot_ids:["A"]}}));
  const [t]=phases(series,settings);
  assert.equal(t.id,"A");
  assert.deepEqual(t.actual.map(m=>[m.start,m.on]),[[.01,true],[.03,false],[.05,true]]);
  assert.equal(t.latest.derived,true);
  assert.equal(thresholdFoot({id:"A",force:88,contact:false},settings).contact,false);
});

test("humanoid and unsupported contact geometries remain distinct",()=>{
  const data={left_force:321,right_force:0,left_contact:true,right_contact:false,
    left_foot:{x:.01,y:.10,z:.1},right_foot:{x:.01,y:-.10,z:.15},
    header:{frame_id:"base_link"}};
  assert.equal(frame(data),"base_link");
  assert.equal(frame({left_foot:data.left_foot,right_foot:data.right_foot,$topics:{"/balance":data}}),"base_link");
  assert.deepEqual(readFeet(data).map(s=>s.id),["L","R"]);
  assert.equal(supportHull(readFeet(data)).length,1);
  const on=p=>({contact:true,position:p});
  assert.equal(supportHull([on([0,0,0]),on([1,0,0]),on([0,1,0]),on([.2,.3,0])]).length,3);
  assert.equal(supportHull([on([0,0,0]),on([1,0,0]),on([2,0,0])]).length,2);
  assert.equal(supportHull([on([0,0,0]),on([0,0,0])]).length,1);
  assert.equal(supportHull([on([0,0,0]),on([1,0,0]),on([0,1,.1])]).length,0);
  assert.deepEqual(readFeet({}),[]);
});

test("rolling slip is signed and unavailable with unknown direction, radius, contact or motion",()=>{
  const row={rpm:60,radiusM:1/Math.PI,rollingSign:1,referenceMps:1};
  near(slip(row,true),.5);
  near(slip({...row,rpm:-60,rollingSign:-1},true),.5);
  for (const patch of [{rollingSign:0},{radiusM:null},{referenceMps:null},{rpm:0,referenceMps:0}]) {
    assert.equal(slip({...row,...patch},true),undefined);
  }
  assert.equal(slip(row,false),undefined);
  assert.equal(slip(row),undefined);
  const [sensor]=readFeet({feet:[{...row,id:"LF",forceN:19}]});
  assert.equal(sensor.slip,undefined);
  near(thresholdFoot(sensor,{contactThresholdN:10}).slip,.5);
  assert.equal(readFeet(sample("wheel-leg",12.08))[0].slip,undefined);
  assert.ok(readFeet(sample("tracked",12.08))[1].slip>.2);
});

test("bimanual arm frames reject target substitution and ambiguous observations",()=>{
  const pose=x=>({header:{frame_id:"base"},pose:{position:{x,y:0,z:1}}});
  const $topics={"/left/tool_pose":pose(2),"/right/tool_pose":pose(4),"/left/target_pose":pose(3)};
  const [a,b]=readArms({$topics});
  assert.equal(a.frame_id,b.frame_id);
  near(distance(a.position,b.position),2);
  assert.equal(posePairStatus([a,b]),"");
  assert.equal(posePairStatus([a,{...b,frame_id:"another"}]),"frameMismatch");
  const $times={"/left/tool_pose":1,"/right/tool_pose":200_000_000};
  assert.equal(posePairStatus(readArms({$topics,$times})),"outOfSync");
  const rotated=pose(4);
  rotated.pose.orientation={x:0,y:0,z:1,w:1};
  near(readArms({left_tool_pose:rotated})[0].yaw,Math.PI/2);
  assert.equal(readArms({$topics:{...$topics,"/other/left/tool_pose":pose(1)}})[0].position,undefined);
  assert.equal(readArms({$topics:{"/left/target_pose":pose(3)}})[0].position,undefined);
  const history=walk("bimanual",1050,1300);
  const offset=gripOffset(history);
  assert.ok(offset>200 && offset<500);
  assert.equal(gripOffset([history[0],history.at(-1)]),undefined);
  const target=sample("mobile-pick",4).mobile;
  assert.equal(target.frame_id,"odom");
  assert.ok(distance(target.tool,target.target)<.02);
});

test("mobile manipulation keeps local trajectories but never bridges missing transforms",()=>{
  const state=sample("mobile-pick",12);
  const all=mobilePose(state);
  assert.ok(commonPose(all.mount,all.tool));
  assert.ok(commonPose(all.base,all.target));
  const separate=mobilePose({...state,tool_pose:{header:{frame_id:"arm"},pose:{position:[1,2,3]}}});
  assert.equal(separate.tool.frame,"arm");
  assert.deepEqual(separate.tool.p,[1,2,3]);
  assert.equal(commonPose(separate.base,separate.tool),false);
  assert.equal(commonPose(all.mount,{...all.tool,ns:1000}),false);
  assert.equal(commonPose({...all.mount,ns:0},{...all.tool,ns:200_000_000}),false);
  assert.equal(mobilePose({...state,tool_pose:[1,2,3]}).tool.frame,undefined);
});

test("pressure requires a calibrated array and cannot be reconstructed from force alone",()=>{
  const finger=sample("mobile-pick",19).fingers[2];
  const p=tactile(finger);
  assert.equal(p.values.length,12);
  near(p.values.reduce((s,kpa)=>s+kpa*1000*p.pitch**2,0),finger.forceN,.001);
  for (const broken of [{forceN:2},{...finger,pitchM:0},{...finger,cols:6},
    {...finger,pressureKpa:[NaN]}]) assert.equal(tactile(broken),undefined);
});
