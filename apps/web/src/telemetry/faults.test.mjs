import test from "node:test";
import assert from "node:assert/strict";
import {incident,incidentLayout} from "../showcase/faults.ts";

test("fault landmarks represent changes in recorded channels, including absence",()=>{
  const ctl=new AbortController();
  const source=incident("/samples/faults",ctl.signal);
  const channels=JSON.parse(source.channels_json());
  const rows=(topic,a,b)=>JSON.parse(source.query_messages(channels.find(c=>c.topic===topic).id,a*1e9,b*1e9,"",500)).messages;
  assert.equal(rows("/cameras/front/image",5,5)[0].value.delay_ms,120);
  assert.equal(rows("/cameras/front/image",11,11)[0].value.delay_ms,180);
  assert.equal(rows("/gps/fix",10,10)[0].value.latitude,undefined);
  assert.equal(rows("/lidar/points",15,17.9).length,0);
  assert.equal(rows("/tf",20,22.9).length,0);
  assert.equal(rows("/tf",23,23).length,1);
  assert.equal(rows("/can/speed",25,25)[0].value.valid,false);
  assert.equal(rows("/status",29,29)[0].value.fault,"OK");
  assert.ok(incidentLayout(channels).windows.events.bindId!=null);
  assert.equal(incidentLayout(channels).windows.demoCockpit.bindId,source.channelIdOf("/fusion/state"));
  ctl.abort();
  assert.throws(()=>incident("/samples/faults",ctl.signal),/abort/i);
});
