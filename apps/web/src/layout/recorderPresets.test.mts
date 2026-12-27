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
