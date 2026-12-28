import { strict as assert } from "node:assert";
import { test } from "node:test";
import { retainedWallGL, sampleProgress, stabilityTarget } from "../e2e/lib/stability.mjs";
import { largeReport, review } from "./check-acceptance.mjs";
import { stabilityReport } from "./stability-report.mjs";

test("GPU comparisons reject a late switch to raster workers or incomplete evidence", () => {
  const r = {
    graphics:{videos:Array.from({length:9},()=>({backend:"webgl2",software:"false"}))},
    surfaces:Array.from({length:9},()=>({backend:"webgl2"})),
    play:{raster:{sent:0}},
  };
  assert.ok(retainedWallGL(r));
  assert.ok(!retainedWallGL({}));
  assert.ok(!retainedWallGL({...r,play:{}}));
  r.surfaces[8].backend = "worker";
  assert.ok(!retainedWallGL(r));
  r.surfaces[8].backend = "webgl2";
  r.play.raster.sent++;
  assert.ok(!retainedWallGL(r));
});

test("four cameras retain the supplied package, nine force original mixed layout", () => {
  const base = "http://localhost:5183/?pkg=/samples/drive&theme=dark";
  assert.equal(new URL(stabilityTarget(base,4)).searchParams.get("pkg"),"/samples/drive");
  const nine = new URL(stabilityTarget(base,9,"/xv18dense"));
  assert.equal(nine.searchParams.get("pkg"),"/xv18dense");
  const {inner} = JSON.parse(Buffer.from(nine.searchParams.get("layout"),"base64url").toString());
  assert.equal(inner.windows.wall.settings.originalQuality,true);
  assert.equal(inner.windows["scene3d-1"].settings.sceneChannels.length,44);
  assert.throws(() => stabilityTarget(base,8));
});

test("short loops count every wrap and reject standstill, missing tracks and clock stalls", () => {
  const ids = Array.from({length:9}, (_,i) => String(i));
  const before = {ids,pts:ids.map(() => 1),updates:{},t:0,head:4,laps:0};
  const now = {...before,t:10000,head:2,laps:2,updates:Object.fromEntries(ids.map(id => [id,150]))};
  assert.deepEqual(sampleProgress(now,before,9,6),{cameras:true,playback:true});
  assert.equal(sampleProgress({...now,laps:1},before,9,6).playback,false);
  assert.equal(sampleProgress({...now,pts:[]},before,9,6).cameras,false);
  assert.equal(sampleProgress({...now,updates:{}},before,9,6).cameras,false);
  assert.equal(sampleProgress(now,before,9,30).cameras,false);
});

function hour(cameras, change = () => {}) {
  const lines = ["OK   视频出画面"];
  for (let w=0; w<12; w++) {
    for (let i=0; i<30; i++) {
      const n = 30*w+i;
      const s = { t:10000*n, heap:40000000+(w===0 ? i*1e6 : 0), workerResident:1e6, head:n%3*10,
        pts:Array(cameras).fill(n), ids:Array.from({length:cameras},(_,k)=>String(k)),
        sizes:Array(cameras).fill([1920,1080]), gaps:{count:0,max:150},
        decodedFrames:10+n, outstandingFrames:3, receivedBitmaps:0, outstandingBitmaps:0, gpuBytes:1e6 };
      change(s,w,i);
      lines.push(JSON.stringify(s));
    }
    lines.push("窗口 "+(w+1)+"/12: results");
  }
  lines.push('OK   Long frames  {"gaps":{"count":0,"max":150},"longFrames":0}',"OK   Samples",
    "OK   回放全程保持播放","OK   零页面错误","OK 长稳测试通过（60 分钟，12 窗口）");
  return lines.join("\n");
}

test("recheck every window after warmup with unrounded slopes and raw frame gaps", () => {
  const complete = stabilityReport(hour(9),9);
  assert.deepEqual(complete.breaches,[]);
  assert.deepEqual(complete.missing,[]);
  assert.equal(complete.windows.length,12);
  const result = stabilityReport(hour(4,(s,w,i) => {
    if (w === 2) s.heap += 333334*i;
    if (w === 8) s.heap -= 333334*i;
    if (w === 5) s.gpuBytes = null;
    if (w === 7) s.gaps.max = 150.1;
  }),4);
  assert.deepEqual(result.missing,["gpuBytes"]);
  assert.deepEqual(result.breaches,["heap slope window 3","heap slope window 9","frames over 150 ms"]);
});

test("external GPU evidence must cover each measured window", () => {
  const log = hour(9,s => { s.gpuBytes = null; });
  const gpu = {scope:"viewer GPU process", samples:Array.from({length:12},(_,w) => ({t:w*300000,bytes:5000}))};
  assert.deepEqual(stabilityReport(log,9,gpu).missing,[]);
  gpu.samples.pop();
  assert.deepEqual(stabilityReport(log,9,gpu).missing,["gpuBytes"]);
  assert.throws(() => stabilityReport(log,9,{samples:[]}));
});

test("old failures, wrong camera count, smoke and missing evidence cannot pass", () => {
  const log = hour(4);
  assert.ok(stabilityReport(log+"\nFAIL test",4).breaches.includes("original test failed"));
  assert.ok(stabilityReport(log,9).breaches.includes("camera count or PTS"));
  assert.ok(stabilityReport(log.split("窗口 1/12")[0]+"OK stability smoke",4).missing.length);
  assert.throws(() => stabilityReport("OK stability smoke",4));
  assert.equal(review({}).passed,false);
  assert.equal(review({pressure:["no-such-recording.json"]}).checks.pressure1.status,"incomplete");
});

test("only real dense 100 GB evidence with distinct GPU and process metrics can pass", () => {
  const data = {source:"real-dense",recordingBytes:100e9,viewerPeakRssBytes:500e6,processScope:"viewer tree",
    gpuPeakBytes:1e8,gpuScope:"viewer GPU allocations",layoutChannels:58,measuredFrames:300,
    framesOver50ms:0,maxFrameMs:50};
  assert.deepEqual(largeReport(data).missing,[]);
  assert.deepEqual(largeReport(data).breaches,[]);
  const sparse = largeReport({...data,source:"sparse",gpuPeakBytes:null,layoutChannels:39});
  assert.equal(sparse.missing.length,3);
  assert.equal(largeReport({...data,viewerPeakRssBytes:500e6+1,maxFrameMs:50.1}).breaches.length,2);
});
