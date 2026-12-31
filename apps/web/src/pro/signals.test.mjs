import test from "node:test";
import assert from "node:assert/strict";
import {demoId,demoIds,demoInner,demos} from "../telemetry/projects.ts";
import {createTelemetrySource} from "../telemetry/source.ts";
import {proLabels,proIds} from "./catalog.ts";
import {channelsFor,devices,heartbeat,scope,memberRows,merge,motors,pick} from "./signals.ts";
import {moments as ground} from "./robot/samples.ts";
import {moments as waterAir} from "./nav/samples.ts";

const channel=(id,topic,paths=[],schemaName="Custom.State")=>({id,topic,encoding:"json",paths,schemaName});
const ch=channel(0,"/a/vehicle/status",["speed_kph","steering_deg"]);
const peer=channel(1,"/b/vehicle/status",ch.paths);
const wheels=channel(2,"/a/vehicle/wheels",["wheel_speed_kph"]);
const cockpit={type:"demoCockpit",bindId:null};
test("device scope is isolated by fleet prefix and does not break channel zero",()=>{
  assert.equal(scope(channel(8,"/fleet/a/fmu/out/vehicle_status")),"/fleet/a");
  assert.equal(scope(channel(9,"/fleet/b/fmu/out/vehicle_status")),"/fleet/b");
  const source=[peer,ch,wheels];
  assert.deepEqual(channelsFor(cockpit,source),[]);
  assert.deepEqual(channelsFor({...cockpit,bindId:0},source),[ch,wheels]);
  assert.deepEqual(channelsFor({...cockpit,settings:{device:"/b"}},source),[peer]);
  assert.deepEqual(channelsFor({...cockpit,bindId:0,settings:{singleTopic:true}},source),[ch]);
  assert.deepEqual(channelsFor({...cockpit,bindId:99},source),[]);
  assert.deepEqual(channelsFor({...cockpit,settings:{unbound:true}},source),[]);
  assert.equal(devices([channel(3,"/gps/fix",["lat","lon"]),channel(4,"/imu")])[0].profile,"");
  assert.equal(devices([channel(3,"/r/left/tool_pose"),channel(4,"/r/right/tool_pose"),channel(5,"/r/joint_states")])[0].profile,"bimanual");
  assert.equal(devices([channel(1,"/a/foot",["foot_force"])])[0].profile,"legs");
  const feet=Array.from({length:6},(_,i)=>({id:String(i)}));
  assert.equal(devices([channel(1,"/a/foot",["feet"])],()=>({feet}))[0].profile,"hexapod");
});
test("vehicle declaration distinguishes MAVLink ground stations and submersibles",()=>{
  for(const [type,want] of [[6,""],[1,"fixed-wing"],[2,"quad-flight"],[11,"usv"],[12,"underwater"],[13,"flight"]]){
    assert.equal(heartbeat({type,autopilot:3}),want);
    assert.equal(heartbeat({type,autopilot:8}),"");
  }
  assert.equal(heartbeat({type:2}),"");
  const source=[channel(0,"/sys_1/mavlink/HEARTBEAT",[],"mavlink.HEARTBEAT")];
  assert.equal(devices(source,()=>({type:2,autopilot:3}))[0].profile,"quad-flight");
});
test("conflicting device declarations do not auto-select a profile",()=>{
  const quadruped=channel(0,"/fleet/robot/state",[],"traxis.pro.quadruped");
  const humanoid=channel(1,"/fleet/robot/other",[],"traxis.pro.biped");
  const conflicting=devices([quadruped,humanoid])[0];
  assert.equal(conflicting.conflict,true);
  assert.equal(conflicting.profile,"");
  assert.deepEqual(conflicting.types,[]);
  assert.equal(devices([quadruped,{...humanoid,schemaName:"traxis.pro.quad-load"}])[0].profile,"quadruped");
});
test("an exported custom remap retains the original channel, invalidates a changed schema and resolves collisions",()=>{
  const first={channel:ch,ns:11,value:{speed_kph:0,vehicle:{vel:[3,4]}}};
  const other={channel:wheels,ns:9,value:{speed_kph:90}};
  const settings=JSON.parse(JSON.stringify({mapping:{speed_kph:{topic:ch.topic,schema:ch.schemaName,encoding:"json",
    path:"vehicle.vel.1",scale:3.6,offset:-1}}}));
  const got=merge([first,other],settings,null);
  assert.equal(got.speed_kph,13.4);
  assert.equal(got.$topics[ch.topic].speed_kph,0);
  assert.equal(got.$times[wheels.topic],9);
  assert.deepEqual(got.$mapped,["speed_kph"]);
  assert.deepEqual(got.$conflicts,[]);
  assert.deepEqual(merge([other,first],{},null).$conflicts,["speed_kph"]);
  assert.equal(merge([first,other],{},0).speed_kph,0);
  assert.equal(merge([{...first,channel:{...ch,schemaName:"v2"}},other],settings,null).speed_kph,undefined);
  assert.equal(merge([first,first,first],settings,null).$topics[ch.topic],undefined);
  assert.equal(pick({},"constructor.name"),undefined);
  assert.equal(motors({name:["R","L"],velocity:[3],effort:[4,0]})[1].effort,0);
});
test("fourteen 30 s projects have two valid layouts, three independent annotated times, indexed data and no URL interception",async()=>{
  const expected={...ground,...waterAir};
  const hardware={"quad-load":"quadruped","gust-flight":"quad-flight",shoal:"usv"};
  const control={
    quadruped:"proR1",hexapod:"proR1",biped:"proR1","quad-load":"proR1",
    tracked:"proR5","wheel-leg":"proR5",bimanual:"proR6","mobile-pick":"proR8",
    "quad-flight":"proC3","fixed-wing":"proC3","gust-flight":"proC3",
    usv:"proM2","harbor-ais":"proM2",shoal:"proM2",
  };
  assert.equal(demoIds.length,28);
  assert.equal(new Set(demoIds).size,28);
  assert.deepEqual(proIds,Object.keys(expected));
  assert.equal(Object.keys(proLabels).length,21);
  for(const id of proIds){
    const url="/samples/"+id;
    assert.equal(demoId(url),id);
    assert.equal(demoId("https://external.invalid"+url),undefined);
    const ds=await createTelemetrySource(url,new AbortController().signal);
    const channels=JSON.parse(ds.channels_json());
    const primary=channels.find(c=>c.topic==="/"+id+"/state");
    assert.deepEqual(channels.filter(c=>c.recommendedPanel==="scene3d"),[primary],id);
    assert.equal(primary.count,id in ground?3001:601);
    assert.equal(devices(channels)[0].profile,hardware[id]??id);
    assert.equal(ds.info.endNs,30e9);
    assert.deepEqual(demos[id].moments.map(([s])=>s),expected[id]);
    for(const seconds of [...expected[id],expected[id][0]]){
      const ns=Math.round(seconds*1e9);
      assert.equal(ds.latest_log_time(primary.id,ns),ns);
      assert.equal(ds.decodedAt(primary.id,ns).deviceType,hardware[id]??id);
    }
    assert.equal(demos[id].layouts.length,2);
    for(const index of [0,1]){
      const {windows}=demoInner(id,index,channels);
      assert.equal(windows.scene3d.bindId,primary.id);
      assert.equal(windows[control[id]].bindId,primary.id);
      if(control[id]==="proC3") assert.equal(windows.proA1.bindId,primary.id);
      for (const mode of [true,"side"]) {
        const compact=demoInner(id,index,channels,mode);
        assert.deepEqual(compact.windows,windows);
        const [scene,tabs]=compact.tree.children;
        assert.equal(scene,"scene3d",id+" compact layout "+index);
        assert.equal(tabs.tabs[tabs.activeTabIndex],control[id],id+" first instrument "+index);
      }
      for(const panel of Object.values(windows)){
        assert.ok(channels.some(c=>c.id===panel.bindId),id+" "+panel.type);
        if(panel.type.startsWith("pro"))assert.deepEqual(channelsFor(panel,channels),[primary]);
        if(panel.type==="plot"){
          assert.equal(panel.settings.series.length,2);
          for (const line of panel.settings.series) {
            assert.equal(line.channelId,primary.id);
            assert.ok(primary.paths.includes(line.path),line.path);
            const data=JSON.parse(ds.numeric_series(line.channelId,0,30e9,line.path,""));
            assert.equal(data.count,primary.count);
            assert.ok(data.max>data.min);
          }
        }
      }
    }
    if(id==="quadruped"){
      assert.ok(primary.paths.includes("feet.3.forceN"));
      const state=ds.channelIdOf("/quadruped/joint_states");
      assert.equal(ds.decodedAt(state,12.08e9).name.length,8);
    }
  }
  const ctl=new AbortController();
  const building=createTelemetrySource("/samples/quadruped",ctl.signal);
  ctl.abort();
  await assert.rejects(building,{name:"AbortError"});
});

