import {chromium} from "playwright";
import assert from "node:assert/strict";

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto((process.env.XV_BASE ?? "http://localhost:5183")+"/?pkg=/samples/drive");
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.evaluate(async()=>{
    const {default:React} = await import("/node_modules/.vite/deps/react.js");
    const {default:{createRoot}} = await import("/node_modules/.vite/deps/react-dom_client.js");
    const {AudioPanel} = await import("/src/AudioPanel.tsx");
    const el=document.createElement("div");
    el.style.cssText="position:fixed;inset:5%;z-index:10000";
    document.body.append(el);
    const root=createRoot(el);
    const data = new Uint8Array(16044);
    const v = new DataView(data.buffer);
    for (const [offset,tag] of [[0,"RIFF"],[8,"WAVEfmt "],[36,"data"]]) data.set(new TextEncoder().encode(tag),offset);
    for (const [offset,value] of [[4,16036],[16,16],[24,8000],[28,16000],[40,16000]]) v.setUint32(offset,value,true);
    for (const [offset,value] of [[20,1],[22,1],[32,2],[34,16]]) v.setUint16(offset,value,true);
    for (let i=0;i<8000;i++) v.setInt16(44+i*2,900*Math.sin(i*.1),true);
    const ds={latest_log_time:()=>0,raw_message_bytes:()=>data};
    window.events=[];
    const proto=AudioBufferSourceNode.prototype;
    const {start,stop}=proto;
    proto.start=function(...args){window.events.push(["start",args[1],this.playbackRate.value]);return start.apply(this,args);};
    proto.stop=function(...args){window.events.push(["stop"]);return stop.apply(this,args);};
    window.renderClip=(playing,timeNs)=>root.render(React.createElement(AudioPanel,{
      ds,channel:7,channels:[{id:7,topic:"/audio"}],playing,timeNs,speed:2,onSeek:t=>window.seek=t
    }));
    // Seek backwards so the running 2x clock cannot reach the requested offset on its own.
    window.renderClip(true,750000000);
  });
  const audio=page.locator(".xv-audio");
  await audio.locator('svg path[d]:not([d=""])').waitFor({state:"attached"});
  assert.deepEqual(await page.evaluate(()=>window.events),[]);
  await audio.locator("button").click();
  await page.waitForFunction(()=>window.events.length>0);
  await page.evaluate(()=>window.renderClip(true,0));
  await page.waitForFunction(()=>window.events.length>=3);
  await page.evaluate(()=>window.renderClip(false,0));
  await page.waitForFunction(()=>window.events.length>=4);
  assert.deepEqual(await page.evaluate(()=>window.events),[["start",.75,2],["stop"],["start",0,2],["stop"]]);
  assert.deepEqual(errors,[]);
  console.log("OK WAV waveform, default mute, 2x playback, seek, pause");
} finally {await browser.close();}
