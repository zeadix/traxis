import assert from "node:assert/strict";
import {test} from "node:test";
import {createTelemetrySource} from "../telemetry/source.ts";
import {tmCanValues,tmModel} from "../telemetry/model.ts";
import type {DeviceSample} from "./device.ts";
import {roadShape} from "./roadWorld.ts";
import {axleSpacing, laneWidth, roadPoint, wheelRadius} from "./roadWorldSamples.ts";
import {parseSceneUpdate} from "./parse.ts";
import {resolveSceneStyle} from "./appearance.ts";

const near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-8,a+" ≠ "+b);
async function reader(id:string) {
  const ds=await createTelemetrySource("/samples/"+id,new AbortController().signal);
  return (t:number,patch:Record<string,unknown>={}):DeviceSample=>{
    const ch=ds.channelIdOf("/"+id+"/state")!;
    const {value,t:ns}=JSON.parse(ds.ros_decode_message(ch,Math.round(t*1e9)));
    return {ns,value:{...value,...patch}};
  };
}

test("all generated signal scenes render both themes, stay bounded and support backwards seeks",async()=>{
  for(const id of ["aeb","regen","can","steering","force","omni","motorcycle","apa","havp","highway-noa","urban-noa","takeover"]){
    const read=await reader(id);
    const first=roadShape(read(0),[],"")!;
    const history=Array.from({length:100},(_,i)=>read(19.5-i/10));
    const now=read(19.6);
    const frame=roadShape(now,history,"")!;
    assert.equal(frame.world!.synthetic,true);
    assert.equal(first.world!.layers.trail?.length,0);
    assert.equal(frame.world!.layers.trail![0].lines![0].points!.length,101);
    assert.deepEqual(roadShape(read(0),[],""),first);
    const entities=[frame.entity,...Object.values(frame.world!.layers).flat()];
    const render=(theme:"light"|"dark")=>parseSceneUpdate({entities},undefined,undefined,undefined,
      resolveSceneStyle({},theme).forTopic());
    const light=render("light"),dark=render("dark");
    assert.notDeepEqual(light.lines.vertexData,dark.lines.vertexData);
    assert.ok(light.stats.trianglesPoints<2000 && light.stats.cylinders<180 && light.stats.spheres<150);
    assert.deepEqual(light.unresolvedFrames,[]);
    for(const batch of [light.lines,light.triangles,light.texts,...Object.values(light.meshes).flatMap(m=>[m.opaque,m.transparent])]){
      assert.ok(batch.vertexData.every(Number.isFinite));
    }
    assert.equal(roadShape(read(1,{synthetic:false}),[],""),undefined);
    assert.equal(roadShape(read(1,{frame_id:"unknown"}),[],""),undefined);
    assert.equal(roadShape(now,[read(19.5,{frame_id:"other"}),read(19.4)],"")!.world!.layers.trail?.length,0);
  }
  assert.equal(roadShape({ns:0,value:{}},[],""),undefined);
});

test("robot floors stay below the shared grid and carry no independent grid lines",async()=>{
  for(const id of ["force","omni"]) {
    const read=await reader(id);
    const environment=roadShape(read(1),[],"")!.world!.layers.environment!;
    const floor=environment.find(e=>e.id==="floor")!;
    const points=floor.triangles![0].points!;
    assert.ok(points.length>=3 && points.every(p=>p.z<0));
    assert.equal(floor.lines?.length??0,0);
    assert.ok(environment.some(e=>e.lines?.length));
  }
});

test("vehicle follows the fixed course, changes lanes and brakes behind the lead car",async()=>{
  const read=await reader("aeb");
  const driving=read(9);
  const motion=driving.value;
  const point=roadPoint(motion.station_m as number,-laneWidth);
  assert.deepEqual(point,motion.position_m);
  const frame=roadShape(driving,[],"FL")!;
  const {world}=frame;
  const yaw=motion.yaw_rad as number;
  near(world!.center[0],point[0]+Math.cos(yaw)*axleSpacing/2);
  near(world!.center[1],point[1]+Math.sin(yaw)*axleSpacing/2);
  near(frame.picks[0].radius,wheelRadius);
  assert.ok(frame.entity.cylinders!.some(c=>c.sceneRole==="selected"));
  assert.ok(world!.layers.plan!.length>0);
  const emergency=roadShape(read(19.6),[],"")!.world!.layers;
  assert.ok(emergency.targets![0].texts![0].text!.startsWith("AEB"));
  assert.ok(emergency.sensors![0].spheres!.length>0);
  assert.ok(emergency.sensors![0].lines!.every(l=>l.sceneRole==="alert"));
  const parked=roadShape(read(24),[],"")!;
  assert.equal(parked.world!.layers.plan?.length,0);
  assert.ok(parked.entity.cubes!.length>frame.entity.cubes!.length);
  assert.equal(parked.world!.layers.environment,emergency.environment);
  for(let i=0;i<=30;i++){
    const s=read(i).value;
    const lead=(s.targets as {station_m:number}[])[0];
    assert.ok(lead.station_m-(s.station_m as number)>7.99);
  }
  assert.equal(roadShape(read(1,{position_m:null}),[],""),undefined);
  assert.equal(roadShape(read(1,{tire_rad:NaN}),[],""),undefined);
  assert.equal(roadShape(read(1,{wheel_rad:[0,0]}),[],""),undefined);
  const missing=roadShape(read(1,{targets:null,command_tire_rad:null}),[],"")!.world!.layers;
  assert.equal(missing.targets!.length,0);
  assert.equal(missing.plan!.length,0);
});

