import test from "node:test";
import assert from "node:assert/strict";
import {downloadProgress,installMarker,readMarker,resumeSource} from "../updateSession.ts";

test("update handoff stores only a history timestamp and needs an exact running target and history match",()=>{
  const recent=[{url:"C:\\samples\\arm.xvp",ts:12}];
  const marker=installMarker("0.1.0","0.2.0",{recent,source:recent[0].url,elapsed:()=>1.25},500);
  assert.equal(JSON.stringify(marker).includes("arm.xvp"),false);
  assert.deepEqual(readMarker(JSON.stringify(marker),600),marker);
  assert.equal(readMarker(JSON.stringify(marker),500+86400000*8),undefined);
  assert.equal(readMarker("invalid"),undefined);
  assert.deepEqual(resumeSource(marker,recent,"0.2.0"),{url:recent[0].url,seconds:1.25});
  assert.equal(resumeSource(marker,recent,"0.1.0"),undefined);
  assert.equal(resumeSource(marker,[...recent,...recent],"0.2.0"),undefined);
  assert.equal(resumeSource(marker,[],"0.2.0"),undefined);
});

test("update handoff does not reopen network and transient recordings",()=>{
  for(const source of ["https://example.test/a?token=private","//example.test/a","s3://bucket","ws://localhost","mem:live","local:desktop"]){
    const recent=[{url:source,ts:12}];
    const marker=installMarker("1.1.0","1.1.1",{recent,source,elapsed:()=>1});
    assert.equal(marker.recentTs,undefined);
    assert.equal(resumeSource({...marker,recentTs:12,seconds:1},recent,"1.1.1"),undefined);
  }
});

test("download progress stays bounded and does not invent a length",()=>{
  assert.equal(downloadProgress(3,8),37);
  assert.equal(downloadProgress(9,8),100);
  assert.equal(downloadProgress(3,0),undefined);
  assert.equal(downloadProgress(NaN,NaN),undefined);
});
