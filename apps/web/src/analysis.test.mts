import { depthImage, depthCloud, depthProjection, depthStep } from "./scene/depth.ts";
import { test } from "node:test";
import { catalogVersion, parseCatalog, shareable, catalogEvents } from "./catalog.ts";
import { alignClocks, clockComparisonLimit } from "./clockPairing.ts";
test("Catalog snapshots strip unrelated fields and reject credentials, invalid intervals and duplicate sources", () => {
  const event = { timeNs: 10, t1Ns: 12, note: "stopped", position: [1, 2, 3] };
  const entry = {
    url: "/samples/drive",
    tag: "car",
    topics: ["/speed"],
    start: 5,
    end: 14,
    events: [event, event],
    extra: 1,
  };
  const parse = (...recordings: unknown[]) => parseCatalog(JSON.stringify({ format: catalogVersion, recordings }));
  assert.deepEqual(parse(entry)[0].events, [{ timeNs: 10, t1Ns: 12, note: "stopped" }]);
  assert.equal(catalogEvents([event], [event]).length, 1);
  assert.throws(() => parse(entry, entry));
  assert.throws(() => parse({ ...entry, end: 11 }));
  for (const bad of [
    "file:///r",
    "//remote",
    "/\\remote",
    "/test?key=foo",
    "https://me:pass@host/r",
    "data:foo",
    "/hi#token",
  ])
    assert.equal(shareable(bad), false);
});
import assert from "node:assert/strict";
import {
  compare,
  resample,
  spectrum,
  stats,
  transform,
  expression,
  parseCondition,
  intervals,
  health,
  diffFields,
  previousStamp,
  nearestTimeRow,
  flatten,
  histogram,
  csv,
} from "./analysis.ts";
import { pickPoint, importCloud, exportCloud, cropCloud } from "./scene/cloudTools.ts";
import { projectBox, projectPoint } from "./scene/camera.ts";
import { diagnostics } from "./ros/diagnostic.ts";
import { encodePublication } from "./ros/cdrControl.ts";
import { TopicGraph } from "./ros/topicGraph.ts";
import { videoConfig } from "./codec-config.ts";
import { annexB } from "./ros/liveMedia.ts";

