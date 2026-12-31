import test from "node:test";
import assert from "node:assert/strict";
import {createTelemetrySource} from "./source.ts";
import {demoId,demoInner,demos,supportsInstrument} from "./projects.ts";
import {channelsFor} from "../pro/signals.ts";
import {lastScan,scanPeriodNs,streetState,cityScan} from "./lidarCity.ts";
import {scanCache} from "./lidar.ts";
import {paintCloud} from "../scene/cloudPaint.ts";

const url = "/samples/lidar";
test("urban LiDAR is local, indexed and reproducible across seeks and layouts", async () => {
  const ctl = new AbortController();
  assert.equal(demoId(url),"lidar");
  assert.equal(demoId("https://example.invalid"+url),undefined);
  const ds = await createTelemetrySource(url,ctl.signal);
  const channels = JSON.parse(ds.channels_json());
  const points = channels.find(c=>c.kind==="pointcloud");
  const state = channels.find(c=>c.topic==="/lidar/state");
  assert.equal(points.topic,"/lidar/points");
  assert.equal(points.recommendedPanel,"scene3d");
  assert.equal(points.count,301);
  assert.equal(ds.samplePeriodNs,100_000_000);
  assert.equal(ds.info.endNs,30e9);
  assert.equal(ds.preparedCloud(points.id,-1),undefined);
  assert.equal(ds.preparedCloud(state.id,0),undefined);
  assert.equal(ds.preparedCloud(points.id,NaN),undefined);
  const read = ns=>ds.preparedCloud(points.id,ns).decoded;
  const first = read(0);
  assert.equal(read(scanPeriodNs-1).vertexData,first.vertexData);
  for (const [t] of demos.lidar.moments) {
    const time = t*1e9;
    const m = ds.decodedAt(points.id,time);
    assert.equal(m.stamp_ns,time);
    assert.equal(m.scan,ds.decodedAt(state.id,time).scan);
    const frame = read(time);
    assert.ok(frame.totalCount>200000);
    assert.equal(frame.totalCount,frame.vertexCount);
    assert.equal(frame.chunks.reduce((n,c)=>n+c.count,0),frame.vertexCount);
    assert.ok(frame.bounds.max[2]>8);
    assert.deepEqual(frame.fields.fields.map(f=>f.name),["x","y","z","intensity"]);
    assert.ok(frame.vertexData.every(Number.isFinite));
    const original = frame.vertexData.slice(0,7);
    const result = paintCloud(frame,{mode:"field",field:"z",palette:"viridis",max:8,min:0,tint:{a:1}});
    assert.equal(result.legend.field,"z");
    assert.notDeepEqual(original.slice(3),result.vertexData.slice(3,7));
    assert.deepEqual(original,frame.vertexData.slice(0,7));
  }
  assert.deepEqual(read(0).vertexData,first.vertexData);
  assert.equal(supportsInstrument("lidar","demoCockpit"),false);
  for (const mode of [true,false,"side"]) {
    for(const index of [0,1]) {
      const {tree,windows} = demoInner("lidar",index,channels,mode);
      assert.equal(windows.scene3d.bindId,points.id);
      assert.deepEqual(windows.scene3d.settings.sceneChannels,[points.id]);
      assert.equal(windows.scene3d.settings.sceneStyle.cloud.field,index===0?"intensity":"z");
      assert.equal(windows.demoCockpit.settings.steeringFocus,true);
      assert.deepEqual(channelsFor(windows.demoCockpit,channels),[state]);
      assert.equal(windows.plot.bindId,state.id);
      assert.equal(windows.plot.settings.series[0].path,"speed_mps");
      if (mode) assert.equal(tree.children[1].tabs[0],"demoCockpit");
    }
  }
  ctl.abort();
  assert.equal(ds.preparedCloud(points.id,0),undefined);
  await assert.rejects(createTelemetrySource(url,ctl.signal),{name:"AbortError"});
});

test("each event has a physical counterpart and the vehicle yields at the crossing",()=>{
  assert.throws(()=>cityScan(-1),RangeError);
  assert.throws(()=>cityScan(lastScan+1),RangeError);
  const [cruise,walk,pass] = demos.lidar.moments.map(([s])=>streetState(s*10));
  assert.ok(cruise.speed_mps>0);
  assert.equal(walk.speed_mps,0);
  assert.equal(walk.steering_deg,32);
  assert.equal(walk.pedestrian_y_m,0);
  assert.equal(walk.crossing_x_m,8);
  assert.equal(pass.oncoming_x_m,0);
  for (let i=1;i<=lastScan;i++) {
    const prev = streetState(i-1), now = streetState(i);
    assert.equal(now.speed_kph,now.speed_mps*3.6);
    if(now.speed_mps>0)assert.equal(now.steering_deg,0);
    assert.equal(now.tire_angle_rad,now.steering_deg*Math.PI/(180*14.8));
    assert.equal(now.brake_pct*now.throttle_pct,0);
    assert.ok(Math.abs(now.distance_m-prev.distance_m-(prev.speed_mps+now.speed_mps)/20)<1e-8);
    if (Math.abs(now.pedestrian_y_m)<1.5) assert.equal(now.speed_mps,0);
  }
});

test("worker coalesces requests, drops stale scans, falls back on error and releases waits on abort",async t=>{
  const saved = globalThis.Worker;
  t.after(()=>{ if(saved) globalThis.Worker = saved; else delete globalThis.Worker; });
  const sent=[];
  let worker,stopped=0;
  globalThis.Worker=class {
    constructor(){worker=this;}
    postMessage(index){sent.push(index);}
    terminate(){stopped++;}
    reply(index){this.onmessage({data:{index}});}
  };
  const ctl=new AbortController();
  const cache=scanCache(ctl.signal);
  const old=cache.prewarm(0);
  assert.equal(old,cache.prewarm(1));
  const newer=cache.prewarm(3e9);
  const last=cache.prewarm(14e9);
  await Promise.all([old,newer]);
  assert.deepEqual(sent,[0]);
  worker.reply(0);
  assert.deepEqual(sent,[0,140]);
  worker.reply(140);
  await last;
  assert.equal(cache.read(14e9).index,140);
  assert.deepEqual(sent,[0,140,141]);
  const waiting=cache.prewarm(24e9);
  ctl.abort();
  await waiting;
  worker.reply(141);
  assert.equal(stopped,1);
  assert.equal(cache.read(14e9),undefined);
  const other=new AbortController();
  const fallback=scanCache(other.signal);
  const requested=fallback.prewarm(3e9);
  worker.onerror({preventDefault(){}});
  await requested;
  assert.equal(fallback.read(3e9).index,30);
  other.abort();
  assert.equal(stopped,2);
});
