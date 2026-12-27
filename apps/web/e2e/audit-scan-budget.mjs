// Development-only probe for sparse, synthetic and oversized topic indexes.
// Keep production review and export assertions independent of Vite imports.
import assert from "node:assert/strict";
import {chromium} from "playwright";

const browser=await chromium.launch();
try {
  const page=await browser.newPage();
  await page.goto((process.env.XV_BASE??"http://localhost:5183")+"/?lang=zh");
  const derived=await page.evaluate(async()=>{
    const {scanEvents}=await import("/src/timeline/scanEvents.ts");
    const source={
      kind:"xvp", info:{startNs:0,endNs:1.7e18}, isDerivedChannel:id=>id===65533,
      channel_window_stats_json:id=>JSON.stringify({blocks:1,messages:id===65533?2:90000,bytes:128}),
      numeric_series:(id,from,to)=>{
        if (id!==65533 || from>0 || to<1.7e18) throw Error("wrong scan");
        return JSON.stringify({times:[0,1e9],values:[1,2]});
      },
    };
    const channels=[{id:65533,trackId:-1,topic:"/derived"},{id:1,trackId:1,topic:"/dense"}];
    const signal=new AbortController().signal;
    const rule=await scanEvents(source,channels,{rules:[{id:65533,text:"speed > 0"}],combine:"and"},signal,()=>{});
    const all=await scanEvents(source,channels,{rules:[],combine:"and"},signal,()=>{});
    return [rule.events.length,rule.inspected,all.inspected,all.incomplete.includes("/dense")];
  });
  assert.deepEqual(derived,[1,2,2,true]);
  console.log("OK derived topics and dense index bounds");
}finally{await browser.close();}