test("Alignment respects gaps, nearest ties, tolerance and boundaries", () => {
  const s = { times: [1, 3, 5, 9], values: [10, 20, null, 60] };
  assert.deepEqual(resample(s, [0, 2, 4, 6, 10], "nearest", 1), [10, 10, 20, null, 60]);
  assert.deepEqual(resample(s, [0, 2, 3, 4, 6, 10], "linear", 5), [null, 15, 20, null, null, null]);
  assert.deepEqual(resample(s, [0, 2, 4, 5, 7, 8, 9], "exact", 10), [null, null, null, null, null, null, 60]);
  const result = compare({ times: [2, 4, 9], values: [18, 30, 56] }, s, "linear", 5, 3);
  assert.equal(result.count, 2);
  assert.equal(result.first, 9);
  assert.equal(result.mae, 3.5);
  assert.equal(result.rmse, Math.sqrt(12.5));
  assert.equal(compare(s, { times: [], values: [] }, "linear", 10, 0).mae, null);
});
test("Clock anomalies keep original log row and count only periodic estimates", () => {
  const r = health([0, 10, 20, 50, 50, 49, 59, 69]);
  assert.deepEqual(
    r.events.map((e) => [e.type, e.index]),
    [
      ["gap", 3],
      ["duplicate", 4],
      ["reverse", 5],
    ],
  );
  assert.equal(r.estimate, 2);
  assert.equal(r.period, 10);
  assert.equal(health([]).hz, null);
});
test("Clock comparison pairs mutual nearest timestamps, preserves sign and reports unmatched rows", () => {
  const base=1_700_000_000_000_000_000;
  const tick=256_000; // A representable timestamp step at this epoch.
  const offsets = (times: number[]) => times.map(time => base + time * tick);
  const result = alignClocks(offsets([0,10,20,30,50]),offsets([1,9,25,90]),5*tick);
  assert.deepEqual(result?.pairs,[{a:0,b:0,delta:tick},{a:1,b:1,delta:-tick},{a:2,b:2,delta:5*tick}]);
  assert.equal(result?.p95,5*tick);
  assert.deepEqual(result?.worst,{a:2,b:2,delta:5*tick});
  assert.equal(result?.unmatchedA,2);
  assert.equal(result?.unmatchedB,1);
  assert.deepEqual(alignClocks([0],[100],0)?.pairs,[]);
  assert.deepEqual(alignClocks([1],[1],0)?.pairs,[{a:0,b:0,delta:0}]);
  assert.equal(alignClocks([1,1],[1],0),undefined);
  assert.equal(alignClocks([2,1],[1],0),undefined);
  assert.equal(alignClocks([1],[NaN],0),undefined);
  assert.equal(alignClocks([],[1],0),undefined);
  assert.equal(alignClocks([1],[1],-1),undefined);
  assert.equal(alignClocks(Array(clockComparisonLimit+1),[1],0),undefined);
});
test("Bounded parser supports units and two variables without object access", () => {
  assert.equal(expression("abs(a - b) / 3.6")(21, 3), 5);
  assert.equal(expression("2^3^2 + sqrt(9)")(0, null), 515);
  for (const bad of ["1+a.foo", "window()", "constructor(5)", "abs(", ")", "a=2", "(".repeat(200)])
    assert.throws(() => expression(bad));
  assert.ok(Number.isNaN(expression("b+1")(0, null)));
});
test("Filters reset at invalid data and duplicate timestamps", () => {
  const data = { times: [0, 1e9, 2e9, 3e9, 3e9, 4e9], values: [2, 4, null, 6, 9, 10] };
  assert.deepEqual(transform(data, "derivative", 4).values, [null, 2, null, null, null, 1]);
  assert.deepEqual(transform(data, "integral", 4).values, [0, 3, null, 0, 0, 9.5]);
  assert.deepEqual(transform(data, "median", 2).values, [2, 3, null, 6, 9, 9.5]);
  assert.equal(stats(data.values)?.mean, 6.2);
  assert.deepEqual(histogram([3, 3]), [[3, 2]]);
});
test("FFT amplitude and frequency on known samples, no spectrum across holes", () => {
  const times = Array.from({ length: 256 }, (_, i) => i * 1e7);
  const values = times.map((_, i) => 5 + 2 * Math.cos((Math.PI * 2 * 32 * i) / 256));
  const fft = spectrum({ times, values })!;
  assert.equal(fft[32][0], 12.5);
  assert.ok(Math.abs(fft[32][1] - 2) < 1e-8);
  times[100] += 1e9;
  assert.equal(spectrum({ times, values }), null);
});
test("Rule durations, gaps and peak positions", () => {
  assert.deepEqual(parseCondition("speed above 20 for 2 s"), { name: "speed", op: ">", value: 20, ms: 2000 });
  assert.deepEqual(parseCondition("低于 -1 持续 100 毫秒"), { name: "", op: "<", value: -1, ms: 100 }); // i18n-ignore: localized query input
  const result = intervals({ times: [0, 1e9, 2e9, 8e9, 9e9], values: [1, 3, 2, 5, 2] }, ">", 0, 2000);
  assert.deepEqual(result, [{ from: 0, to: 2e9, peak: 3, at: 1e9 }]);
});
test("Time cursors snap to samples, including duplicate timestamps and endpoints", () => {
  const rows = [
    [1, 0],
    [2, 0],
    [2, 1],
    [4, 2],
  ];
  assert.deepEqual(
    [-1, 1, 1.5, 2, 3, 3.1, 9].map((t) => nearestTimeRow(rows, t)),
    [0, 0, 0, 1, 2, 3, 3],
  );
});
test("Previous sample searches locally first, then expands across gaps, and can cancel", async () => {
  const t = 3600e9,
    calls: number[][] = [];
  const lookup = async (lo: number, hi: number) => {
    calls.push([lo, hi]);
    return [t - 4e9, t, t].filter((x) => x >= lo && x <= hi);
  };
  assert.equal(await previousStamp(0, t, lookup), t - 4e9);
  assert.deepEqual(calls, [
    [t - 1e9, t],
    [t - 5e9, t - 1e9],
  ]);
  assert.equal(await previousStamp(0, t, async () => undefined), undefined);
  assert.equal(await previousStamp(t, t, lookup), undefined);
  const large = Array(1000000).fill(1);
  Object.defineProperty(large, 10001, {
    get() {
      throw Error("unexpected read beyond cap");
    },
  });
  assert.equal(flatten(large).size, 10000);
});
test("Table paths, removed fields and spreadsheet-safe CSV", () => {
  assert.deepEqual(diffFields({ a: [{ x: 1 }], b: null }, { a: [{ x: 2 }] }), [
    ["a[0].x", 1, 2],
    ["b", null, undefined],
  ]);
  assert.equal(csv([["=foo", 'a"b', -1]]), '"\'=foo","a""b","-1"');
});
test("Point picking, crop and color-preserving ASCII PLY and PCD", () => {
  const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const points = new Float32Array([0, 0, 0.5, 1, 0, 0, 1, 0, 0, 0.2, 0, 1, 0, 1]);
  assert.equal(pickPoint(points, m, 100, 100, 50, 50)?.index, 1);
  assert.equal(pickPoint(points, m, 100, 100, 0, 0), undefined);
  assert.equal(cropCloud(points, 0, 0.3, 0).length, 7);
  for (const f of ["ply", "pcd"] as const) assert.deepEqual(importCloud(exportCloud(points, f)), points);
  assert.throws(() => importCloud("ply\nformat binary 1.0\nend_header"));
});
test("Oriented camera boxes project twelve edges, fisheye includes the optical center", () => {
  const c = {
    width: 100,
    height: 100,
    k: [50, 0, 50, 0, 50, 50, 0, 0, 1],
    t: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    d: [],
    frameId: "c",
    source: "camerainfo",
  };
  const mesh = new Float32Array([0, -1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 5, 4, 2, 2]);
  const box = projectBox(c, mesh, 0);
  assert.equal(box?.edges.length, 12);
  assert.equal(box?.h, 50);
  assert.equal(box?.w, 25);
  assert.equal(projectPoint({ ...c, model: "equidistant" }, [0, 0, 1]).u, 50);
  assert.ok(Math.abs(projectPoint({ ...c, model: "equidistant" }, [1, 0, 1]).u - 50 - (50 * Math.PI) / 4) < 1e-6);
});
test("DiagnosticArray is classified by level even when text conflicts", () => {
  const [status] = diagnostics(
    { status: [{ name: "sensor", hardware_id: "a", level: 2, message: "ok", values: [{ key: "count", value: "1" }] }] },
    100,
    2,
  );
  assert.equal(status.level, 2);
  assert.deepEqual(status.values, [["count", "1"]]);
});
test("Service topology deltas and reconnect cleanup", () => {
  const graph = new TopicGraph();
  const off = graph.subscribe(() => {});
  graph.update({ advertisedServices: [{ name: "/read", providerIds: ["node"] }] });
  assert.deepEqual(graph.snapshot().get("srv /read")?.services, ["node"]);
  graph.update({ removedServices: ["/read"] });
  assert.equal(graph.snapshot().size, 0);
  off();
});
test("Primitive publishers reject out-of-range and incorrectly typed messages", () => {
  assert.equal(encodePublication("std_msgs/msg/UInt32", { data: -1 }), null);
  assert.equal(encodePublication("std_msgs/msg/Bool", { data: 1 }), null);
  assert.equal(encodePublication("std_msgs/msg/Bool", { data: true })?.[4], 1);
  assert.equal(
    new DataView(encodePublication("std_msgs/msg/Float64", { data: 1.25 })!.buffer).getFloat64(4, true),
    1.25,
  );
});
test("ROS depth preserves millimetres, stride, invalid pixels and pixel byte order", () => {
  const msg = new Uint8Array(44 + 8),
    view = new DataView(msg.buffer);
  view.setUint8(1, 1);
  view.setUint32(12, 1, true);
  view.setUint32(20, 1, true);
  view.setUint32(24, 2, true);
  view.setUint32(28, 6, true);
  msg.set(new TextEncoder().encode("16UC1"), 32);
  msg[38] = 1;
  view.setUint32(40, 4, true);
  view.setUint32(44, 4, true);
  view.setUint16(48, 1500, false);
  const frame = depthImage(msg, true);
  assert.equal(frame.read(0, 0), 1500);
  assert.ok(Number.isNaN(frame.read(1, 0)));
  assert.throws(() => depthImage(msg.subarray(0, 51), true));
  const img = { ...frame, frame: "optical" };
  const calib: import("./scene/camera").CameraCalib = {
    source: "camerainfo",
    width: 2,
    height: 1,
    frameId: "optical",
    k: [3, 0, 1, 0, 3, 0, 0, 0, 1],
    t: [],
    d: [],
    p: [6, 0, 1, 0, 0, 3, 0, 0, 0, 0, 1, 0],
  };
  const project = depthProjection(img, calib, false)!;
  assert.deepEqual(project(0, 0), [-0.5, 0, 1.5]);
  assert.equal(depthCloud(img, project).length, 7);
  assert.equal(depthProjection(frame, calib, false), undefined);
  assert.equal(depthProjection({ ...img, encoding: "mono16" }, calib, false), undefined);
  assert.equal(depthProjection(img, { ...calib, width: 3 }, false), undefined);
  assert.equal(depthProjection(img, { ...calib, d: [0.01] }, false), undefined);
  assert.deepEqual(depthProjection(img, { ...calib, d: [0.01] }, true)!(0, 0), [-0.25, 0, 1.5]);
  assert.equal(depthStep(1920, 1080), 3);
});
test("Annex B and hvcC agree with x265 Main and Main10, including emulation prevention", () => {
  // 64x48 testsrc2, checked with ffprobe. Both are HEVC level 30.
  for (const [spsHex, profile, compat, depth] of [
    ["42010101600000030090000003000003001ea02083165959ae4caf0168080000030008000003005040", 1, 6, 0],
    ["42010102200000030090000003000003001ea020831365959ae4caf0168080000003008000000504", 2, 4, 2],
  ] as const) {
    const sps = Buffer.from(spsHex, "hex");
    const bytes = [0, 0, 1, ...sps, 0, 0, 1, 38, 1, 5];
    const packet = annexB(Uint8Array.of(26, bytes.length, ...bytes, 34, 4, 104, 50, 54, 53), "protobuf");
    assert.ok(packet.key);
    const extra = Uint8Array.of(sps.length, 0, 0, 0, ...sps);
    assert.equal(packet.codec, "hev1." + profile + "." + compat + ".L30.90");
    const {codec, description:desc} = videoConfig(extra);
    assert.equal(packet.codec, codec);
    assert.deepEqual(
      [desc[1], desc[12], desc[16] & 3, desc[17] & 7, desc[18] & 7, desc[21]],
      [profile, 30, 1, depth, depth, 15],
    );
    assert.throws(() => videoConfig(extra.subarray(0, 8)));
  }
});

