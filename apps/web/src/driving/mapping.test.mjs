import test from "node:test";
import assert from "node:assert/strict";
import { candidates, decodeApollo, fieldNames, mapDriving, validateProfile } from "./mapping.ts";

const control = {id:0, topic:"/vehicle/status/control_mode", schemaName:"autoware_vehicle_msgs/msg/ControlModeReport", encoding:"cdr"};
const operation = {id:1, topic:"/api/operation_mode/state", schemaName:"autoware_adapi_v1_msgs/msg/OperationModeState", encoding:"cdr"};
const apollo = {id:2, topic:"/apollo/canbus/chassis", schemaName:"apollo.canbus.Chassis", encoding:"protobuf"};
const custom = {id:3, topic:"/vendor/body", schemaName:"OEM", encoding:"json"};
const adas = {id:4, topic:"/vehicle/adas", schemaName:"traxis.demo.DrivingState", encoding:"json"};
const row = (channel, value) => ({channel, value, ns:42n});
const profile = (...rules) => validateProfile({name:"p",rules});
const rule = {topic:custom.topic, field:"control_mode", path:"payload.channels.0.mode", values:{"0":"MANUAL","4":"ASSISTED"}};

test("schemas disambiguate the same enum, with availability kept separate from authority", () => {
  assert.deepEqual(mapDriving([row(control, {mode:4})]), {control_mode:"MANUAL", lateral:"HUMAN", longitudinal:"HUMAN"});
  assert.deepEqual(mapDriving([row(apollo, {driving_mode:4, gear_location:2})]), {control_mode:"EMERGENCY", gear:"R"});
  assert.deepEqual(mapDriving([row(operation, {mode:4, is_autonomous_mode_available:true})]), {operation_mode:"REMOTE"});
  assert.deepEqual(mapDriving([row(operation, {mode:2, is_autoware_control_enabled:true, is_in_transition:true}),
    row(control, {mode:3})]), {control_mode:"SPEED_ONLY", longitudinal:"SYSTEM", operation_mode:"AUTONOMOUS",control_enabled:true,in_transition:true});
  assert.deepEqual(mapDriving([row(control, {mode:2})]), {control_mode:"STEER_ONLY", lateral:"SYSTEM"});
  assert.deepEqual(mapDriving([row({...control, schemaName:"autoware_auto_vehicle_msgs/ControlModeReport"},
    {mode:"AUTONOMOUS_STEER_ONLY"})]), {control_mode:"STEER_ONLY", lateral:"SYSTEM"});
  assert.deepEqual(mapDriving([row(apollo, {drivingMode:"COMPLETE_AUTO_DRIVE", gearLocation:"GEAR_DRIVE"})]),
    {control_mode:"AUTONOMOUS", lateral:"SYSTEM", longitudinal:"SYSTEM", gear:"D"});
  assert.deepEqual(mapDriving([row(apollo,{error_code:3})]),{fault_code:"3",reason:"MANUAL_INTERVENTION"});
  assert.deepEqual(mapDriving([row(control, {mode:254})]), {control_mode:"254"});
  assert.deepEqual(mapDriving([row(control, {mode:0})]), {control_mode:"NO_COMMAND"});
  assert.deepEqual(mapDriving([row(apollo, {})]), {});
});

test("untyped, private and legacy signals stay separate; no APA inference from gear or readiness", () => {
  assert.deepEqual(mapDriving([row({...control,schemaName:undefined}, {mode:4})]), {});
  assert.deepEqual(mapDriving([row(custom, {mode:4, driving_mode:4, gear:"R", speed:0, apa_available:true})]),
    {control_mode:"4", gear:"R"});
  assert.deepEqual(mapDriving([row(custom, {data:{apa_state:"searching",target_slot_id:0,remaining_distance:0},
    control_mode:"MANUAL", functions:{APA:"READY",AEB:"STANDBY"}, takeover_request:false})]),
    {phase:"SEARCHING",target_slot_id:"0",remaining_distance:0,control_mode:"MANUAL", lateral:"HUMAN",longitudinal:"HUMAN",
      functions:{APA:"READY",AEB:"STANDBY"},takeover_request:false});
  assert.deepEqual(mapDriving([row({...adas,schemaName:"traxis.demo.Assist"},
    {control_mode:"Assist",acc:"Follow",lka:"Hold",aeb:"Braking"})]),
    {control_mode:"ASSISTED",functions:{ACC:"ACTIVE",LKA:"ACTIVE",AEB:"ACTIVE"}});
  assert.deepEqual(mapDriving([row({...adas,schemaName:"traxis.demo.Assist"},
    {control_mode:"人工",acc:"待机",lka:"待机",aeb:"制动"})]),
    {control_mode:"MANUAL",lateral:"HUMAN",longitudinal:"HUMAN",functions:{ACC:"STANDBY",LKA:"STANDBY",AEB:"ACTIVE"}});
  assert.deepEqual(mapDriving([row(custom, {phase:"Unknown vendor code", functions:{ACC:6},aeb_state:"active"})]),
    {phase:"Unknown vendor code",functions:{ACC:"6",AEB:"ACTIVE"}});
});

