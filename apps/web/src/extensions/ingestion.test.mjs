import {test} from "node:test";
import assert from "node:assert/strict";
import {ExtDataSource} from "./extDataSource.ts";

test("incoming messages report rejections without overwriting accepted payloads", () => {
  const ds = new ExtDataSource("test");
  const m = {topic:"/a", schemaName:"A", logTimeNs:30, encoding:"json",base64:btoa('{"x":2}')};
  assert.equal(ds.ingest(m),true);
  assert.equal(ds.ingest({...m,logTimeNs:29}),false);
  assert.equal(ds.ingest({...m,logTimeNs:28}),false);
  assert.equal(ds.ingest({...m,base64:"???"}),false);
  assert.equal(ds.ingest({...m,schemaName:"B"}),false);
  assert.equal(ds.ingest({...m,logTimeNs:NaN}),false);
  ds.finish();
  assert.equal(ds.ingest(m),false);
  assert.equal(ds.rejectedCount,6);
  assert.equal(ds.version,2); // One accepted message and finish, no spurious data revisions.
  assert.deepEqual(ds.rejectionStats().map(x=>[x.reason,x.count]),[
    ["ext.orderError",2],["ext.invalid",3],["ext.closed",1],
  ]);
  assert.equal(ds.message_count(),1);
  assert.deepEqual(ds.decodedAt(1,30),{x:2});
});

test("epoch range includes duplicate boundary samples and bytes", () => {
  const ds = new ExtDataSource("test");
  const time=1.8e18;
  for (const x of [1,2]) ds.ingestJson("/a","A",time,{x},5);
  ds.ingestJson("/a","A",time+512,{x:3},6);
  assert.deepEqual(JSON.parse(ds.numeric_series(1,time,time,"x")).values,[1,2]);
  assert.deepEqual(JSON.parse(ds.numeric_series(1,time,time,"__size")).values,[5,5]);
  assert.equal(JSON.parse(ds.query_messages(1,time,time,"",10)).messages.length,2);
  assert.equal(JSON.parse(ds.channel_window_stats_json(1,time,time)).bytes,10);
});

test("channel limit leaves original messages readable", () => {
  const ds = new ExtDataSource("test");
  for (let i=0;i<500_000;i++) ds.ingestJson("/a","A",i,i,4);
  assert.equal(ds.ingestJson("/a","A",500_000,1,4),false);
  assert.equal(ds.decodedAt(1,Infinity),499999);
  assert.equal(ds.rejectionStats()[0].reason,"ext.full");
});