test("AVC configuration has exact parameter lengths and no phantom PPS or trailing bytes", () => {
  const input = Uint8Array.of(4,0,0,0, 0x67,0x42,0,0x1e, 2,0,0,0, 0x68,0x12);
  const {codec,description} = videoConfig(input);
  assert.equal(codec,"avc1.42001E");
  const header = [1,0x42,0,0x1e,0xff,0xe1,0,4,0x67,0x42,0,0x1e];
  assert.deepEqual([...description],[...header,1,0,2,0x68,0x12]);
  assert.deepEqual([...videoConfig(input.subarray(0,8)).description],[...header,0]);
  assert.throws(()=>videoConfig(new Uint8Array()));
});

import { trackAnalysis } from "./trackAnalysis.ts";

test("track overview reads only the index, counts shared tracks once and preserves nanoseconds", () => {
  const epoch = 1_800_000_000_000_000_001n;
  const topics = [7,8,9,10].map((id,i)=>({id,topic:"/"+id,encoding:"json",trackId:[4,4,2,-1][i]}));
  const source = {
    tracks_json:()=>JSON.stringify([{id:4,kind:"midrate",blocks:1},{id:2,kind:"video",blocks:2}]),
    track_totals:()=>BigUint64Array.from([
      4n, 3n, 275n, 600n, 150n, epoch, epoch + 20_000_001n,
      2n, 6n, 550n, 450n, 450n, epoch, epoch + 500_000_000n,
    ]),
    raw_message(){assert.fail("must not read data");},
  };
  const result = trackAnalysis(source, topics);
  assert.equal(result.bytes, 825);
  assert.equal(result.ratio, 1050/600);
  assert.deepEqual(result.unassigned,[topics[3]]);
  assert.deepEqual(result.tracks.map(t=>t.id),[2,4]);
  assert.equal(result.tracks[0].hz, 10);
  assert.equal(result.tracks[1].durationNs, 20_000_001n);
  assert.equal(result.tracks[1].hz, 2e9/20_000_001);
  assert.equal(result.tracks[1].ratio, 4);
  assert.deepEqual(result.tracks[1].topics,topics.slice(0,2));
});