test("DBC field names and JSON aliases share detection without assigning unknown enum numbers",()=>{
  const dbc={...custom,topic:"/can0/dbc/Adas_512",schemaName:"dbc.Adas",paths:["DrivingMode","AEBState"]};
  assert.deepEqual(candidates([dbc]),[dbc]);
  assert.deepEqual(mapDriving([row(dbc,{DrivingMode:4,AEBState:1,TakeoverRequest:0})]),
    {control_mode:"4",functions:{AEB:"1"},takeover_request:false});
  const json={...custom,paths:["data.parkingState"]};
  assert.deepEqual(candidates([json]),[json]);
  assert.deepEqual(mapDriving([row(json,{data:{parkingState:"parking_in",targetSlotId:"s",remainingDistance:32}})]),
    {phase:"PARKING_IN",target_slot_id:"s",remaining_distance:32});
});

test("topic detection isolates fleets, conflicts and unavailable mapped channels", () => {
  assert.deepEqual(candidates([control,operation,custom]), [control,operation]);
  assert.deepEqual(candidates([custom, {...custom, topic:"/parking/apa_status"}]).length, 1);
  assert.deepEqual(candidates([{...custom,paths:["data.active_function"]}]).length,1);
  assert.deepEqual(candidates([{...custom,paths:["mode","gear","speed"]}]),[]);
  const other={...control, id:9, topic:"/fleet/b"+control.topic};
  assert.deepEqual(candidates([control,other]), []);
  assert.deepEqual(candidates([control,{...control,id:8}]), []);
  const switched={...control,id:8,schemaName:"OEM"};
  assert.deepEqual(candidates([control,switched],profile({...rule,topic:control.topic,schema:"OEM"})),[switched]);
  assert.deepEqual(candidates([other,custom,custom],profile(rule)),[other]);
  assert.deepEqual(candidates([control,other],profile({...rule,topic:other.topic})),[other]);
  assert.deepEqual(mapDriving([row(control,{mode:1}),row(apollo,{driving_mode:0})]),{});
  assert.deepEqual(mapDriving([row(adas,{functions:{ACC:"ACTIVE",AEB:"OFF"}}),row(custom,{acc_state:"FAULT"})]),
    {functions:{AEB:"OFF"}});
  assert.deepEqual(mapDriving([],profile(rule)),{});
  assert.deepEqual(mapDriving([row(control,{mode:1})],profile(rule)),{});
});

test("explicit topic + nested array paths, enum maps, overrides and schema pinning round-trip", () => {
  const p=profile({...rule,schema:"OEM",encoding:"json"},
    {field:"functions.APA", topic:custom.topic,path:"state",values:{"0":"OFF","1":"ACTIVE"}},
    {field:"takeover_request",topic:custom.topic,path:"intervention",values:{"2":"false","3":"true"}},
    {field:"phase",topic:custom.topic,path:"step",values:{"5":"PARKING_IN"}});
  const saved=validateProfile(JSON.parse(JSON.stringify(p)));
  const v = {payload:{channels:[{mode:4}]},state:0,intervention:2,step:5};
  const reports = [row(adas,{gear:"D", control_mode:"AUTONOMOUS", functions:{APA:"ACTIVE",NOA:"READY"}})];
  assert.deepEqual(mapDriving([...reports,row(custom,v)],saved),
    {control_mode:"ASSISTED", gear:"D", takeover_request:false, phase:"PARKING_IN", functions:{APA:"OFF",NOA:"READY"}});
  const changed = {...custom, id:42, schemaName:"OEMv2"};
  assert.equal(mapDriving([row(changed,v)],p).control_mode,undefined);
  assert.equal(mapDriving([row({...custom,id:99},v)],p).control_mode,"ASSISTED");
  assert.equal(mapDriving([row(custom,v),row(custom,v)],p).control_mode,undefined);
  assert.equal(mapDriving([row(custom,{step:91})],p).phase,"91");
  assert.equal(mapDriving([row(custom,{intervention:3})],p).takeover_request,true);
  assert.equal(mapDriving([row(custom,{intervention:8})],p).takeover_request,undefined);
  assert.deepEqual(mapDriving([row(custom,{state:{AEB:"active"}})],profile({field:"functions",topic:custom.topic,path:"state"})),
    {functions:{AEB:"ACTIVE"}});
});

