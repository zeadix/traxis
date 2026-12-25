import assert from "node:assert/strict";
import {test} from "node:test";
import type {DeviceSample} from "./device";
import type {Signals} from "../pro/types";
import {moments, sample} from "../pro/nav/samples.ts";
import {fix, footprint, offset} from "../pro/nav/navigation.ts";
import {navWorld} from "./navWorld.ts";
import {parseSceneUpdate} from "./parse.ts";
import {resolveSceneStyle} from "./appearance.ts";

const row=(id:string,t:number,patch:Signals={}):DeviceSample=>({ns:t*1e9,value:{...sample(id,t),...patch}});
const near=(a:number,b:number,eps=.0001)=>assert.ok(Math.abs(a-b)<eps,a+" vs "+b);
const world=(id:string,t:number,patch:Signals={})=>navWorld(row(id,t,patch),[])!;

test("six fixed ENU worlds survive scrubs, render with light/dark styles and stay within geometry bounds",()=>{
  for(const id of Object.keys(moments)){
    const launch=world(id,0);
    const history=Array.from({length:300},(_,i)=>row(id,29.9-i/10));
    const end=navWorld(row(id,30),history)!;
    assert.equal(launch.layers.environment![0],end.layers.environment![0]);
    assert.ok(launch.synthetic && launch.overview && launch.extent);
    assert.deepEqual(launch.overview,end.overview);
    assert.equal(launch.layers.trail,undefined);
    assert.equal(end.layers.trail![0].lines![0].points!.length,301);
    assert.deepEqual(world(id,0),launch);
    assert.deepEqual(launch.layers.plan,end.layers.plan);
    assert.ok(launch.layers.wind?.[0].arrows?.length);
    assert.ok(launch.layers.sensors?.length);
    assert.ok(launch.layers.plan?.[0].lines?.some(line=>line.type===2));
    const entities=Object.values(end.layers).flat();
    const render=(theme:"light"|"dark")=>parseSceneUpdate({entities},undefined,undefined,undefined,
      resolveSceneStyle({},theme).forTopic());
    const light=render("light"), dark=render("dark");
    assert.notDeepEqual(light.lines.vertexData,dark.lines.vertexData);
    assert.ok(light.stats.cubes<160 && light.stats.linePoints<4000 && light.stats.trianglesPoints<3000);
    assert.deepEqual(light.unresolvedFrames,[]);
    assert.equal(light.texts.droppedCount,0);
    for(const batch of [light.lines,light.triangles,light.texts,...Object.values(light.meshes).map(m=>m.opaque)]) {
      assert.ok(batch.vertexData.every(Number.isFinite));
    }
  }
});

test("measured ENU track and wind agree with the gust, while the mission stays at the commanded height",()=>{
  const w=navWorld(row("gust-flight",15),[row("gust-flight",14.9),row("gust-flight",14.8)])!;
  near(w.center[0],8);near(w.center[1],52.5);near(w.center[2],28.4);
  near(w.height!,28.4);
  const wind=w.layers.wind![0].arrows![0];
  near(wind.pose!.orientation!.z,0);
  const planned=w.layers.plan![0].lines!.find(l=>l.type===2)!.points!;
  assert.ok(planned.every(p=>Math.abs(p.x)<1e-5 && p.z===30));
  const track=w.layers.trail![0].lines![0].points!;
  assert.equal(track.length,3);
  near(track[0].x,8);
  near(track[2].y,14.8*3.5);
});

test("a parked quad retains true size and the lens clears the pad throughout takeoff and landing",()=>{
  const launch=world("quad-flight",0);
  assert.equal(launch.scale,1);
  assert.equal(world("quad-flight",15).scale,14);
  assert.equal(world("quad-flight",30).scale,1);
  for(const t of [0,1.5,1.8,2.1,2.4,2.7,3,4,25,27,28,29,30]) {
    const w=world("quad-flight",t);
    near(w.distance!/w.scale!,launch.distance!);
    assert.ok(w.scale!*.055<w.height!+.1);
    const camera=w.layers.sensors!.find(s=>s.id==="nav:camera")!;
    assert.ok(camera.spheres![0].pose!.position.z>-.1);
    near(camera.triangles![1].points![0].z,-.1);
  }
});

