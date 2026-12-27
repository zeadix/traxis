import test from "node:test";
import assert from "node:assert/strict";
import {parsePresets,matchingPreset,validLimits} from "../recorderPresets.ts";

const preset={name:"front",source:"ros2",selected:["/camera"],types:{"/camera":"Image"},
  cameras:{"/camera":{codec:"h264",width:1280,keepOriginal:true}},duration:30,size:4,reserve:512};
const topics=[{name:"/camera",type:"Image",hz:15}];
test("recorder task restores only configuration and validates the topic shape",()=>{
  const [task]=parsePresets(JSON.stringify([{...preset,token:"private",endpoint:"address"},preset]));
  assert.deepEqual(task,preset);
  assert.ok(matchingPreset(task,"ros2",topics));
  assert.equal(matchingPreset(task,"ros1",topics),false);
  assert.equal(matchingPreset(task,"ros2",[]),false);
  assert.equal(matchingPreset(task,"ros2",[{...topics[0],type:"Depth"}]),false);
  assert.equal(matchingPreset({...task,selected:[]},"ros2",[]),false);
  assert.ok(matchingPreset({...task,cameras:{},selected:[]},"ros2",[]));
});
test("invalid and damaged recorder tasks do not restore stale values",()=>{
  assert.equal(validLimits(1,4,0),true);
  for(const p of [{size:0},{duration:2.1},{reserve:-1},{cameras:{"/camera":null}},{name:" "}])
    assert.deepEqual(parsePresets(JSON.stringify([{...preset,...p}])),[]);
  assert.deepEqual(parsePresets("!"),[]);
  assert.deepEqual(parsePresets("[null]"),[]);
});

test("task policy pins recorder configuration and rejects paths or malformed rules",()=>{
  const servicePolicy={id:"a".repeat(64),qos:"auto",depth:8,topicQos:{"/tf_static":{
    reliability:"reliable",durability:"transient-local",depth:2}},
    dynamic:true,minFree:40,resumeFree:20,keepSegments:1,archive:true,keepArchives:3,compression:"zstd"};
  const parse=(patch:object)=>parsePresets(JSON.stringify([{...preset,servicePolicy:{...servicePolicy,...patch}}]));
  assert.deepEqual(parse({})[0].servicePolicy,servicePolicy);
  for(const patch of [{path:"/tmp"},{id:"stale"},{keepSegments:-1},{archive:false},{dynamic:1},
    {topicQos:{"/cam":{depth:10,reliability:"reliable",durability:"bad"}}}])assert.deepEqual(parse(patch),[]);
});