import {comparison,comparedTime} from "./replay.ts";
test("secondary recordings follow the comparison offset, fail closed on collisions and retain their own channel IDs",()=>{
  const descriptor={topic:ch.topic,schemaName:ch.schemaName,encoding:"json"};
  const version={label:"source-B",channels:[{...ch,id:171}],offsetMs:80};
  const panel={...cockpit,settings:{reviewSource:"source-B",reviewTopic:descriptor}};
  const select=versions=>comparison(versions,panel,[ch]);
  const {win,delta}=select([version]);
  assert.equal(win.bindId,171);
  assert.equal(comparedTime(12.08e9,delta,0,30e9),12e9);
  assert.equal(comparedTime(.07e9,delta,0,30e9),undefined);
  assert.equal(comparedTime(30.09e9,delta,0,30e9),undefined);
  for(const list of [[],[version,version],[{...version,channels:[peer]}]]){
    const result=select(list);
    assert.equal(result.win.settings.unbound,true);
    assert.equal(result.win.bindId,null);
    assert.deepEqual(channelsFor(result.win,result.channels),[]);
  }
});

import {windowEvents} from "./events.ts";
import {sample as generate} from "./robot/samples.ts";
test("observed contacts never bridge a gap, and manual part assignments preserve raw samples",()=>{
  const values=Array.from({length:25},(_,i)=>({t:(1190+i)/100,data:generate("quadruped",(1190+i)/100)}));
  assert.equal(windowEvents(values).find(v=>v.part==="RR").t,12.08);
  assert.equal(windowEvents([values[16],{t:12.07,data:{}},values[18]]).length,0);
  const entry={channel:ch,ns:0,value:{foot_force:[7,0,6,9]}};
  const manual=merge([entry],{partNames:"0=RR\n1=RL\n2=FR\n3=FL"},0);
  assert.deepEqual(manual.foot_ids,["RR","RL","FR","FL"]);
  assert.equal(manual.$topics[ch.topic].foot_ids,undefined);
  assert.equal(merge([entry],{partNames:"0=FL\n1=FL"},0).foot_ids,undefined);
});

