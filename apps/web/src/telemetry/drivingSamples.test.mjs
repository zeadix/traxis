import test from "node:test";
import assert from "node:assert/strict";
import {createTelemetrySource} from "./source.ts";
import {demoId, demoInner, demos, drivingIds, initialSeconds, supportsInstrument} from "./projects.ts";
import {candidates, mapDriving} from "../driving/mapping.ts";
import {isDriving} from "../driving/catalog.ts";
import {roadShape} from "../scene/roadWorld.ts";
import {worldCamera} from "../scene/spatial.ts";
import {analysisView} from "../showcase/analysis.ts";
import {channelsFor} from "../pro/signals.ts";
import {carWheelbase} from "./model.ts";

const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+" ≠ "+b);
async function open(id){
  const ds=await createTelemetrySource("/samples/"+id,new AbortController().signal);
  const channels=JSON.parse(ds.channels_json());
  const read=(topic,t)=>ds.decodedAt(ds.channelIdOf(topic),Math.round(t*1e9));
  const report=t=>read("/vehicle/adas",t);
  const pose=t=>read("/"+id+"/state",t);
  const shape=t=>roadShape({value:pose(t),ns:t*1e9},[],"");
  return {ds,channels,report,pose,shape,read};
}

test("five generator IDs bind two complete layouts, three seek points and an unambiguous ADAS source",async()=>{
  assert.deepEqual(drivingIds,["apa","havp","highway-noa","urban-noa","takeover"]);
  const shown=new Set();
  for(const id of drivingIds) {
    const {ds,channels,report,pose,shape,read}=await open(id);
    assert.equal(demoId("/samples/"+id),id);
    assert.equal(demoId("https://other.test/samples/"+id),undefined);
    assert.equal(ds.info.endNs,30e9);
    const [scene]=channels.filter(c=>c.recommendedPanel==="scene3d");
    assert.equal(scene.topic,"/"+id+"/state");
    const pool=candidates(channels);
    assert.deepEqual(pool.map(c=>c.topic),["/vehicle/adas"]);
    assert.equal(pool[0].count,301);
    assert.equal(scene.count,601);
    const vehicle=channels.find(c=>c.topic==="/vehicle/state");
    assert.equal(vehicle.count,601);
    assert.equal(supportsInstrument(id,"demoCockpit"),false,"use recorded vehicle signals, never the generic tmModel");
    assert.equal(demos[id].layouts.length,2);
    const primary=demoInner(id,0,channels);
    assert.deepEqual(analysisView(id,channels,primary),demoInner(id,1,channels));
    assert.equal(analysisView(id,[scene],primary),undefined);
    for(const index of [0,1]){
      for(const compact of [false,true,"side"]){
        const {tree,windows}=demoInner(id,index,channels,compact);
        assert.equal(windows.scene3d.bindId,scene.id);
        assert.deepEqual(windows.scene3d.settings.sceneChannels,[scene.id]);
        assert.equal(windows.driveMode.type,"driveMode");
        assert.equal(windows.demoCockpit.bindId,vehicle.id);
        assert.equal(windows.demoCockpit.settings.steeringFocus,true);
        assert.deepEqual(channelsFor(windows.demoCockpit,channels),[vehicle]);
        if(compact){
          assert.equal(tree.children[0],"scene3d");
          assert.deepEqual(tree.children[1].tabs.slice(0,2),["demoCockpit","driveMode"]);
          assert.equal(tree.children[1].activeTabIndex,0);
        }else{
          const right=tree.children[1];
          assert.equal(right.direction,"column");
          assert.deepEqual(right.children,["driveMode","demoCockpit"]);
        }
        for(const panel of Object.values(windows)){
          if(isDriving(panel.type)){
            if(index===0)shown.add(panel.type);
            assert.equal(panel.bindId,null);
          }else if(panel.type==="plot"){
            for(const {path,channelId} of panel.settings.series){
              assert.equal(channelId,scene.id);
              assert.equal(JSON.parse(ds.numeric_series(channelId,0,30e9,path,"")).count,601);
            }
          }else assert.ok(["scene3d","demoCockpit"].includes(panel.type));
        }
      }
    }
    const times=demos[id].moments.map(([at])=>at);
    assert.equal(new Set(times).size,3);
    assert.equal(initialSeconds(id,null),times[1]);
    for(const t of [...times,30,0,times[1]]){
      const ns=t*1e9;
      const raw=report(t);
      assert.deepEqual(mapDriving([{channel:pool[0],value:raw,ns}]),raw);
      assert.equal(ds.latest_log_time(pool[0].id,ns),ns);
      const vehicle=read("/vehicle/state",t);
      assert.equal(vehicle.gear,raw.gear);
      near(vehicle.speed_kph,Math.abs(pose(t).speed_mps)*3.6);
      near(vehicle.brake_pct,pose(t).brake_pct);
      const frame=shape(t);
      assert.ok(frame.entity.cubes.length && frame.world.layers.environment.length);
    }
  }
  assert.deepEqual([...shown].sort(),["driveEvents","driveFunctions","driveMode","driveParking","driveTimeline"]);
});

