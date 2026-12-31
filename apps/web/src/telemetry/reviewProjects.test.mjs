import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {TargetPayloadDecoder,initSync} from "../convert-pkg/xv_convert_wasm.js";
import {pairDetections,readDetections,scoreDetections} from "../scene/detectionPairs.ts";
import {TargetLifecycle} from "../scene/targetLifecycle.ts";
import {candidateField,reviewRole,trackGeo,truthField} from "./reviewBindings.ts";
import {openReview,regressionOuter,reviewLayout} from "./reviewProjects.ts";

const url=id=>"/samples/"+id;
const detections="/perception/objects";
const idAt=(ds,topic,t)=>ds.decodedAt(ds.channelIdOf(topic),t);
const scanFields={list:"entities",key:"id",renderId:"id"};

test("tracking reports the same occlusion across JSON, ROS1, CDR and Protobuf at the same nanoseconds",async t=>{
  const ctl=new AbortController();
  t.after(()=>ctl.abort());
  const {ds,compare}=await openReview("tracking",url("tracking"),ctl.signal);
  assert.equal(reviewRole(ds),"tracking");
  assert.equal(compare,undefined);
  const channels=JSON.parse(ds.channels_json());
  const {windows}=reviewLayout("tracking",channels,[]);
  assert.equal(windows.image.settings.overlayScene,ds.channelIdOf(detections));
  assert.equal(windows.scene3d.bindId,ds.channelIdOf(detections));
  assert.equal(windows.map.bindId,ds.channelIdOf("/tracking/ego"));
  assert.equal(windows.plot.bindId,ds.channelIdOf("/fusion/state"));
  assert.equal(windows.demoCockpit.bindId,windows.plot.bindId);
  assert.equal(idAt(ds,"/fusion/state",14e9).steering_deg,32);
  assert.equal(idAt(ds,trackGeo.topic,12.5e9).entities.some(a=>a.id==="crosswalk"),false);
  const geo=idAt(ds,trackGeo.topic,14e9).entities.find(a=>a.id==="crosswalk");
  const ego=idAt(ds,"/tracking/ego",14e9);
  assert.equal(geo.distance_m,8);
  assert.ok(Math.abs(geo.speed_mps-1.6)<1e-6);
  assert.equal(geo.latitude,ego.latitude);
  assert.ok(geo.longitude>ego.longitude);
  assert.deepEqual(ds.snapshotTopics,[detections]);

  initSync({module:readFileSync(new URL("../convert-pkg/xv_convert_wasm_bg.wasm",import.meta.url))});
  let reference;
  for (const topic of [detections,trackGeo.topic,"/tracking/ros2","/tracking/ros1","/tracking/protobuf"]) {
    const c=channels.find(ch=>ch.topic===topic);
    const life=new TargetLifecycle({...scanFields,id:"crosswalk",mode:"snapshot",gapNs:1000000000n,trustHeaderClock:false});
    const binary=c.encoding!=="json";
    const decoder=binary?new TargetPayloadDecoder(c.encoding,ds.target_schema(c.id)):undefined;
    if (binary) assert.notEqual(ds.target_schema(c.id).buffer,ds.target_schema(c.id).buffer);
    try {
      const rows=JSON.parse(ds.query_messages(c.id,0,30e9,"",1000)).messages;
      assert.equal(rows.length,301);
      for (const row of rows) {
        const value=binary?JSON.parse(decoder.decode(Buffer.from(row.base64,"base64"))):row.value;
        life.append(String(row.t),value);
      }
    } finally { decoder?.free(); }
    life.finish(30_000_000_000n,"end");
    assert.equal(life.invalid,0);
    assert.equal(life.spans.length,2);
    assert.equal(life.spans[0].untilNs,"12000000000");
    assert.equal(life.spans[1].fromNs,"13500000000");
    reference??=life.spans;
    assert.deepEqual(life.spans,reference);
  }
});

test("regression opens independent sources with aligned scan clocks, known differences and paired view",async t=>{
  const ctl=new AbortController();
  t.after(()=>ctl.abort());
  const {ds:a,compare}=await openReview("regression",url("regression"),ctl.signal);
  const b=compare.pkg;
  assert.equal(reviewRole(a),"regression");
  const {windows}=reviewLayout("regression",JSON.parse(a.channels_json()),[]);
  assert.equal(windows.demoCockpit.bindId,a.channelIdOf("/fusion/state"));
  assert.equal(reviewRole(b),"candidate");
  assert.notEqual(a.recordingIdentity,b.recordingIdentity);
  assert.equal(compare.offsetMs,-120);
  const translate=t=>t-compare.offsetMs*1e6;
  assert.equal(b.info.startNs,translate(a.info.startNs));
  assert.equal(b.info.endNs,translate(a.info.endNs));
  assert.equal(translate(14e9),idAt(b,"/cameras/front/image",translate(14e9)).stamp_ns);
  assert.equal(idAt(b,"/cameras/front/image",translate(14e9)).scan,140);
  assert.ok(JSON.stringify(regressionOuter).includes('"compare"'));
  const pairs=(time)=>{
    const left=readDetections(idAt(a,detections,time),scanFields);
    const right=readDetections(idAt(b,detections,translate(time)),scanFields);
    return pairDetections(left.detections,right.detections);
  };
  const rows=pairs(14e9);
  assert.deepEqual(rows.filter(p=>p.status!=="paired").map(p=>[p.key,p.status]),[["crosswalk","a-only"],["phantom","b-only"]]);
  assert.equal(pairs(11e9).every(p=>p.status==="paired"),true);
  const result=scoreDetections({paired:rows.length-2,"a-only":1,"b-only":1,ambiguous:0},0);
  assert.equal(result.missed,1);
  assert.equal(result.falsePositive,1);
  const series=(ds,{topic,path})=>JSON.parse(ds.numeric_series(ds.channelIdOf(topic),ds.info.startNs,ds.info.endNs,path,""));
  const truth=series(a,truthField), candidate=series(b,candidateField);
  assert.deepEqual(candidate.times,truth.times.map(translate));
  const changed=truth.times.filter((_,i)=>truth.values[i]!==candidate.values[i]);
  assert.equal(changed.length,50);
  assert.equal(changed[0],7e9);
  assert.equal(changed.at(-1),20.9e9);
  compare.dispose();
  assert.equal(b.image_message(b.channelIdOf("/cameras/front/image"),14e9),"");
  assert.equal(ctl.signal.aborted,false);
});

test("review generation cancels before setup and while preparing a paired session",async()=>{
  const ctl=new AbortController();
  const opening=openReview("regression",url("regression"),ctl.signal);
  ctl.abort();
  await assert.rejects(opening,{name:"AbortError"});
  await assert.rejects(openReview("tracking",url("tracking"),ctl.signal),{name:"AbortError"});
});