test("no fictitious position, datum, mission segments, history or landmarks for external data",()=>{
  const home={lat:33,lon:179.999};
  const p={lat:33,lon:-179.999,deviceType:"quad-flight",home,relative_alt_m:12};
  const read=(patch:Signals={})=>navWorld({ns:0,value:{...p,...patch}},[]);
  const outside=read()!;
  assert.equal(outside.synthetic,false);
  assert.deepEqual(Object.keys(outside.layers),["plan"]);
  near(outside.center[0],offset(fix(home),fix(p))![0]);
  assert.ok(outside.center[0]>185 && outside.center[0]<188);
  for(const bad of [{valid:false},{lat:NaN},{fix_type:1},{lon:0},{home:null},{deviceType:"x"},
    {relative_alt_m:undefined,agl_m:12,altitude_m:21},{home:{...home,valid:false}}]) assert.equal(read(bad),undefined);
  const absolute={relative_alt_m:undefined,altitude_ref:"msl",altitude_m:21,
    home:{...home,altitude_m:9,altitude_ref:"msl"}};
  near(read(absolute)!.height!,12);
  assert.equal(read({...absolute,altitude_ref:"ellipsoid"}),undefined);
  const route=read({waypoints:[p,{...p,relative_alt_m:undefined},p]})!;
  assert.ok(!route.layers.plan?.[0].lines?.some(l=>l.type===2));
  const now=row("fixed-wing",15);
  for(const gap of [row("fixed-wing",15.01),row("fixed-wing",15),row("fixed-wing",8),row("fixed-wing",14.9,{lat:NaN}),
    row("fixed-wing",14.9,{home}),row("quad-flight",14.9)]) {
    const w=navWorld(now,[gap,row("fixed-wing",14.8)])!;
    assert.equal(w.layers.trail,undefined);
  }
});

test("PX4 global and home altitudes must share an explicitly valid MSL reference",()=>{
  const flight=(valid_alt:boolean,alt_valid:boolean)=>navWorld({ns:0,value:{deviceType:"fixed-wing",$topics:{
    "/fmu/out/home_position":{valid_hpos:true,lat:33,lon:120,alt:321,valid_alt},
    "/fmu/out/vehicle_global_position":{lat:33,lon:120,alt:355,alt_valid},
  }}},[]);
  assert.deepEqual(flight(true,true)?.center,[0,0,34]);
  assert.equal(flight(false,true),undefined);
  assert.equal(flight(true,false),undefined);
});

test("the metric gimbal lens, optical axis and frustum share the map calibration and explicit ground model",()=>{
  const data=row("gust-flight",15);
  const view=footprint(data.value)!;
  const w=navWorld(data,[])!;
  const camera=w.layers.sensors!.find(s=>s.id==="nav:camera")!;
  const lens=camera.spheres![0].pose!.position;
  near(lens.x,w.center[0]+view.origin[1]);
  near(lens.y,w.center[1]+view.origin[0]);
  near(lens.z,w.center[2]-view.origin[2]);
  const patch=camera.triangles![1].points!;
  for(const [i,index] of [0,1,2,4].entries()){
    near(patch[index].x,w.center[0]+view.points![i][0]);
    near(patch[index].y,w.center[1]+view.points![i][1]);
    near(patch[index].z,0);
  }
  const sensor=(fields:Signals)=>world("gust-flight",15,fields).layers.sensors!.find(s=>s.id==="nav:camera");
  for(const missing of [{camera:null},{heading_deg:null},{pitch_deg:null},{gimbal_yaw_deg:NaN}]) assert.equal(sensor(missing),undefined);
  for(const noPlane of [{ground_plane_m:undefined},{gimbal_pitch_deg:0}])assert.equal(sensor(noPlane)?.triangles?.length,1);
});

test("survey beams use transducer depth and measured bins, missing depth and expired AIS remain absent",()=>{
  const sensors=world("shoal",15).layers.sensors![0];
  const echo=sensors.triangles![0].points!;
  assert.equal(echo.length,9*3);
  near(echo[0].z,-.09);
  near(sensors.spheres![0].pose!.position.z,-1.89);
  near(echo[4*3+1].z,-1.89,.16);
  for(const invalid of [{depth_valid:false},{depth_m:-1},{transducer_depth_m:undefined},{depth_ref:"keel"}]) {
    assert.equal(world("shoal",15,invalid).layers.sensors,undefined);
  }
  assert.equal(world("shoal",15,{bin_m:NaN}).layers.sensors![0].triangles,undefined);
  assert.equal(world("harbor-ais",4).layers.targets,undefined);
  const ships=world("harbor-ais",15).layers.targets!;
  assert.deepEqual(ships.map(s=>s.id),["nav:ais:000000021","nav:ais:000000034"]);
  assert.ok(ships.every(s=>s.cubes?.length && s.arrows?.length));
  assert.deepEqual(world("harbor-ais",25).layers.targets!.map(s=>s.id),["nav:ais:000000034"]);
  const own=sample("harbor-ais",15);
  const target={...own,mmsi:"123456789",age_s:0,cog_deg:115,heading_deg:undefined,length_m:5,beam_m:2};
  const unknown=world("harbor-ais",15,{targets:[target]}).layers.targets![0];
  assert.equal(unknown.cubes,undefined);
  assert.equal(unknown.arrows?.length,1);
});