test("scene data requires known ego frame or an explicit binding; malformed channels stay absent", () => {
  const corners = [{x:0,y:0},{x:2,y:0},{x:2,y:4},{x:0,y:4}];
  const scene = {slots:[{id:"A",corners,available:false}], uss:[0,1,2],planned:corners,obstacles:[corners[1]]};
  const state = {control_mode:"AUTONOMOUS", lateral:"SYSTEM",longitudinal:"SYSTEM", scene, progress:0,maneuvers:0};
  assert.deepEqual(mapDriving([row(adas,state)]),state);
  assert.equal(mapDriving([row(custom,state)]).scene,undefined);
  assert.deepEqual(mapDriving([row(custom,{local:scene})],profile({field:"scene",topic:custom.topic,path:"local"})),{scene});
  const malformed = {slots:[...scene.slots,...scene.slots],uss:[1,NaN,3],planned:[{x:1}],obstacles:Array(5000).fill(corners[0])};
  assert.deepEqual(mapDriving([row(adas,{progress:101, maneuvers:1.5,remaining_distance:-1,scene:malformed})]),{});
});

test("untrusted profiles reject unsafe paths, duplicate fields, invalid lists and over-budget values", () => {
  assert.equal(new Set(fieldNames).size,fieldNames.length);
  assert.deepEqual(profile(),{name:"p",rules:[]});
  for(const raw of [null, false, {}, [], {name:" ",rules:[]}, {name:"p",rules:"bad"}, {name:"p",rules:[],extra:0},
    JSON.parse('{"name":"p","rules":[],"__proto__":{}}')]) assert.throws(()=>validateProfile(raw));
  for(const patch of [{topic:" "}, {path:"a..b"}, {path:"a.constructor.name"}, {path:"__proto__.x"}, {path:"a.prototype"},
    {path:"a.".repeat(32)+"b"},{field:"functions.__proto__"},{field:"vendor_mode"}, {values:[]}, {values:{"0":false}},
    {values:JSON.parse('{"__proto__":"x"}')},{values:{constructor:"x"}},{values:{"0":"x".repeat(300)}},
    {values:Object.fromEntries(Array.from({length:129},(_,i)=>[i,"A"]))},{encoding:null}]) {
    assert.throws(()=>profile({...rule,...patch}));
  }
  assert.throws(()=>profile(rule,rule));
  assert.throws(()=>profile({topic:"/x",path:"a",field:"functions"},{topic:"/x",path:"b",field:"functions.APA"}));
  const malformed = JSON.parse('{"functions":{"__proto__":"ACTIVE","constructor":"ACTIVE"},"toString":"MANUAL"}');
  assert.deepEqual(mapDriving([row(adas,malformed)]),{});
});

test("Chassis wire fallback decodes only explicit enum fields and rejects corrupt records", () => {
  const bytes=Uint8Array.from([0x28,0x01,0x31,0,0,0,0,0,0,0,0,0x3d,0,0,0,0,0x42,2,8,0,
    0xa8,1,4,0xb0,1,3,0xb8,1,2]);
  assert.deepEqual(decodeApollo(bytes), {driving_mode:4,error_code:3,gear_location:2});
  assert.equal(mapDriving([row(apollo,decodeApollo(bytes))]).control_mode,"EMERGENCY");
  assert.deepEqual(decodeApollo(Uint8Array.of(0x28,0)),{});
  assert.deepEqual(decodeApollo(Uint8Array.of(0xa8,1,0)),{driving_mode:0});
  for(const raw of [[],[0],[0xa8,1],[0xa8,1,1,0x42,4,0],[0xad,1,0,0,0,0],[0x42,255],[0x1d,0],[0xa8,1,...Array(10).fill(0x81)]]) {
    assert.equal(decodeApollo(Uint8Array.from(raw)),undefined);
  }
});