test("track overview distinguishes unknown, empty, zero-span and invalid data", () => {
  const meta = [0,1,2,3].map(id=>({id,kind:"state",blocks:id===0?0:1}));
  const source = {
    tracks_json:()=>JSON.stringify(meta),
    track_totals:()=>BigUint64Array.from([
      0n,0n,0n,0n,0n,0n,0n,
      1n,2n,100n,50n,50n,4n,4n,
      2n,1n,100n,2n**64n-1n,50n,4n,4n,
      3n,2n,100n,50n,50n,4n,1n,
    ]),
  };
  const result = trackAnalysis(source, []);
  assert.equal(result.ratio, undefined);
  assert.deepEqual(result.tracks.map(r=>r.issues[0]),["noSpan","noRatio","invalid","noBlocks"]);
  assert.ok(result.tracks.every(r=>r.hz===undefined && r.issues.includes("noTopics")));
  assert.equal(result.tracks.at(-1).durationNs,undefined);
  assert.equal(trackAnalysis({...source,tracks_json:()=>"[]"},[]),undefined);
  assert.equal(trackAnalysis({...source,track_totals:()=>{ throw new Error("closed"); }},[]),undefined);
  assert.equal(trackAnalysis({tracks_json:()=>"[]"},[]),undefined);
  const empty = trackAnalysis({tracks_json:()=>"[]",track_totals:()=>new BigUint64Array()},[]);
  assert.deepEqual(empty.tracks,[]);
  assert.equal(empty.ratio,undefined);
});