test("CAN wheel labels use the most recent tire frame and steering predicts both wheel tracks",async()=>{
  const can=await reader("can");
  const sample=can(12.48);
  const pressures=tmCanValues(tmModel(12.4),3).map(v=>v*.1);
  assert.deepEqual(sample.value.can_pressure_kpa,pressures);
  const label=(id:string)=>roadShape(sample,[],id)!.entity.texts![0].text!;
  assert.match(label(""),/^0x180/);
  assert.equal(label("RR"),"0x322  RR  "+pressures[3].toFixed(1)+" kPa");
  const steering=await reader("steering");
  const plan=roadShape(steering(12.48),[],"")!.world!.layers.plan!;
  assert.deepEqual(plan.map(e=>e.id),["command","wheel-tracks"]);
  const [left,right]=plan[1].lines!.map(line=>line.points!.at(-1)!);
  near(Math.hypot(left.x-right.x,left.y-right.y),1.694);
});

test("energy-flow arrows reverse during regen and wheel phases track omni motion",async()=>{
  const read=await reader("regen");
  const arrow=(t:number)=>roadShape(read(t),[],"")!.entity.arrows![0];
  near(arrow(13.6).pose!.orientation!.z,0);
  near(arrow(19.8).pose!.orientation!.z,1);
  const omni=await reader("omni");
  const a=roadShape(omni(0),[],"")!,b=roadShape(omni(1),[],"")!;
  assert.notDeepEqual(a.entity.cylinders,b.entity.cylinders);
  assert.equal(b.world!.kind,"robot");
  assert.equal(b.world!.layers.sensors![0].arrows!.length,1);
  assert.equal(b.world!.layers.plan![0].lines![0].points!.length,21);
});

test("force view keeps links connected and only rotates wrench vectors in their declared tool frame",async()=>{
  const read=await reader("force");
  const sample=read(12.48);
  const shape=roadShape(sample,[],"J4")!;
  const joint=shape.picks;
  assert.deepEqual(joint.map(p=>p.id),["J1","J2","J3","J4","J5","J6"]);
  const distance=(i:number,j:number)=>Math.hypot(...joint[i].center.map((x,k)=>x-joint[j].center[k]));
  near(distance(1,2),.79);
  near(distance(2,4),.72);
  near(distance(2,3),.345);
  near(distance(4,5),.143);
  const arrow=shape.world!.layers.sensors![0].arrows!;
  assert.equal(arrow.length,2);
  near(arrow[0].head_length!+arrow[0].shaft_length!,Math.hypot(...sample.value.force_n as number[])*.014);
  const wrong=roadShape(read(1,{wrench_frame:"external"}),[],"")!;
  assert.equal(wrong.world!.layers.sensors![0].arrows!.length,0);
  assert.equal(roadShape(read(1,{joint_rad:[0,1,2]}),[],""),undefined);
});

test("motorcycle geometry and controls use a two-wheel source and lean around the contact line",async()=>{
  const read=await reader("motorcycle");
  const ds=await createTelemetrySource("/samples/motorcycle",new AbortController().signal);
  const at=(topic:string)=>ds.decodedAt(ds.channelIdOf("/vehicle/"+topic)!,11.95e9) as Record<string,unknown>;
  const wheels=at("wheels"), dash=at("state");
  const now=read(11.95), d=now.value;
  assert.deepEqual(wheels.wheel_ids,["front","rear"]);
  assert.equal((wheels.pressure_kpa as number[]).length,2);
  assert.equal((wheels.wheel_speed_kph as number[])[1],dash.speed_kph);
  assert.equal(wheels.tire_angle_rad,d.tire_rad);
  assert.equal("door_open" in d,false);
  assert.equal(dash.lean_deg,d.lean_deg);
  assert.equal(dash.steering_deg,d.steering_deg);
  assert.ok((d.lean_deg as number)>0 && (read(6.38).value.lean_deg as number)<0);
  const shape=roadShape(now,[],"front")!;
  assert.deepEqual(shape.picks.map(p=>p.id),["front","rear"]);
  assert.equal(shape.entity.triangles!.length,2);
  near(shape.rpy![0],-(d.lean_deg as number)*Math.PI/180);
  near(shape.world!.center[2],shape.origin![2]*Math.cos(shape.rpy![0]));
  assert.deepEqual(read(22.5).value.wheel_rad,read(24).value.wheel_rad);
  assert.equal(read(24).value.lean_deg,0);
  for(const patch of [{wheel_rad:[1,2,3,4]},{lean_deg:null},{lean_deg:90},{tire_rad:NaN}]){
    assert.equal(roadShape(read(11.95,patch),[],""),undefined);
  }
});