test("stable per-device subsetting of mixed messages, including remapping, missing and repeated IDs",()=>{
  const primary=channel(0,"/fleet/vehicle/state",["fleet.devices.0.motor.rpm"]);
  const deviceMember={topic:primary.topic,schema:primary.schemaName,encoding:primary.encoding,
    arrayPath:"fleet.devices",idPath:"device.id",id:"42"};
  const settings={deviceMember,mapping:{rpm:{...deviceMember,path:"motor.rpm",scale:2}}};
  assert.deepEqual(channelsFor({...cockpit,bindId:0,settings},[primary,ch,peer]),[primary]);
  assert.deepEqual(channelsFor({...cockpit,bindId:null,settings},[primary]),[]);
  const a={device:{id:42},motor:{rpm:11}},b={device:{id:0},motor:{rpm:33}};
  const select=(devices,config=deviceMember,id=0)=>memberRows([{channel:primary,ns:2000,value:{fleet:{devices}}}],config,id);
  assert.equal(merge(select([a,b]),settings,0).rpm,22);
  assert.equal(merge(select([b,a]),settings,0).rpm,22);
  assert.equal(select([a,b],{...deviceMember,id:"0"})[0].value,b);
  assert.equal(select([a,b])[0].ns,2000);
  assert.deepEqual(select([a,b,a]),[]);
  assert.deepEqual(select([a,b,{device:{id:"42"}}]),[]);
  assert.deepEqual(select([b]),[]);
  assert.deepEqual(select([a],{...deviceMember,schema:"other"}),[]);
  assert.deepEqual(select([a],{...deviceMember,topic:peer.topic}),[]);
  assert.deepEqual(select([a],deviceMember,1),[]);
  assert.deepEqual(select([a],{...deviceMember,idPath:"__proto__.id"}),[]);
  assert.equal(a.motor.rpm,11);
});
