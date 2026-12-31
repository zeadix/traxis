import assert from "node:assert/strict";
import test from "node:test";
import {historyBuilder,atTime,eventExport} from "./history.ts";
import {resolve,parseEnum} from "./source.ts";
const channel={id:4,topic:"/vehicle/adas",encoding:"json",schemaName:"traxis.demo.DrivingState"};
const t=1767225600123456789n;
test("history merges only continuous reports, preserving nanoseconds and partial control",()=>{
  const h=historyBuilder(20n);
  const append=(at,value)=>h.append({ns:t+at,channel,value});
  append(0n,{control_mode:"MANUAL",takeover_request:false});
  append(5n,{control_mode:"MANUAL",takeover_request:false});
  append(6n,{control_mode:"ASSISTED",takeover_request:true,active_function:"HNOA",reason:"LANE_MARKINGS"});
  append(7n,{control_mode:"ASSISTED",takeover_request:true});
  append(10n,{control_mode:"MANUAL",event:"BRAKE_OVERRIDE"});
  append(10n,{control_mode:"MANUAL"});
  append(100n,{control_mode:"AUTONOMOUS"});
  const history=h.finish(t+130n);
  assert.deepEqual(history.events.map(e=>e.value),["ASSISTED","true","MANUAL","BRAKE_OVERRIDE"]);
  assert.equal(history.events[1].reason,"LANE_MARKINGS");
  assert.equal(history.events[1].active,"HNOA");
  const spans=history.lanes.control_mode;
  assert.deepEqual(spans.map(s=>[s.start-t,s.end-t]),[[0n,6n],[6n,10n],[10n,30n],[100n,120n]]);
  assert.equal(atTime(spans,t+6n).value,"ASSISTED");
  assert.equal(atTime(spans,t+50n),undefined);
  const first=JSON.parse(eventExport(history.events,-2))[0];
  assert.equal(first.log_time_ns,String(t+6n));
  assert.equal(first.workspace_time_ns,String(t+4n));
  assert.equal(first.prior,"MANUAL");
});
test("missing and failed messages do not fabricate disengagement or repeated braking",()=>{
  const h=historyBuilder(5n);
  for(const [i,value] of [{control_mode:"MANUAL"},null,{control_mode:"ASSISTED",functions:{APA:"STANDBY"}},
    {phase:"PAUSED",functions:{AEB:"ACTIVE",APA:"FAULT"}},{phase:"PAUSED",functions:{AEB:"ACTIVE",APA:"FAULT"}}].entries())
    h.append({ns:t+BigInt(i),value,channel});
  const r=h.finish(t+8n);
  assert.equal(r.partial,true);
  assert.deepEqual(r.events.map(e=>e.field),["phase","functions.AEB","functions.APA"]);
  assert.equal(h.append({ns:t,channel,value:{}}),false);
  assert.deepEqual(historyBuilder(100n).finish(0n).events,[]);
});
test("a multi-topic signal expires even while an independent sensor keeps reporting",()=>{
  const h=historyBuilder(10n);
  h.append({ns:0n,channel,value:{phase:"SEARCHING"}});
  for(const ns of [5n,10n,15n,20n])h.append({ns,channel:{...channel,id:5,topic:"/adas/state"},value:{control_mode:"MANUAL"}});
  const r=h.finish(25n);
  assert.equal(r.lanes.phase[0].end,10n);
  assert.equal(r.lanes.control_mode[0].end,25n);
  assert.equal(r.events.length,0);
});
test("topic pins survive ID reassignment and reject missing sources or stale profiles",()=>{
  const win={type:"driveMode",bindId:4,settings:{drivePin:channel}};
  const changed={...channel,id:3};
  const wrong={...channel,topic:"/other"};
  assert.deepEqual(resolve(win,[changed,wrong]).pool,[changed]);
  assert.deepEqual(resolve(win,[wrong]).pool,[]);
  assert.deepEqual(resolve(win,[changed,channel]).pool,[]);
  assert.equal(resolve({...win,settings:{driveProfile:{foo:"oops"}}},[channel]).invalid,true);
  assert.deepEqual(parseEnum(" 0 = MANUAL\n\n 1=ASSISTED"),{"0":"MANUAL","1":"ASSISTED"});
  assert.throws(()=>parseEnum("1=X\n1=Y"));assert.throws(()=>parseEnum("=X"));
});
test("takeover cause arrives on a separate topic at the same nanosecond, even across batches",()=>{
  const reason={...channel,id:9,topic:"/adas/status"};
  for(const order of [true,false]){
    const h=historyBuilder(10n);
    h.append({channel,ns:t,value:{takeover_request:false}});
    h.append({channel:reason,ns:t,value:{reason:"PREVIOUS"}});
    const rows=[{channel,ns:t+1n,value:{takeover_request:true}},{channel:reason,ns:t+1n,value:{reason:"OBSTACLE"}}];
    for(const row of order?rows:rows.reverse())h.append(row);
    assert.equal(h.finish(t+2n).events[0].reason,"OBSTACLE");
  }
});
