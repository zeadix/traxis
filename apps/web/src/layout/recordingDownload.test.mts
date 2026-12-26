import test from "node:test";
import assert from "node:assert/strict";
import {downloadRecording} from "../recordingDownload.ts";

function simulate(tag='"v1"',range="bytes 2-3/4",abort=false,failWrite=false){
  const calls:(number|undefined)[]=[],output:number[]=[],results:boolean[]=[];
  const ctl=new AbortController();
  const task=downloadRecording(async offset=>{
    calls.push(offset);
    return new Response(Uint8Array.from(offset?[3,4]:[1,2]),{status:offset?206:200,
      headers:{etag:offset?tag:'"v1"',"content-length":offset?"2":"4","content-range":range}});
  },async size=>{
    assert.equal(size,4);
    return {
      async write(data){if(failWrite)throw Error("full");output.push(...data);if(abort)ctl.abort();},
      async finish(commit){results.push(commit);},
    };
  },ctl.signal,()=>{});
  return {calls,output,results,task};
}

test("short recording resumes at the confirmed offset",async()=>{
  const s=simulate();
  await s.task;
  assert.deepEqual(s.calls,[undefined,2]);
  assert.deepEqual(s.output,[1,2,3,4]);
  assert.deepEqual(s.results,[true]);
});
test("reject mixed generations, shifted offsets, cancelled and failed writes",async()=>{
  for(const run of [()=>simulate('"v2"'),()=>simulate(undefined,"bytes 0-1/4"),
      ()=>simulate(undefined,undefined,true),()=>simulate(undefined,undefined,false,true)]){
    const s=run();
    await assert.rejects(s.task);
    assert.deepEqual(s.results,[false]);
    assert.ok(s.output.length<=2);
  }
});
