import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import initConverter, { ConvertedWindow } from "../../convert-pkg/xv_convert_wasm.js";
import { openLab, labLayout } from "./index.ts";
import { labFileNames, labFiles } from "./files.ts";
import { labSequence, origin } from "./sequence.ts";
import { mcapParts, mcapSequence } from "../../mcapSequence.ts";
import { readMcapWindow, clearMcapIndex } from "../../remoteMcap.ts";
import { gpsRequest } from "../../map/gpsReader.ts";
import { gpsPage } from "../../map/gpsDecode.ts";
import { gpsTrack } from "../../map/gps.ts";
import { mapSources } from "../../map/config.ts";
import { decode } from "../../pro/formats/decode.ts";
import { channelsFor, merge } from "../../pro/signals.ts";

async function project(id) {
  const controller=new AbortController();
  const ds=await openLab(id,"/samples/"+id,controller.signal);
  const channels=JSON.parse(ds.channels_json());
  assert.deepEqual(labFiles(id,ds).map(f=>f.name),labFileNames[id]);
  const {windows}=labLayout(id,channels);
  assert.ok(ds.recordingIdentity);
  assert.equal(ds.info.endNs,30e9);
  const panels=Object.values(windows);
  for (const panel of panels) {
    if (panel.type==="plot") {
      assert.ok(panel.settings.series.length);
      for(const {channelId,path} of panel.settings.series) {
        assert.ok(channels.find(c=>c.id===channelId).paths.includes(path));
        const {values}=JSON.parse(ds.numeric_series(channelId,0,30e9,path,""));
        assert.ok(values.some(n=>Number.isFinite(n)&&n!==0));
      }
    } else assert.ok(channels.some(c=>c.id===panel.bindId));
  }
  return {ds,channels,panels,controller};
}

test("three standalone indexed MCAPs reopen as one recording, ordered by time with a 3 s gap",async t=>{
  t.after(clearMcapIndex);
  const parts=mcapParts(labSequence());
  assert.equal(parts.length,3);
  assert.deepEqual(parts.map(f=>f.name),labFileNames.sequence);
  const stream=mcapSequence(parts.slice().reverse()), signal=new AbortController().signal;
  const read=async (file,position)=>(await readMcapWindow(file,position,signal)).info;
  const [a,b,c]=await Promise.all(parts.map(f=>read(f,{seconds:0})));
  assert.equal(a.originNs,Number(origin));
  assert.equal(b.originNs-a.endNs,1e8);
  assert.equal(c.originNs-b.endNs,3e9);
  assert.equal(a.counts.get(2),0);
  assert.equal(b.counts.get(2),25);
  const first=await read(stream,{index:0});
  assert.equal(first.duration,30);
  assert.equal(first.total,272);
  assert.equal(first.counts.get(1),272);
  const window=await read(stream,{seconds:8});
  assert.equal(window.from,8);
  assert.ok(window.to>9.1);
  assert.equal((await read(stream,{seconds:17.1})).from,20);
  await assert.rejects(read(mcapSequence([parts[0],parts[0]]),{seconds:0}),/overlap/);
});

test("the production WASM converter accepts standalone parts and a page crossing file boundaries",async t=>{
  t.after(clearMcapIndex);
  const wasm=new URL("../../convert-pkg/xv_convert_wasm_bg.wasm",import.meta.url);
  await initConverter({module_or_path:await readFile(wasm)});
  function manifest(bytes) {
    const window=new ConvertedWindow(bytes);
    try {
      for(let path; (path=window.next_name()); ) {
        const data=window.take_file();
        if(path==="manifest.json") return JSON.parse(new TextDecoder().decode(data));
      }
      assert.fail("manifest missing");
    } finally {window.free();}
  }
  const stream=labSequence();
  const counts=[];
  for(const part of mcapParts(stream))counts.push(Number(manifest(new Uint8Array(await part.arrayBuffer())).message_count));
  assert.deepEqual(counts,[91,105,101]);
  const page=await readMcapWindow(stream,{seconds:16},new AbortController().signal);
  const info=manifest(page.bytes);
  assert.equal(info.time.start_ns,(origin+16_000_000_000n).toString());
  assert.ok(BigInt(info.time.end_ns)>origin+20_000_000_000n);
  assert.deepEqual(info.channels.map(c=>c.topic),["/vehicle/motion","/brakes/abs"]);
});