import {filterEvents, overlap, ruleOf, signalRuns, timingAudit} from "./timeline/eventAudit.ts";
test("recording diagnostics span windows and identify repeated or regressing timestamps separately",()=>{
  const rows: unknown[]=[];
  const scan=timingAudit((...row)=>rows.push(row));
  scan([0,10,20,30]);
  scan([]);
  scan([60,70,70,69]);
  assert.deepEqual(rows,[[60,"gap",30],[70,"duplicate",0],[69,"reverse",-1]]);
});
test("event rules retain runs across pages and only join actual common intervals",()=>{
  assert.equal(ruleOf(" > 12"),undefined);
  assert.equal(ruleOf("bad field"),undefined);
  const one: any[]=[], two: any[]=[], result: any[]=[];
  const a=signalRuns(ruleOf("speed > 30 for 2 s")!,"/speed",v=>one.push(v));
  const b=signalRuns(ruleOf("force <= 2")!,"/pedal",v=>two.push(v));
  a.read({times:[0,1e9,2e9],values:[10,50,35]});
  a.read({times:[3e9,4e9,5e9],values:[39,null,55]});
  a.finish();
  b.read({times:[2e9,3e9,4e9],values:[2,1,3]});
  b.finish();
  overlap(one,two,e=>result.push(e));
  assert.equal(one.length,1);
  assert.equal(result.length,1);
  assert.equal(result[0].from,2e9);
  assert.equal(result[0].at,2e9);
  assert.equal(result[0].to,3e9);
  assert.equal(filterEvents(result,"  SPEED   pedal ").length,1);
  assert.equal(filterEvents(result,"other").length,0);
});

