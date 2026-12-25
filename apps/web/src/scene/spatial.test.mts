import {test} from "node:test";
import assert from "node:assert/strict";
import {SpatialHistory,spatialOptions,standardPosition,worldCamera,bodyScale,type SpatialWorld} from "./spatial.ts";
import {flightShape} from "./flightPose.ts";
import type {Channel} from "../review";

test("bounded playback history reuses overlapping ticks, replays a seek and rejects future or disconnected data",()=>{
  const cache=new SpatialHistory<{ns:number}>();
  let reads=0;
  const read=(ns:number)=>{reads++;return {ns};};
  const first=cache.past(30e9,read);
  assert.equal(first.length,300);
  assert.equal(first.at(-1)?.ns,0);
  assert.ok(first.every((r,i)=>r.ns===30e9-(i+1)*100e6));
  cache.past(30.05e9,read);
  assert.equal(reads,301);
  assert.deepEqual(cache.past(30e9,read),first);
  assert.equal(cache.past(0,read).length,0);
  assert.equal(cache.past(1e9,at=>({ns:at+1})).length,0);
  assert.equal(cache.past(1e9,at=>({ns:at-200e6})).length,0);
  assert.equal(cache.past(1e9,at=>at>=800e6?{ns:800e6}:undefined).length,1);
  cache.clear();
  assert.equal(cache.past(1e9,()=>undefined).length,0);
});

test("overview keeps a fixed metric target, close camera removes visual magnification, invalid settings are filtered",()=>{
  const world:SpatialWorld={kind:"air",center:[10,20,30],overview:[1,2,3],extent:50,
    heading:90,distance:40,scale:10,layers:{}};
  const view=worldCamera(world,"follow",1);
  assert.deepEqual(view.target,world.center);
  assert.ok(Math.cos(view.yaw)<0);
  assert.notEqual(view.target,world.center);
  assert.deepEqual(worldCamera(world,"overview",1).target,[1,2,3]);
  assert.ok(worldCamera(world,"overview",.5).dist>100);
  assert.ok(worldCamera(world,"detail",1).dist<view.dist);
  assert.equal(bodyScale(world,"detail"),1);
  assert.equal(bodyScale(world,"follow"),10);
  assert.deepEqual(spatialOptions({spatialView:"future",spatialLayers:["wind","trail",{}, "wind"]}),
    {view:"follow",hidden:["trail","wind"]});
});

const channel=(name:string,id:number,prefix="/sys_4"):Channel=>({
  topic:prefix+"/mavlink/"+name,id,encoding:"json",schemaName:"mavlink."+name,
});
const pos=channel("LOCAL_POSITION_NED",2),att=channel("ATTITUDE",3);
const now={ns:5e9,value:{x:3,y:7,z:-10,frame:"NED",system:4,component:1,source_clock:"boot"}};
const angles={ns:4.9e9,value:{heading_deg:90,pitch_deg:5,roll_deg:3,system:4,component:1,source_clock:"boot"}};

test("MAVLink binds only a unique matching system, component, clock and recent attitude, no synthetic geometry",()=>{
  const shape=flightShape(pos,[pos,att],now,[],()=>angles)!;
  assert.deepEqual(shape.world!.center,[7,3,10]);
  assert.equal(shape.rpy![2],0);
  assert.equal(shape.rpy![1],-5*Math.PI/180);
  assert.equal(shape.world!.layers.environment,undefined);
  assert.equal(standardPosition({...pos,topic:"/other"}),false);
  assert.equal(flightShape(pos,[pos,att],{...now,value:{...now.value,frame:"ENU"}},[],()=>angles),undefined);
  assert.equal(flightShape(pos,[pos,channel("ATTITUDE",9,"/sys_5")],now,[],()=>angles)?.rpy,undefined);
  assert.equal(flightShape(pos,[pos,att,att],now,[],()=>angles)?.rpy,undefined);
  for(const a of [{...angles,ns:6e9},{...angles,ns:4e9},
      ...[{system:5},{component:2},{source_clock:"adjacent"},{heading_deg:NaN}].map(v=>({...angles,value:{...angles.value,...v}}))]){
    const fix=flightShape(pos,[pos,att],now,[],()=>a)!;
    assert.equal(fix.rpy,undefined);
    assert.equal(fix.entity.arrows?.length,0);
    assert.equal(fix.entity.spheres?.length,1);
  }
});

test("global positions require a matching home and relative height, never join a track across a home reset",()=>{
  const global=channel("GLOBAL_POSITION_INT",5),home=channel("HOME_POSITION",6);
  const fix={...now,value:{...now.value,lat:42,lon:10,relative_alt_m:4}};
  const ref={ns:4.95e9,value:{...now.value,home:{lat:42,lon:10}}};
  assert.equal(flightShape(global,[global],fix,[],()=>ref),undefined);
  assert.equal(flightShape(global,[global,home],{...fix,value:{...fix.value,relative_alt_m:null}},[],()=>ref),undefined);
  const shape=flightShape(global,[global,home],fix,[{...fix,ns:4.9e9}],()=>ref)!;
  assert.deepEqual(shape.world!.center,[0,0,4]);
  assert.equal(shape.world!.layers.trail!.length,0);
});

test("PX4 local position needs both validity flags and restarts trails at estimator resets",()=>{
  const px={...pos,topic:"/px4/fmu/out/vehicle_local_position",schemaName:"ulog.vehicle_local_position"};
  const pose={ns:1e9,value:{x:-5,y:10,z:4,xy_valid:true,z_valid:true,xy_reset_counter:1}};
  const old={ns:950e6,value:{...pose.value,x:-6}};
  const broken={ns:900e6,value:{...pose.value,x:18,xy_reset_counter:0}};
  const result=flightShape(px,[px],pose,[old,broken],()=>undefined)!;
  assert.deepEqual(result.world!.center,[10,-5,-4]);
  assert.equal(result.world!.layers.trail![0].lines![0].points?.length,2);
  assert.equal(flightShape(px,[px],{...pose,value:{...pose.value,z_valid:false}},[],()=>undefined),undefined);
});