test("all five steering wheels use the same 20 Hz front axle angle as the 3D car, including stops and backward seeks",async()=>{
  for(const id of drivingIds) {
    const {ds,pose,read}=await open(id);
    const vehicle=t=>read("/vehicle/state",t);
    const samples=JSON.parse(ds.numeric_series(ds.channelIdOf("/vehicle/state"),0,30e9,"steering_deg",""));
    assert.equal(samples.count,601);
    assert.ok(samples.max-samples.min>5,id+" must include a steering maneuver");
    for(let i=600;i>=0;i--){
      const t=i/20, signal=vehicle(t);
      near(signal.tire_angle_rad,pose(t).tire_rad);
      near(signal.steering_deg,signal.tire_angle_rad*14.8*180/Math.PI);
      near(signal.steering_deg,samples.values[i]);
      if(i)assert.ok(Math.abs(signal.steering_deg-samples.values[i-1])<30,id+" wheel jumped at "+t);
    }
    if(id==="apa" || id==="havp"){
      assert.ok(vehicle(22).steering_deg < -360);
      near(vehicle(25).steering_deg,0);
      if(id==="apa"){
        near(vehicle(17.5).speed_kph,0);
        near(vehicle(17.5).steering_deg,vehicle(16).steering_deg);
      }
    }else if(id==="takeover")assert.ok(vehicle(16).steering_deg < -10);
    else if(id==="highway-noa"){
      assert.ok(vehicle(9).steering_deg > 0);
      assert.ok(vehicle(12).steering_deg < 0);
    }
  }
});

test("the parking overlay and 3D world share metric plans, pauses and final bay B23",async()=>{
  for(const id of ["apa","havp"]){
    const {report,pose,shape}=await open(id);
    assert.equal(report(1).control_mode,"MANUAL");
    assert.equal(report(1).active_function,undefined);
    if(id==="apa"){
      assert.equal(report(9).phase,"SLOT_SELECTED");
      assert.equal(report(9).control_mode,"MANUAL");
      assert.equal(report(17.5).phase,"PAUSED");
      assert.equal(report(17.5).reason,"OBSTACLE");
      assert.equal(report(19).phase,"REPLANNING");
      assert.deepEqual(pose(17).position_m,pose(20).position_m);
      assert.ok(pose(17.5).pedestrian_m);
      assert.equal(pose(19).pedestrian_m,undefined);
    }else{
      assert.equal(report(1).phase,"LOCALIZING");
      assert.equal(report(6).active_function,"HAVP");
      assert.equal(report(6).phase,"CRUISING");
      assert.ok(report(6).scene.planned.length>1);
      assert.equal(report(22).phase,"PARKING_IN");
    }
    for(let i=0;i<=300;i++){
      const t=i/10, {scene,target_slot_id:slot}=report(t);
      assert.equal(scene.slots.length,6);
      assert.equal(scene.uss.length,8);
      assert.ok(scene.uss.every(d=>d>=0 && d<=4));
      assert.equal(slot,pose(t).target_slot_id);
      assert.ok(scene.slots.some(b=>b.available && b.id==="B23"));
      const {position_m:[x,y],yaw_rad:a,planned_m:plan}=pose(t);
      assert.equal(scene.planned?.length??0,plan.length);
      if(plan.length){
        const {x:dx,y:dy}=scene.planned.at(-1);
        near(plan.at(-1)[0],x+Math.cos(a)*(dx+carWheelbase/2)-Math.sin(a)*dy);
        near(plan.at(-1)[1],y+Math.sin(a)*(dx+carWheelbase/2)+Math.cos(a)*dy);
      }
    }
    const end=report(27);
    assert.equal(end.phase,"COMPLETED");
    assert.equal(end.progress,100);
    assert.equal(end.gear,"P");
    assert.equal(end.remaining_distance,0);
    assert.equal(end.target_slot_id,"B23");
    const [x,y]=shape(27).world.center;
    near(x,6);near(y,-6);
    assert.ok(worldCamera(shape(22).world,"follow",1).pitch>.75);
    assert.deepEqual(pose(27).position_m,pose(30).position_m);
  }
});

test("road scenes expose the same lane change, AEB stop and driver intervention as the signal reports",async()=>{
  const highway=await open("highway-noa");
  assert.equal(highway.report(3).active_function,"HNOA");
  assert.equal(highway.report(10.5).functions.ALC,"ACTIVE");
  assert.equal(highway.pose(10.5).turn,"L");
  near(highway.pose(10.5).position_m[1],1.8);
  near(highway.pose(13).position_m[1],3.6);
  const urban=await open("urban-noa");
  assert.equal(urban.report(11).functions.FCW,"ACTIVE");
  assert.equal(urban.report(13).functions.AEB,"ACTIVE");
  assert.ok(urban.pose(13).pedestrian_m && urban.pose(13).brake_pct>50);
  assert.deepEqual(urban.pose(14).position_m,urban.pose(18).position_m);
  assert.equal(urban.report(18).phase,"CRUISING");
  const takeover=await open("takeover");
  assert.equal(takeover.report(13).takeover_request,true);
  assert.equal(takeover.report(16).event,"STEERING_OVERRIDE");
  assert.equal(takeover.report(16).control_mode,"MANUAL");
  assert.equal(takeover.report(16).takeover_request,false);
  assert.equal(takeover.report(19).event,"BRAKE_OVERRIDE");
  assert.ok(takeover.pose(19.5).brake_pct>0);
  assert.equal(takeover.report(20).event,undefined);
  const ctl=new AbortController();
  ctl.abort();
  await assert.rejects(createTelemetrySource("/samples/apa",ctl.signal),{name:"AbortError"});
});