import {AuditLimit,auditWindows} from "./timeline/eventAudit.ts";
test("audit range planning skips empty epochs, partitions dense samples, stops on limit or abort",async()=>{
  const controller=new AbortController();
  let probes=0;
  const empty=()=>{probes++;return {blocks:0,messages:0,bytes:0};};
  for await (const _ of auditWindows(0,1.7e18,empty,controller.signal)) assert.fail("empty range");
  assert.equal(probes,1);
  const dense=(from:number,to:number)=>({blocks:1,messages:Math.ceil((to-from)/1e6),bytes:1024});
  const parts=[];
  for await (const part of auditWindows(0,60e9,dense,controller.signal)) parts.push(part);
  assert.equal(parts.length,4);
  assert.equal(parts[0].from,0);
  assert.equal(parts[3].to,60e9);
  assert.ok(parts.every((part,i)=>i===0 || part.from===parts[i-1].to));
  const stuck=()=>({blocks:1,messages:120000,bytes:300000});
  await assert.rejects(auditWindows(0,1.7e18,stuck,controller.signal).next(),AuditLimit);
  controller.abort();
  await assert.rejects(auditWindows(0,1e9,dense,controller.signal).next(),{name:"AbortError"});
});

import {matchGroups} from "./timeline/eventAudit.ts";
import {validCalibration,calibrationIntervals,transformIntervals} from "./timeline/spatialAudit.ts";
import {queryBatches,recordLine,UnsupportedQuery} from "./timeline/queryStream.ts";

test("signal groups prioritize intersections, retain alternatives and bound intermediate runs",()=>{
  const request={rules:[{},{},{},{join:"or"},{}],combine:"and"};
  const range=(from:number,to:number)=>({from,to,at:from,label:"value"});
  const rows=[[range(0,8)],[range(1,7)],[range(3,9)],[range(20,40)],[range(35,50)]];
  const matches=[];
  matchGroups(request,rows,e=>matches.push([e.from,e.to]),()=>assert.fail());
  assert.deepEqual(matches,[[3,7],[35,40]]);
  let exceeded=false;
  matchGroups(request,rows,()=>assert.fail(),()=>{exceeded=true;},0);
  assert.equal(exceeded,true);
});
test("TF expiry, disconnection, cycle, and static anchors follow the record clock",()=>{
  const w={stale:"old",disconnected:"lost",cycle:"loop"};
  const rows=[
    {at:0,parent:"base",child:"camera",fixed:true},
    ...[1,4,9].map(at=>({at,parent:"map",child:"base",fixed:false})),
    {at:10,parent:"camera",child:"base",fixed:false},
    {at:11,parent:"other",child:"base",fixed:false},
    {at:13,parent:"map",child:"base",fixed:false},
  ];
  const results=[];
  transformIntervals(rows,0,14,3,"map","camera",w,e=>results.push([e.from,e.to,e.label.split(" · ").pop()]));
  assert.deepEqual(results,[[0,1,"lost"],[7,9,"old"],[10,11,"loop"],[11,13,"lost"]]);
  const all=[];
  transformIntervals(rows,0,20,3,"","",w,e=>all.push([e.from,e.to]));
  assert.deepEqual(all,[[7,9],[16,20]]);
});
test("calibration validity starts at first sample and an invalid update revokes it",()=>{
  const c={width:800,height:600,K:[300,0,400,0,300,300,0,0,1]};
  assert.ok(validCalibration(c));
  assert.ok(!validCalibration({...c,K:[0,...c.K.slice(1)]}));
  assert.ok(!validCalibration({...c,D:[NaN]}));
  assert.ok(!validCalibration(undefined));
  const out=[];
  calibrationIntervals([{at:10,valid:true},{at:12,valid:false},{at:14,valid:true}],"/cam",0,20,
    {badCalibration:"bad",noCalibration:"missing"},e=>out.push([e.from,e.to,e.label]));
  assert.deepEqual(out,[[0,10,"/cam · missing"],[12,14,"/cam · bad"]]);
});
test("bounded queries preserve duplicate timestamps, raw epoch ns, payload integers and cancellation",async()=>{
  const origin=1700000000000000000n;
  const times=[...Array(2500).fill(origin),origin+256n,origin+257n,origin+512n];
  const ctl=new AbortController();
  const source={query_messages:(_id:number,a:number,b:number,expr:string,n:number)=>{
    const all=times.filter(t=>t>=BigInt(a) && t<=BigInt(b));
    const matched=all.filter(t=>!expr||t!==origin+256n).slice(0,n);
    return '{"total":'+all.length+',"messages":['+matched.map(t=>'{"t":'+t+',"size":2,"base64":"e30="}').join(",")+']}';
  }};
  const found=[];
  let total=0;
  for await(const batch of queryBatches(source,1,Number(origin),Number(origin+512n),"x",ctl.signal)) {
    total+=batch.total;
    found.push(...batch.rows.map(r=>r.ns));
  }
  assert.equal(total,times.length);
  assert.deepEqual(found,times.filter(t=>t!==origin+256n).map(String));
  const row={t:0,ns:String(origin+257n),size:2,base64:btoa('{"id":9007199254740993}')};
  assert.match(recordLine(row,Number(origin),"jsonl"),/1700000000000000257.*9007199254740993/);
  assert.match(recordLine(row,Number(origin),"csv"),/^1700000000000000257,0.000000257/);
  const broken={query_messages:()=>JSON.stringify({messages:[]})};
  await assert.rejects(queryBatches(broken,1,0,1,"x",ctl.signal).next(),UnsupportedQuery);
  const slow={queryReady:async()=>{ctl.abort();return '{"messages":[]}';}};
  await assert.rejects(queryBatches(slow,1,0,1,"",ctl.signal).next(),{name:"AbortError"});
});
test("query cap never silently truncates an unsplittable timestamp",async()=>{
  const ds={query_messages:(_id:number,_a:number,_b:number,_expr:string,n:number)=>
    JSON.stringify({messages:Array(n).fill({t:5,value:2})})};
  await assert.rejects(queryBatches(ds,1,5,5,"",new AbortController().signal).next(),AuditLimit);
});