test("map breaks only the missing fixes and CSV never invents coordinates",async()=>{
  const {ds,channels,panels}=await project("gps-recovery");
  const wheel=panels.find(w=>w.type==="demoCockpit");
  assert.equal(wheel.settings.steeringFocus,true);
  assert.equal(wheel.bindId,ds.channelIdOf("/fleet/alpha/vehicle/state"));
  assert.ok(ds.decodedAt(wheel.bindId,7e9).steering_deg < -75);
  assert.ok(ds.decodedAt(wheel.bindId,23e9).steering_deg > 75);
  assert.equal(ds.decodedAt(wheel.bindId,12e9).gear,"D");
  const bindings=mapSources(panels.find(w=>w.type==="map"),channels);
  assert.equal(bindings.length,3);
  for (const [index,{ch,binding}] of bindings.entries()) {
    const req=gpsRequest(ch,binding,0,30e9);
    const page=await gpsPage(req,async(method,args)=>ds[method](...args));
    const track=gpsTrack(page.points,page.invalidTimes);
    assert.equal(track.invalid,index ? 0 : 60);
    if (!index) {
      assert.equal(track.points[99].t,9.9e9);
      assert.equal(track.points[100].t,16e9);
      assert.equal(track.points[100].breakBefore,true);
    }
  }
  const [csv]=labFiles("gps-recovery",ds);
  const lines=(await csv.text()).trim().split("\r\n");
  assert.equal(lines.length,904);
  assert.match(lines[101],/10000000000,,,,,,,,-1$/);
});

test("protocol exercise runs the same bytes through production decoders and explicit DBC bindings",async()=>{
  const {ds,channels,panels}=await project("protocols");
  const files=labFiles("protocols",ds);
  assert.equal(files.length,5);
  const bytes=async file=>new Uint8Array(await file.arrayBuffer());
  const dictionary=await bytes(files[1]);
  for (const f of files.filter(file=>file!==files[1])) {
    const {samples,report}=decode(f.name,await bytes(f),f===files[0]?dictionary:undefined);
    assert.equal(report.skipped+report.unclocked+report.unsupported,0);
    assert.equal(samples.at(-1).t,30e9);
    if (f.name==="flight.ulg") {
      assert.equal(report.clock,"boot");
      assert.ok(samples[150].value.roll_deg>30);
    } else for (const item of samples.filter(s=>s.t===15e9))
      assert.deepEqual(ds.decodedAt(ds.channelIdOf(item.topic),item.t),item.value);
  }
  function panelAt(type,t) {
    const win=panels.find(w=>w.type===type);
    return merge(channelsFor(win,channels).map(channel=>({
      channel,value:ds.decodedAt(channel.id,t),ns:t,
    })),win.settings??{},win.bindId);
  }
  assert.equal(panelAt("demoCockpit",6e9).throttle_pct,82);
  assert.ok(panelAt("proA1",15e9).roll_deg>30);
  assert.equal(panelAt("proM1",24e9).heading_deg,42);
});

test("audio waveform, exposure and motor telemetry are on one clock and cancellation releases the reader",async()=>{
  const {ds,controller,panels}=await project("acoustics");
  const image=panels.find(w=>w.type==="image").bindId;
  const mic=panels.find(w=>w.type==="audio").bindId;
  assert.equal(ds.latest_log_time(image,12e9+1),12e9);
  assert.equal(ds.latest_log_time(mic,12e9+1),0);
  const motor=ds.channelIdOf("/motor/condition");
  assert.equal(panels.find(w=>w.type==="proC2").bindId,motor);
  assert.equal(ds.decodedAt(motor,12e9-1).impact,0);
  assert.equal(ds.decodedAt(motor,12e9).impact,1);
  assert.equal(ds.decodedAt(motor,19e9).impact,0);
  const [wav]=labFiles("acoustics",ds);
  const buffer=await wav.arrayBuffer(), header=new DataView(buffer);
  assert.equal(header.getUint32(24,true),16000);
  assert.equal(header.getUint32(40,true),30*16000*2);
  const peak=t=>new Int16Array(buffer,44+2*t*16000,16000).reduce((a,b)=>Math.max(a,Math.abs(b)),0);
  assert.ok(peak(12)>peak(9)*2 && peak(12)>peak(19)*2);
  controller.abort();
  assert.equal(ds.image_message(image,12e9),"");
});

test("cancelled and unrecognized opens cannot fall back to a different sample",async()=>{
  const controller=new AbortController();
  const job=openLab("acoustics","/samples/acoustics",controller.signal);
  controller.abort();
  await assert.rejects(job,{name:"AbortError"});
  await assert.rejects(openLab("unknown","/samples/unknown",new AbortController().signal),/Unsupported/);
  assert.equal(labLayout("protocols",[]).windows["lab-protocols-demoCockpit-0"].bindId,null);
});