import {readTeam, publishTeam} from "./teamIndex.ts";
test("refresh never retains edit access with a missing, changed or unknown role",async()=>{
  const original=globalThis.fetch;
  const path="/team/recordings.json";
  const current={url:"/samples/drive",tag:"",topics:[],start:0,end:10};
  try{
    const etag='"1"';
    globalThis.fetch=async()=>Response.json({format:catalogVersion,recordings:[]},{headers:{etag,"X-Traxis-Role":"editor"}});
    const editor=await readTeam(path);
    assert.equal(editor.etag,etag);
    for(const role of ["reader","unexpected",""]){
      globalThis.fetch=async(_,opts)=>{
        assert.notEqual(opts?.method,"PUT");
        const headers=new Headers({etag});
        if(role) headers.set("X-Traxis-Role",role);
        return new Response(null,{status:304,headers});
      };
      const updated=await readTeam(path,editor);
      assert.equal(updated.etag,"");
      assert.equal(updated.entries,editor.entries);
      await assert.rejects(publishTeam({...updated,etag},current),/readonly/);
    }
  }finally{globalThis.fetch=original;}
});

import {ruleGroups, ruleOf as groupedRule} from "./timeline/eventAudit.ts";
test("nested event rows preserve both overlapping alternatives and reject malformed groups",()=>{
  const rules=[{text:"((a > 0"},{text:"b > 0)",join:"or"},{text:"c > 0)"},{text:"d > 0",join:"or"}];
  assert.equal(groupedRule(rules[0].text)?.name,"a");
  assert.equal(groupedRule(rules[1].text)?.name,"b");
  assert.deepEqual(ruleGroups(rules,"and"),[[0,2],[1,2],[3]]);
  const row=(from,to,label)=>[{from,to,at:from,label}];
  const hits=[];
  matchGroups({rules,combine:"and"},[row(1,5,"a"),row(3,6,"b"),row(2,4,"c"),row(7,8,"d")],
    e=>hits.push([e.from,e.to,e.label]),()=>assert.fail());
  assert.deepEqual(hits,[[2,4,"a ∩ c"],[3,4,"b ∩ c"],[7,8,"d"]]);
  for(const text of ["a > 1)", "(a > 1", "a (> 2)", ")("])
    assert.equal(ruleGroups([{text}],"or"),undefined);
  assert.equal(ruleGroups(Array(9).fill({text:"a > 1"}),"and"),undefined);
});
