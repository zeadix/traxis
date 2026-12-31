import assert from "node:assert/strict";
import {test} from "node:test";
import { toBigEndianLengths } from "./codec-config.ts";
import { residentKey, startupCount, videoSpan } from "./videoSpan.ts";
import { readFileSync } from "node:fs";
import { initSync, XvpPackage } from "./wasm-pkg/xv_wasm.js";
import {PacketWindow, ReplaySession, visibleLeaves} from "./replaySession.ts";
import {openS3Session,parseS3Url,signRequest} from "./objectStore/sigv4.ts";
import {projectPoint} from "./scene/camera.ts";

test("visible tabs, first presentation and canceled subscribers", () => {
  assert.deepEqual(visibleLeaves({type:"split",direction:"row",children:["v",{type:"tabs",tabs:["x","p"],activeTabIndex:1}]}),["v","p"]);
  const q = new ReplaySession();
  let calls = 0;
  q.afterFirstFrames([1,2],()=>calls++);
  q.afterFirstFrames([1],()=>assert.fail())();
  q.presented(2);
  q.presented(2);
  assert.equal(calls,0);
  q.presented(1);
  assert.equal(calls,1);
});
test("temporary bucket session signs a range without storing secrets in the URL", async () => {
  const url = openS3Session("s3://demo/drive?ak=test&sk=sample&token=temp");
  assert.equal(url,"s3://demo/drive");
  const {headers} = await signRequest(parseS3Url(url)!, "GET",[1,3]);
  assert.equal(headers.range,"bytes=1-3");
  assert.equal(headers["x-amz-security-token"],"temp");
  assert.match(headers.authorization,/x-amz-security-token/);
  assert.equal(parseS3Url("s3://other/x")?.secretKey,null);
});
test("project center, radial distortion and negative depth", () => {
  const c: import("./scene/camera.ts").CameraCalib = {width:640,height:360,k:[500,0,320,0,500,180,0,0,1], t:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],model:"plumb_bob",d:[0.1],source:"camerainfo",frameId:"optical"};
  assert.equal(projectPoint(c,[0,0,1]).u,320);
  assert.equal(projectPoint(c,[1,0,2]).u,576.25);
  assert.equal(projectPoint(c,[0,0,-1]).visible,false);
});

import {DecoderDrift, playbackGate} from "./playbackGate.ts";
test("views sharing a track release only their own waits", async () => {
  const a = Symbol(), b = Symbol();
  playbackGate.reset();
  playbackGate.wait(1,a);
  playbackGate.wait(1,b);
  playbackGate.ready(a);
  assert.equal(playbackGate.hasPendingFrames(), true);
  await new Promise(resolve => setTimeout(resolve,150));
  assert.equal(playbackGate.tick(1),true);
  playbackGate.ready(b);
  assert.equal(playbackGate.hasPendingFrames(), false);
  assert.equal(playbackGate.tick(1),false);
});

test("a painted previous exposure retires only its own wait, without hiding the outstanding frame", t => {
  let now=0;
  t.mock.method(performance,"now",()=>now);
  const view=Symbol();
  playbackGate.reset();
  t.after(()=>playbackGate.reset());
  playbackGate.wait(1,view,0);
  now=99;
  playbackGate.wait(1,view,33_333);
  now=130;
  playbackGate.paintedPrevious(view,-1);
  assert.ok(playbackGate.tick(1));
  playbackGate.paintedPrevious(view,0);
  assert.ok(playbackGate.hasPendingFrames());
  assert.equal(playbackGate.tick(1),false);
  now=220;
  playbackGate.paintedPrevious(view,0);
  assert.ok(playbackGate.tick(1)); // time since issue, not since paint
  playbackGate.wait(1,view,100_000);
  playbackGate.paintedPrevious(view,33_333);
  assert.ok(playbackGate.tick(1)); // no credit across missing exposures
  playbackGate.wait(1,view);
  playbackGate.paintedPrevious(view,100_000);
  assert.ok(playbackGate.tick(1)); // seek or an unindexed source
});

test("resync previews do not rewind a paused or advancing track within the same GOP", () => {
  const track = new ReplaySession().track(1);
  const leave = track.join({promote() {}, receive(f) { f.close(); }, error() {}});
  const frame = {timestamp: 2_266_666, clone() { return this; }, close() {}};
  assert.equal(track.canPreviewKeyframe(2_000_000, 2_400_000), true);
  track.publish(frame as unknown as VideoFrame);
  assert.equal(track.canPreviewKeyframe(2_000_000, 2_400_000), false);
  assert.equal(track.canPreviewKeyframe(2_000_000, frame.timestamp), false);
  assert.equal(track.canPreviewKeyframe(3_000_000, 3_200_000), true);
  assert.equal(track.canPreviewKeyframe(2_000_000, 2_100_000), true);
  leave();
  assert.equal(track.canPreviewKeyframe(2_000_000, 2_400_000), true);
});

test("mirrors join paused, promote once and release the last retained frame", () => {
  const session = new ReplaySession();
  const track = session.track(5);
  assert.notEqual(track,session.track(6));
  let open=0;
  function frame() {
    ++open;
    return { clone: frame, close(){--open;} } as unknown as VideoFrame;
  }
  const events:string[]=[];
  const view=(id:string)=>({
    promote(){events.push("lead"+id);},
    receive(f:VideoFrame){events.push("draw"+id);f.close();},
    error(){events.push("fail"+id);}
  });
  const a=track.join(view("a"));
  assert.equal(track.currentFrame(), undefined);
  track.publish(frame(), "avc1.test");
  const paused = track.currentFrame()!;
  assert.equal(track.codec, "avc1.test");
  assert.equal(open, 2);
  paused.close();
  const b=track.join(view("b"));
  assert.equal(open,1);
  a(); a();
  track.publish(frame());
  b();
  assert.equal(track.currentFrame(), undefined);
  assert.equal(track.codec, undefined);
  assert.equal(open,0);
  assert.deepEqual(events,["leada","drawa","drawb","leadb","drawb"]);
});

test("synchronous views borrow the latest frame while mirrors and paused captures own clones", () => {
  const track=new ReplaySession().track(1);
  let live=0, clones=0;
  const frame=(timestamp:number):VideoFrame=>{
    live++;
    let closed=false;
    return {timestamp,clone(){assert.ok(!closed);clones++;return frame(timestamp);},
      close(){assert.ok(!closed);closed=true;live--;}} as VideoFrame;
  };
  const direct:VideoFrame[]=[], owned:VideoFrame[]=[];
  const base={promote(){},error(){},receive(f:VideoFrame){owned.push(f);}};
  const leave=track.join({...base,borrow(f){direct.push(f);return true;}});
  const first=frame(1);
  track.publish(first);
  assert.equal(direct[0],first);
  assert.equal(clones,0);
  const mirror=track.join({...base,borrow(){return false;}});
  const capture=track.currentFrame()!;
  const next=frame(2);
  track.publish(next);
  assert.equal(direct[1],next);
  assert.equal(clones,3);
  assert.notEqual(owned[1],next);
  assert.deepEqual(owned.map(f=>f.timestamp),[1,2]);
  leave();
  mirror();
  assert.equal(live,3);
  capture.close();
  for (const f of owned) f.close();
  assert.equal(live,0);
});

import {TopicGraph} from "./ros/topicGraph.ts";
test("topology deltas, removal and subscriptions scoped to mounted panels",()=>{
  const graph=new TopicGraph();
  const calls:boolean[]=[];
  const detach=graph.attach(on=>calls.push(on));
  const a=graph.subscribe(()=>{});
  const b=graph.subscribe(()=>{});
  graph.update({publishedTopics:[{name:"/test",publisherIds:["source"]}]});
  graph.update({subscribedTopics:[{name:"/test",subscriberIds:["sink"]}]});
  assert.deepEqual(graph.snapshot().get("/test"),{publishers:["source"],subscribers:["sink"]});
  graph.update({removedTopics:["/test"]});
  assert.equal(graph.snapshot().size,0);
  a();
  assert.deepEqual(calls,[true]);
  b();
  assert.deepEqual(calls,[true,false]);
  detach();
});

test("wall packets are bounded, single-use and invalidated on a discontinuity", () => {
  const window = new PacketWindow();
  const packet = (pts: number, size = 4) => ({ pts, bytes: new Uint8Array(size), isKey: false });
  window.fill(23, Array.from({ length: 10 }, (_, n) => packet(n)));
  for (let n = 0; n < 7; n++) assert.equal(window.take(23 + n)?.pts, n);
  assert.equal(window.take(30), undefined);
  window.fill(42, [packet(1, 600000), packet(2, 600000)]);
  assert.equal(window.take(42)?.pts, 1);
  assert.equal(window.take(43), undefined);
  window.fill(5, [packet(7), packet(8)]);
  assert.equal(window.take(6), undefined);
  assert.equal(window.take(5), undefined);
  window.fill(5, [packet(7)]);
  window.clear();
  assert.equal(window.take(5), undefined);
  window.fill(0, []);
  assert.equal(window.take(0), undefined);
});


test("staged startup packets share a single budget and cannot refill after a seek", async () => {
  const window = new PacketWindow();
  const packet = (pts: number, size = 4) => ({ pts, bytes: new Uint8Array(size), isKey: false });
  window.fill(1, [packet(1), packet(2)]);
  const tail = Promise.withResolvers<ReturnType<typeof packet>[]>();
  window.start(3, () => tail.promise, true);
  window.fill(2, [packet(2)]); // a clock adopted the prefix while the tail was in flight
  assert.equal(window.pending(3), tail.promise);
  tail.resolve([packet(3, 600000), packet(4, 600000)]);
  await tail.promise;
  assert.equal(window.pending(3), undefined);
  assert.equal(window.take(2)?.pts, 2);
  assert.equal(window.take(3)?.pts, 3);
  assert.equal(window.take(4), undefined);
  const stale = window.start(4, async () => [packet(4)], true);
  window.clear();
  window.fill(3, [packet(30)]);
  await stale;
  assert.equal(window.take(3)?.pts, 30);
  assert.equal(window.take(4), undefined);
});

test("overlapping clocks share only the current worker request and abandon it on seek", async () => {
  const window = new PacketWindow();
  const old = Promise.withResolvers<never[]>();
  const fresh = Promise.withResolvers<never[]>();
  assert.equal(window.start(14, () => old.promise), old.promise);
  assert.equal(window.pending(15), undefined);
  assert.equal(window.start(14, () => assert.fail("duplicate RPC")), old.promise);
  window.clear();
  assert.equal(window.pending(14), undefined);
  window.start(14, () => fresh.promise);
  old.resolve([]);
  await old.promise;
  assert.equal(window.pending(14), fresh.promise);
  fresh.resolve([]);
  await fresh.promise;
  assert.equal(window.pending(14), undefined);
  await assert.rejects(window.start(14, async () => { throw Error("expired"); }), /expired/);
  assert.equal(window.pending(14), undefined);
});

test("a startup prefix may return the first ready delta or extend only inside the same missing pages", () => {
  const index = {
    gop_range_for_frame: () => JSON.stringify({path:"a",offset:0,length:256}),
    gop_first_frame: (i:number) => i < 7 ? 0 : 7,
    frame_range_for_frame: (i:number) => JSON.stringify({path:"a",offset:32 * i,length:32}),
  };
  const missing = (resident:number) => ({
    missing_pages: (_:string, off:number, len:number) => off + len <= resident ? "[]" : "[1]",
  });
  const count = (resident:number, first:number, last=6, end=8) =>
    startupCount(missing(resident), videoSpan(index, first), first, 3 - first, end, last, first===0);
  // A flushed decoder first needs the key, then at least one delta.
  assert.equal(count(64,0), 2);
  assert.equal(count(64,1), 1);
  assert.equal(count(96,0), 3);
  assert.equal(count(96,1), 2);
  assert.equal(count(160,0), 5);
  assert.equal(count(160,1), 4);
  const overlapping = {...index,
    gop_range_for_frame: () => JSON.stringify({path:"a",offset:0,length:256*1024}),
    frame_range_for_frame: () => JSON.stringify({path:"a",offset:0,length:256*1024}),
  };
  assert.equal(startupCount(missing(Infinity),videoSpan(overlapping,0),0,3,8,6,true),4);
  assert.equal(count(224,0), 7);
  assert.equal(count(224,1), 6);
  assert.equal(count(32,0), 7);
  assert.equal(count(32,1), 6);
  assert.equal(count(224,1,7), 2); // would cross the GOP
  assert.equal(count(224,1,6,6), 2); // would cross the track
  assert.equal(count(224,0,8), 3); // outside the packet budget
  const offsets = {...index, frame_range_for_frame: (i:number) => index.frame_range_for_frame(i > 2 ? 9 : i)};
  assert.equal(startupCount(missing(256),videoSpan(offsets,0),0,3,8,6,true),3);
});

test("a speculative GOP waits for sibling prefixes, but no camera can block later playback", async () => {
  const session = new ReplaySession();
  const finish = session.beginPrefix();
  const cancel = session.beginPrefix();
  let released = false;
  const waiting = finish().then(() => { released = true; });
  void finish(); // Already released or unmounted
  await Promise.resolve();
  assert.equal(released,false);
  await cancel();
  await waiting;
  assert.equal(released,true);

  const first = session.beginPrefix();
  const stalled = session.beginPrefix();
  await first(); // shared deadline fires
  const next = session.beginPrefix(), sibling = session.beginPrefix();
  released = false;
  const second = next().then(() => { released=true; });
  await stalled(); // completion in the old generation cannot release another batch
  assert.equal(released,false);
  await sibling();
  await second;
  assert.ok(released);
});

test("wall range covers decode dependencies, respects GOP bounds and rejects damaged offsets", () => {
  const group = {path:"group", offset:200, length:500};
  const spans = [220, 370, 250, 710];
  const index = {
    gop_range_for_frame: () => JSON.stringify(group),
    frame_range_for_frame: (i:number) => JSON.stringify({path:"group", offset:spans[i], length:50}),
    gop_first_frame: (i:number) => i < 4 ? 0 : 4,
  };
  const range = videoSpan(index, 0);
  assert.deepEqual(range.through(2), {path:"group", offset:220, length:200});
  assert.deepEqual(range.batch(3, 8), range.through(2));
  assert.equal(range.batch(5, 8), undefined); // crosses a GOP
  assert.equal(range.batch(3, 2), undefined); // past the track
  assert.throws(() => range.batch(4, 8), RangeError);
  assert.deepEqual(range.through(4), group);
  assert.deepEqual(range.through(500), group);
  assert.throws(() => range.frame(3), RangeError);
  assert.throws(() => range.through(3), RangeError);
  assert.throws(() => range.frame(6), RangeError);
  group.path = "";
  assert.throws(() => videoSpan(index,0).frame(0), RangeError);
});

test("partial pages of the public drive decode to exactly the full GOP packet bytes", () => {
  const read = (file:string) => readFileSync(new URL("../public/samples/drive/" + file, import.meta.url));
  initSync({ module: readFileSync(new URL("./wasm-pkg/xv_wasm_bg.wasm", import.meta.url)) });
  const full = new XvpPackage(read("index.bin"));
  const sparse = new XvpPackage(read("index.bin"));
  try {
    const videos = JSON.parse(full.tracks_json()).filter(t => t.kind === "video" && t.frames > 2);
    assert.ok(videos.length);
    let partial = 0;
    for (const {id} of videos) {
      const first = full.frame_first(id);
      const group = JSON.parse(full.gop_range_for_frame(first));
      const payload = read(group.path);
      full.add_pack(group.path, payload);
      const last = first + 2;
      const range = videoSpan(sparse, first).through(last);
      const page = 4096;
      const begin = Math.floor(range.offset / page);
      const stop = Math.ceil((range.offset + range.length) / page);
      sparse.declare_pack(group.path, payload.length, page);
      sparse.add_pack_pages(group.path, begin, payload.subarray(begin * page, stop * page));
      if (stop * page < group.offset + group.length) {
        partial++;
        assert.throws(() => sparse.video_frame(id, first));
      }
      for (let i = first; i <= last; i++) {
        assert.deepEqual(sparse.video_frame_alone(i), full.video_frame(id, i));
      }
    }
    assert.ok(partial > 0);
  } finally {
    full.free();
    sparse.free();
  }
});

import { DecodeWindow, largeVideoKey } from "./decodeWindow.ts";

test("only large resident keys get a third HD slot within the normal pressure and time caps", () => {
  const size = (value:string) => largeVideoKey({frame_range_for_frame(key) {
    assert.equal(key,30);
    return value;
  }},30);
  assert.equal(size('{"length":65535}'), false);
  assert.equal(size('{"length":"65536"}'), false);
  assert.equal(size('{"length":9007199254740992}'), false);
  assert.equal(size('broken'), false);
  assert.ok(size('{"length":65536}'));
  const pending = new DecodeWindow();
  pending.submit(28, 1_866_666, ()=>{});
  pending.submit(29, 1_933_333, ()=>{});
  const hd = 1920*1080;
  const eligible = (slots:number, pixels=hd, decoded=1_800_000, key=true) =>
    pending.canSubmit(30, 2_000_000, 1_800_000, pixels, decoded, 0, slots, key);
  assert.equal(eligible(3,hd,1_800_000,false),false);
  assert.ok(eligible(3));
  assert.equal(eligible(2),false);
  assert.equal(eligible(1),false);
  assert.equal(eligible(3,0),false);
  assert.equal(eligible(3,hd*4),false);
  assert.equal(eligible(3,hd,1_779_999),false);
  pending.submit(30, 2_000_000, ()=>{});
  assert.equal(pending.canSubmit(31,2_066_666,1_866_666,hd,1_866_666,0,3,true),false);
});

test("fast decoder callbacks reduce long lookahead only until the next slow frame or seek", () => {
  const pressure=new ReplaySession().pressure;
  const lane=Symbol();
  const deliver=(timestamp:number, ms:number)=>{
    pressure.submit(lane,{decode(){}},{timestamp} as EncodedVideoChunk,0);
    pressure.output(lane,timestamp,ms);
  };
  for (let i=0; i<7; i++) deliver(i,20);
  pressure.output(lane,20,1); // unknown output
  assert.ok(pressure.needsThird(lane,100_000));
  deliver(7,41);
  assert.equal(pressure.needsThird(lane,100_000),false);
  assert.ok(pressure.needsThird(lane,50_000));
  assert.ok(pressure.needsThird(Symbol(),100_000));
  deliver(8,42);
  assert.ok(pressure.needsThird(lane,100_000));
  for (let i=9; i<17; i++) deliver(i,10);
  assert.equal(pressure.needsThird(lane,100_000),false);
  pressure.reset(lane);
  assert.ok(pressure.needsThird(lane,100_000));
});

test("nine aligned cameras restore three speculative windows per tick without starving a lane", () => {
  const pressure = new ReplaySession().pressure;
  const lanes=Array.from({length:9},()=>Symbol());
  for (const lane of lanes) {
    pressure.submit(lane,{decode(){}},{timestamp:0} as EncodedVideoChunk,0);
    pressure.output(lane,0,5);
  }
  const restored=new Set<symbol>();
  for (let i=0;i<3;i++) {
    const eligible=lanes.filter(lane=>pressure.allowThird(lane,i,true,true));
    assert.equal(eligible.length,3);
    for (const lane of eligible) restored.add(lane);
    assert.ok(lanes.every(lane=>!pressure.allowThird(lane,i,false,true)));
  }
  assert.equal(restored.size,9);
  assert.ok(lanes.every(lane=>pressure.allowThird(lane,0,true,false,35)));
  const lane=lanes[0];
  pressure.submit(lane,{decode(){}},{timestamp:1} as EncodedVideoChunk,10);
  pressure.submit(lane,{decode(){}},{timestamp:2} as EncodedVideoChunk,11);
  assert.ok(!pressure.allowThird(lane,0,true,true,35));
  assert.ok(pressure.allowThird(lane,0,false,false,35)); // steady refill is not expansion
  assert.ok(pressure.allowThird(lane,0,true,true,1012)); // expired callbacks do not starve a lane
  pressure.output(lane,1,35);
  assert.ok(pressure.allowThird(lane,0,true,true,35));
  pressure.output(lane,2,55);
  for (let i=1; i<=24; i++) {
    pressure.submit(lane,{decode(){}},{timestamp:i} as EncodedVideoChunk,100*i);
    pressure.output(lane,i,100*i+10);
    assert.equal(pressure.needsThird(lane,100_000),i<24);
  }
  for (const lane of lanes.slice(0,4)) pressure.reset(lane);
  assert.ok(pressure.allowThird(lanes[4],0,false,true));
});

test("sustained multi-camera backlog reduces only speculation, with a staged recovery", () => {
  const pressure = new ReplaySession().pressure;
  const other = new ReplaySession().pressure;
  const lanes = Array.from({length:9}, () => Symbol());
  const chunk = (timestamp:number) => ({timestamp} as EncodedVideoChunk);
  let submitted = 0;
  const decoder = {decode() { ++submitted; }};
  for (let step = 0; step < 2; step++) {
    const now = step * 200;
    for (const lane of lanes) {
      pressure.submit(lane, decoder, chunk(step * 2), now);
      pressure.submit(lane, decoder, chunk(step * 2 + 1), now + 10);
    }
    for (const lane of lanes) pressure.output(lane, step * 2, now + 165);
    for (const lane of lanes) pressure.output(lane, step * 2 + 1, now + 175);
    assert.equal(pressure.limit(now + 180), step ? 1 : 3);
  }
  const limit = pressure.limit(400);
  const pending = new DecodeWindow();
  pending.noteLate();
  pending.submit(88,5_866_666,()=>{});
  assert.equal(pending.canSubmit(89,5_933_333,5_800_000,1920*1080,5_800_000,0,limit),false);
  assert.equal(pending.canSubmit(0,0,5_800_000,1920*1080,5_800_000,6_000_000,limit),true);
  assert.equal(pending.canSubmit(0,0,5_800_000,1920*1080,5_800_000,6_100_000,limit),false);
  // Neither demand work nor another source is stalled by a reduced window.
  pressure.submit(lanes[0], decoder, chunk(9), 410);
  assert.equal(submitted,37);
  assert.equal(other.limit(410),3);
  assert.equal(pressure.limit(2000),2);
  assert.equal(pressure.limit(3500),3);
});

test("slow isolated tracks, paused producers, failures and stale output do not throttle new views", () => {
  const pressure = new ReplaySession().pressure;
  const lanes = Array.from({length:9}, () => Symbol());
  const decoder = {decode() {}};
  const fail = {decode() { throw Error("decode failed"); }};
  const packet = (timestamp:number) => ({timestamp} as EncodedVideoChunk);
  const tick = (ms:number, slow:number) => {
    for (const lane of lanes) {
      pressure.submit(lane,decoder,packet(ms),ms);
      pressure.submit(lane,decoder,packet(ms+1),ms);
    }
    for (const lane of lanes.slice(0,slow)) pressure.output(lane,ms,ms+175);
  };
  tick(0,1);
  tick(200,1);
  assert.equal(pressure.limit(380),3);
  tick(1500,9);
  tick(1700,9);
  assert.equal(pressure.limit(1880),1);
  for (const lane of lanes) pressure.reset(lane);
  for (const lane of lanes) {
    assert.throws(()=>pressure.submit(lane,fail,packet(8),1900),/decode failed/);
    pressure.output(lane,8,2100);
    pressure.output(lane,1701,2150);
  }
  assert.equal(pressure.limit(2200),3);
});

test("decoder lookahead respects the clock, surface budget and GOP order", () => {
  const pending = new DecodeWindow();
  const pixels = 1920*1080;
  assert.ok(pending.canSubmit(1, 66_666, 0, pixels));
  pending.submit(1, 66_666, () => {});
  assert.equal(pending.canSubmit(2, 133_333, 0, pixels*4), false);
  assert.equal(pending.canSubmit(2, 133_333, 0, 0), false);
  assert.equal(pending.canSubmit(3, 200_000, 0, pixels), false);
  assert.equal(pending.canSubmit(2, 66_666, 0, pixels), false);
  assert.equal(pending.canSubmit(2, 300_000, 0, pixels), false);
  assert.ok(pending.canSubmit(2, 133_332, 0, pixels));
  pending.submit(2, 133_332, () => {});
  assert.equal(pending.canSubmit(3, 200_000, 0, pixels), false);
  let closed = 0;
  const surface = (timestamp:number) => ({timestamp,close(){closed++;}} as VideoFrame);
  assert.equal(pending.retain(surface(0)), false);
  assert.equal(pending.retain(surface(66_666)), true);
  assert.equal(pending.retain(surface(2*66_666)), true);
  const frame = pending.take(2)?.frame;
  assert.equal(frame?.timestamp, 2*66_666);
  assert.equal(closed, 1);
  frame?.close();
  pending.submit(3, 3*66_666, () => {});
  assert.equal(pending.take(3)?.frame, undefined);
  assert.equal(pending.retain(surface(3*66_666)), false);
  pending.clear();
  assert.equal(closed, 2);
});

test("only late outputs allow a third HD surface, within the same time limit", () => {
  const pending = new DecodeWindow();
  const room = (i: number) => pending.canSubmit(i, i * 50_000, 0, 1920 * 1080);
  pending.submit(0, 0, () => {});
  pending.take(0);
  pending.submit(1, 50_000, () => {});
  pending.submit(2, 100_000, () => {});
  assert.ok(room(3));
  assert.equal(pending.canSubmit(3, 225_000, 0, 1920 * 1080), false);
  assert.equal(pending.canSubmit(3, 150_000, 0, 3840 * 2160), false);
  pending.submit(3, 150_000, () => {});
  assert.equal(room(4), false);
  pending.clear();
  pending.submit(1, 50_000, () => {});
  pending.submit(2, 100_000, () => {});
  assert.equal(room(3), false);
});

test("decoder backlog counts against lookahead until callbacks catch up", () => {
  const pending = new DecodeWindow();
  const pixels = 1920 * 1080;
  const target = 1_000_000;
  assert.ok(pending.canSubmit(16, 1_066_666, target, pixels, -Infinity));
  assert.equal(pending.canSubmit(16, 1_066_666, target, pixels, 800_000), false);
  assert.ok(pending.canSubmit(16, 1_066_666, target, pixels, 866_666));
  pending.submit(16, 1_066_666, () => {});
  assert.equal(pending.canSubmit(17, 1_133_333, target, pixels, 866_666), false);
  assert.ok(pending.canSubmit(17, 1_133_333, target, pixels, 933_333));
  assert.equal(pending.canSubmit(17, 1_250_000, target, pixels, 1_066_666), false);
  assert.equal(pending.take(16)?.pts, 1_066_666);
});

test("failed submission preserves earlier output and a seek clears all future frames", () => {
  const pending = new DecodeWindow();
  let closed = 0;
  pending.submit(7, 700, () => {});
  assert.throws(() => pending.submit(8,800,() => { throw Error("decode"); }), /decode/);
  assert.equal(pending.retain({timestamp:800} as VideoFrame), false);
  assert.ok(pending.retain({timestamp:700,close(){closed++;}} as VideoFrame));
  assert.equal(pending.take(1), undefined);
  assert.equal(pending.take(7), undefined);
  pending.clear();
  assert.equal(closed, 1);
});

test("decoder jitter is repaid only after every camera has finished, and never after buffering", () => {
  const drift = new DecoderDrift();
  drift.hold(40, true);
  assert.equal(drift.resume(25, true), 0);
  assert.equal(drift.resume(80, false), 0);
  assert.equal(drift.resume(25, false), 1);
  assert.equal(drift.resume(50, false), 2);
  for (let i = 0; i < 37; i++) assert.equal(drift.resume(25,false), 1);
  assert.equal(drift.resume(25, false), 0);
  drift.hold(40, true);
  drift.hold(10, false);
  assert.equal(drift.resume(25, false), 0);
  drift.hold(245, true);
  drift.hold(20, true);
  assert.equal(drift.resume(25, false), 0);
  drift.hold(100, true);
  drift.reset();
  assert.equal(drift.resume(25, false), 0);
});

test("loop prefetch follows active producers, ignores hidden tracks and leaves misses to playback", async () => {
  const session = new ReplaySession();
  const requests: number[] = [];
  let indexes = 0;
  const index = () => { indexes++; return { 0: 0, 1: 10, 2: -1, 3: 30 }; };
  const source = {async warmVideo(i: number) {
    requests.push(i);
    if (i === 30) throw new Error("expired");
  }};
  const view = {receive() {}, promote() {}, error() {}};
  session.track(1);
  session.warmLoop(source, index);
  assert.equal(indexes, 0);
  const leave = session.track(0).join(view);
  const other = session.track(0).join({...view});
  session.track(2).join(view);
  const close = session.track(3).join(view);
  session.warmLoop({}, index);
  session.warmLoop(source, index);
  assert.equal(indexes, 1);
  assert.deepEqual(requests, [0,30]);
  leave();
  close();
  session.warmLoop(source, index);
  other();
  session.warmLoop(source, index);
  assert.deepEqual(requests, [0,30,0]);
});

test("speculative GOP boundary checks residency, bounds and key status before reading", () => {
  let reads = 0, missing = true;
  const index = {
    frame_first: () => 8, frame_count: () => 6, frame_pts: () => 88_000,
    gop_first_frame: (i:number) => i < 11 ? 8 : 11,
    peek_video_keyframe: () => { reads++; return missing ? undefined : Uint8Array.of(1); },
  };
  assert.equal(residentKey(index, 1, 11), undefined);
  missing = false;
  for (const i of [7,9,12,14]) assert.equal(residentKey(index, 1, i), undefined);
  assert.equal(reads, 1);
  assert.deepEqual(residentKey(index, 1, 11), {bytes:Uint8Array.of(1),pts:88_000,isKey:true});
  assert.equal(reads, 2);
  assert.deepEqual(residentKey(index, 1, 8), {bytes:Uint8Array.of(1),pts:88_000,isKey:true});
  assert.equal(reads, 3);
});

test("resident handoff only copies a contiguous prefix from the same track and GOP", () => {
  const seen:number[] = [];
  const index = {
    frame_first:()=>30,frame_count:()=>6,frame_pts:(i:number)=>i*1e6,
    gop_first_frame:(i:number)=>i<34 ? 30 : 34,
    peek_video_keyframe:()=>Uint8Array.of(1),
    peek_video_delta:(i:number)=>{seen.push(i);return Uint8Array.of(i);},
  };
  assert.equal(residentKey(index,1,30)?.deltas,undefined);
  assert.equal(residentKey({...index,peek_video_keyframe:()=>undefined},1,30,true),undefined);
  assert.deepEqual(seen,[]);
  const handoff = residentKey(index,1,30,true);
  assert.deepEqual(handoff?.deltas?.map(p=>[p.pts,p.isKey,p.exclusive,p.bytes[0]]),
    [31,32,33].map(i=>[i*1e6,false,true,i]));
  assert.equal(residentKey(index,1,34,true)?.deltas?.length,1);
  assert.deepEqual(seen,[31,32,33,35]);
  for (const miss of [()=>undefined,()=>{throw Error("unavailable metadata");}]) {
    const partial=residentKey({...index,peek_video_delta:(i:number)=>i===32?miss():Uint8Array.of(i)},1,30,true);
    assert.equal(partial?.isKey,true);
    assert.deepEqual(partial?.deltas?.map(p=>p.pts),[31e6]);
  }
});

test("resident handoff stays within seven deltas and a combined MiB", () => {
  const index = {
    frame_first:()=>0,frame_count:()=>24,frame_pts:(i:number)=>i*1e6,gop_first_frame:()=>0,
    peek_video_keyframe:()=>Uint8Array.of(1),
    peek_video_delta:()=>new Uint8Array(32),
  };
  assert.equal(residentKey(index,1,0,true)?.deltas?.length,7);
  const budgets:number[]=[];
  const key=residentKey({...index,peek_video_keyframe:()=>new Uint8Array(1024*1024-45),
    peek_video_delta:(_i:number,remaining:number)=>{
      budgets.push(remaining);
      return new Uint8Array(32);
    }},1,0,true);
  assert.equal(key?.deltas?.length,1);
  assert.deepEqual(budgets,[45,13]);
});

test("packet conversion consumes only single-owner whole buffers", () => {
  const input = Uint8Array.of(2,0,0,0,74,9,1,0,0,0,8);
  const expected = Uint8Array.of(0,0,0,2,74,9,0,0,0,1,8);
  assert.deepEqual(toBigEndianLengths(input), expected);
  assert.deepEqual(toBigEndianLengths(input), expected);
  const tail = toBigEndianLengths(input.subarray(6), true);
  assert.notEqual(tail.buffer, input.buffer);
  assert.deepEqual(tail, expected.subarray(6));
  assert.equal(toBigEndianLengths(input, true), input);
  assert.deepEqual(input, expected);
  assert.deepEqual(toBigEndianLengths(new Uint8Array()), new Uint8Array());
  assert.throws(() => toBigEndianLengths(Uint8Array.of(1,0,0)), RangeError);
  assert.throws(() => toBigEndianLengths(Uint8Array.of(9,0,0,0,8)), RangeError);
});

test("the next lap shares the surface and time budget without publishing its IDR early", () => {
  const pending = new DecodeWindow();
  const pixels = 1920 * 1080;
  const closed: number[] = [];
  const output = (timestamp: number) => assert.ok(pending.retain({
    timestamp, close: () => closed.push(timestamp),
  } as VideoFrame));
  pending.submit(89, 5_933_333, () => output(5_933_333));
  assert.equal(pending.canSubmit(0, 0, 5_866_666, pixels * 4, 5_866_666, 6_000_000), false);
  assert.equal(pending.canSubmit(0, 0, 5_866_666, pixels, 5_700_000, 6_000_000), false);
  assert.ok(pending.canSubmit(0, 0, 5_866_666, pixels, 5_866_666, 6_000_000));
  pending.submit(0, 0, () => output(0), true);
  const last = pending.take(89);
  assert.equal(last?.frame?.timestamp, 5_933_333);
  last?.frame?.close();
  assert.ok(pending.hasLoopKey);
  assert.equal(pending.canSubmit(1, 66_667, 0, pixels), false);
  const first = pending.take(0, true);
  assert.equal(first?.frame?.timestamp, 0);
  first?.frame?.close();
  assert.equal(pending.hasLoopKey, false);
  pending.submit(0, 0, () => output(0), true);
  assert.equal(pending.take(0), undefined); // manual seek
  assert.throws(() => pending.submit(0, 0, () => { output(0); throw Error("reset"); }, true));
  pending.clear();
  assert.deepEqual(closed, [5_933_333, 0, 0, 0]);
});

test("the shared loop deadline is bounded, releases on arrival and ignores disposed views", () => {
  const slot = new DecodeWindow();
  const other = new DecodeWindow();
  const prime = (q: DecodeWindow) => {
    q.submit(0,0,()=>{},true);
    playbackGate.watchLoop(q);
  };
  playbackGate.reset();
  assert.equal(playbackGate.deferLoop(800, 16, 1),false);
  prime(slot);
  prime(other);
  assert.equal(playbackGate.deferLoop(900, 16, 1),true);
  slot.clear();
  assert.equal(playbackGate.deferLoop(1000, 16, 1),true);
  assert.equal(playbackGate.deferLoop(1020, 16, 1),false);
  other.clear();
  prime(slot);
  assert.equal(playbackGate.deferLoop(1500, 16, 1),true);
  slot.retain({timestamp:0,close(){}} as VideoFrame);
  assert.equal(playbackGate.deferLoop(1516, 16, 1),false);
  slot.clear();
  prime(other);
  playbackGate.clearLoop();
  assert.equal(playbackGate.deferLoop(1600, 16, 1),false);
  other.clear();
  playbackGate.reset();
});

test("the loop barrier covers a cache probe and a full decoder queue until its IDR arrives", async () => {
  playbackGate.reset();
  const pending = new DecodeWindow();
  const noHit = new DecodeWindow();
  const onTime = new DecodeWindow();
  for (const view of [pending,noHit,onTime]) {
    view.probingLoop = true;
    playbackGate.watchLoop(view);
  }
  assert.equal(playbackGate.deferLoop(100, 16, 1), true);
  noHit.endProbe();
  assert.equal(noHit.waitingForLoop, false);
  let closed = 0;
  const output = () => ({ timestamp:0, close() { closed++; } }) as VideoFrame;
  onTime.submit(0, 0, () => onTime.retain(output()), true);
  onTime.endProbe();
  assert.equal(onTime.waitingForLoop, false);
  const room = (last: number) => pending.canSubmit(0, 0, 5_933_333, 1920*1080, last, 5_980_000);
  assert.equal(room(5_733_333), false);
  const ready = pending.nextOutput();
  assert.equal(playbackGate.deferLoop(116, 16, 1),true);
  assert.equal(pending.retain({timestamp:5_800_000} as VideoFrame),false);
  await ready;
  assert.equal(room(5_800_000), true);
  pending.submit(0, 0, () => {}, true);
  pending.endProbe();
  assert.equal(playbackGate.deferLoop(132, 16, 1),true);
  pending.retain(output());
  assert.equal(playbackGate.deferLoop(148, 16, 1),false);
  for (const view of [pending,noHit,onTime]) view.clear();
  assert.equal(closed,2);
  playbackGate.reset();
});

test("only the next lap key or cancellation wakes a wrap waiting on a busy codec", async () => {
  const pending = new DecodeWindow();
  let closed = 0;
  const sample = (timestamp:number) => ({timestamp,close(){closed++;}} as VideoFrame);
  pending.submit(89,5_933_333,()=>{});
  pending.submit(0,0,()=>{},true);
  let ready = false;
  const received = pending.nextOutput(true).then(()=>{ready=true;});
  assert.equal(pending.retain(sample(5_933_333)),true);
  await Promise.resolve();
  assert.equal(ready,false);
  assert.equal(pending.waitingForLoop,true);
  pending.retain(sample(0));
  await received;
  assert.equal(pending.waitingForLoop,false);
  pending.clear();
  assert.equal(closed,2);
  pending.submit(0,0,()=>{},true);
  const canceled = pending.nextOutput(true);
  pending.clear();
  await canceled;
});

test("a canceled probe frees its decoder waiter and cannot delay a later wrap", async () => {
  playbackGate.reset();
  const pending = new DecodeWindow();
  pending.probingLoop = true;
  playbackGate.watchLoop(pending);
  const ready = pending.nextOutput();
  pending.clear();
  await ready;
  assert.equal(playbackGate.deferLoop(100,16,1),false);
  playbackGate.reset();
});

test("a delayed wrap can reuse only a decoded key in the requested GOP", () => {
  const pending = new DecodeWindow();
  let tailClosed = 0;
  pending.submit(89,9000,()=>{});
  pending.retain({timestamp:9000,close:()=>tailClosed++} as VideoFrame);
  pending.submit(60,0,()=>{},true);
  assert.equal(pending.resumeLoop(61,60), undefined);
  let closed = 0;
  pending.retain({timestamp:0,close:()=>closed++} as VideoFrame);
  assert.equal(pending.resumeLoop(60,60), undefined);
  assert.equal(pending.resumeLoop(61,61), undefined);
  assert.equal(pending.resumeLoop(77,60), undefined);
  assert.equal(closed,0);
  const resumed = pending.resumeLoop(62,60);
  assert.equal(resumed?.pts,0);
  assert.equal(tailClosed,1);
  pending.clear();
  assert.equal(closed,0);
  resumed!.frame.close();
  assert.equal(closed,1);
  assert.equal(tailClosed,1);
  assert.equal(pending.hasLoopKey,false);
  assert.equal(pending.waitingForLoop,false);
});

test("the loop key alone can occupy the last HD slot early, within the 220 ms cap", () => {
  const pending = new DecodeWindow();
  const pixels = 1920 * 1080;
  pending.submit(88, 5_866_666, () => {});
  pending.submit(89, 5_933_333, () => {});
  assert.equal(pending.canSubmit(90, 6_000_000, 5_800_000, pixels), false);
  assert.equal(pending.canSubmit(0, 0, 5_800_000, pixels * 4, 5_800_000, 6_000_000), false);
  assert.equal(pending.canSubmit(0, 0, 5_800_000, pixels, 5_779_999, 6_000_000), false);
  assert.ok(pending.canSubmit(0, 0, 5_800_000, pixels, 5_800_000, 6_000_000));
  pending.submit(0, 0, () => {}, true);
  assert.equal(pending.canSubmit(1, 66_667, 5_800_000, pixels), false);
  pending.clear();
});

test("a natural lap presents sibling cameras together, with no frame losses or late seeks", async () => {
  const session = new ReplaySession();
  const a = session.track(0), b = session.track(1);
  const seen:string[] = [];
  let alive = 0, valid = true;
  const sample = (timestamp:number): VideoFrame => {
    alive++;
    let closed = false;
    return {timestamp, displayWidth:1920, displayHeight:1080, clone() { return sample(timestamp); },
      close() { assert.equal(closed,false); closed=true; alive--; }} as VideoFrame;
  };
  const connect = (id:string) => ({ promote(){}, error(){},
    receive(f:VideoFrame) { seen.push(id + f.timestamp); f.close(); }});
  const leaveA = a.join(connect("a")), leaveB = b.join(connect("b"));
  function wrap() {
    const tick = {};
    session.joinLoop(a,tick,()=>valid);
    session.joinLoop(b,tick,()=>valid);
  }
  wrap();
  a.publish(sample(0));
  a.publish(sample(1));
  a.publish(sample(2));
  assert.deepEqual(seen,[]);
  b.publish(sample(0));
  assert.deepEqual(seen,["a0","a1","a2","b0"]);
  wrap();
  a.publish(sample(2));
  valid=false;
  b.publish(sample(9));
  assert.equal(alive,2);
  assert.deepEqual(seen,["a0","a1","a2","b0","b9"]);
  valid=true;
  wrap();
  a.publish(sample(3));
  b.fail("no frame");
  assert.equal(a.displayedPts,3);
  wrap();
  a.publish(sample(4));
  await new Promise(resolve=>setTimeout(resolve,260));
  assert.equal(a.displayedPts,4);
  wrap();
  a.publish(sample(5));
  leaveB();
  assert.equal(a.displayedPts,5);
  leaveA();
  assert.equal(alive,0);
});

test("cold startup prioritizes the first delta if the next one needs a separate page", () => {
  const index = {
    gop_range_for_frame: () => JSON.stringify({path:"a",offset:0,length:400}),
    gop_first_frame: () => 0,
    frame_range_for_frame:(i:number) => JSON.stringify({path:"a",offset:100*i,length:100}),
    missing_pages: (_:string, off:number, len:number) => off+len > 200 ? "[1,2]" : "[1]",
  };
  assert.equal(startupCount(index,videoSpan(index,0),0,3,4,3,true),2);
  assert.equal(startupCount(index,videoSpan(index,1),1,2,4,3,false),1);
});

test("multiple stalled decoders cap lookahead before output callbacks begin", () => {
  const pressure = new ReplaySession().pressure;
  const lanes = Array.from({length:6}, () => Symbol());
  for (const lane of lanes) for (const timestamp of [0,1])
    pressure.submit(lane, {decode() {}}, {timestamp} as EncodedVideoChunk, 0);
  assert.equal(pressure.speculativeLimit(90),3);
  assert.equal(pressure.speculativeLimit(120),1);
  assert.equal(pressure.speculativeLimit(1100),3);
  for (const lane of lanes) pressure.reset(lane);
  assert.equal(pressure.speculativeLimit(1200),3);
});

test("dense wall rotates early key reservations without touching other sessions", () => {
  const pressure=new ReplaySession().pressure;
  const lanes=Array.from({length:9},()=>Symbol());
  for(const lane of lanes) pressure.submit(lane,{decode() {}},{timestamp:0} as EncodedVideoChunk,0);
  assert.equal(lanes.filter(l=>pressure.earlyKey(l,0)).length,5);
  assert.ok(lanes.every(l=>pressure.earlyKey(l,0)!==pressure.earlyKey(l,1e6)));
  for(const l of lanes.slice(4)) pressure.reset(l);
  assert.ok(lanes.slice(0,4).every(l=>pressure.earlyKey(l,0)));
});

test("a backed-up wall drains overdue chunks without blocking healthy lanes or loop preparation", () => {
  const pressure = new ReplaySession().pressure;
  const lanes = Array.from({length:9}, () => Symbol());
  for (const [i,lane] of lanes.entries()) for (const timestamp of [1,2])
    pressure.submit(lane,{decode() {}},{timestamp} as EncodedVideoChunk, i===8 ? 110 : 0);
  assert.equal(pressure.availableAhead(lanes[0],90),3);
  assert.equal(pressure.availableAhead(lanes[0],120),0);
  assert.equal(pressure.availableAhead(lanes[8],120),1);
  const window = new DecodeWindow();
  const slots = pressure.availableAhead(lanes[0],120);
  assert.equal(window.canSubmit(5,5000,4000,1920*1080,4000,0,slots),false);
  assert.equal(window.canSubmit(0,0,4000,1920*1080,4000,5000,slots),true);
  pressure.output(lanes[0],1,122);
  assert.equal(pressure.availableAhead(lanes[0],123),1);
  pressure.reset(lanes[1]);
  assert.equal(pressure.availableAhead(lanes[1],125),1);
  assert.equal(pressure.availableAhead(lanes[2],1200),3);
});

test("dense lookahead leaves room for a burst of catch-up dependencies", () => {
  const pressure = new ReplaySession().pressure;
  const lanes = Array.from({length:9},()=>Symbol());
  for (const lane of lanes) for (const timestamp of [0,1,2])
    pressure.submit(lane,{decode() {}},{timestamp} as EncodedVideoChunk, 10);
  assert.equal(pressure.availableAhead(lanes[0],20),0);
  pressure.output(lanes[0],0,30);
  assert.equal(pressure.availableAhead(lanes[0],31),3);
  assert.equal(pressure.availableAhead(lanes[1],31),0);
  assert.equal(pressure.availableAhead(lanes[1],1100),3);
  lanes.slice(4).forEach(l=>pressure.reset(l));
  assert.equal(pressure.availableAhead(lanes[1],32),3);
});

test("a ready picture leaves room for one input on an idle high-rate lane during wall backpressure", () => {
  const pressure = new ReplaySession().pressure;
  const lanes = Array.from({length:9}, () => Symbol());
  const decoder = {decode() {}};
  for (const lane of lanes) for (const timestamp of [0,1])
    pressure.submit(lane, decoder, {timestamp} as EncodedVideoChunk, 0);
  const lane = lanes[0];
  assert.equal(pressure.availableAhead(lane,110,true),0);
  pressure.output(lane,0,111);
  assert.equal(pressure.availableAhead(lane,112,true),1);
  pressure.output(lane,1,113);
  assert.equal(pressure.availableAhead(lane,114),1);
  assert.equal(pressure.availableAhead(lane,114,true),2);
  pressure.submit(lane, decoder, {timestamp:2} as EncodedVideoChunk, 115);
  assert.equal(pressure.availableAhead(lane,116,true),1);
  pressure.reset(lane);
  assert.equal(pressure.availableAhead(lane,117,true),1);
});

test("eight early I420 cameras can wait for the ninth through the third sample", () => {
  for (const format of ["I420",null]) {
    let alive=0;
    const frame = (timestamp:number): VideoFrame => {
      alive++;
      return {timestamp, format, displayWidth:1920, displayHeight:1080,
        codedWidth:1920, codedHeight:1088, clone(){return frame(timestamp);},
        close(){alive--;}} as VideoFrame;
    };
    const session=new ReplaySession(), tick={};
    const cameras=Array.from({length:9},(_,i)=>session.track(i));
    const seen:number[]=[];
    const leave=cameras.map(cam=>cam.join({promote(){},error(){},
      receive(f){seen.push(f.timestamp);f.close();}}));
    for (const c of cameras) session.joinLoop(c,tick,()=>true);
    for (let i=0;i<3;i++) for (const cam of cameras.slice(0,8)) cam.publish(frame(i));
    assert.equal(seen.length,format==="I420"?0:24);
    cameras[8].publish(frame(0));
    assert.equal(seen.length,25);
    leave.forEach(f=>f());
    assert.equal(alive,0);
  }
});

test("a wall catch-up wait is per decoder and ends on output, reset, timeout or supersession", async () => {
  const pressure = new ReplaySession().pressure;
  const lanes = Array.from({length:9}, () => Symbol());
  for (const lane of lanes) for (const timestamp of [1,2,3])
    pressure.submit(lane, {decode() {}}, {timestamp} as EncodedVideoChunk, 10);
  const [a,b] = lanes;
  assert.equal(pressure.backedUp(a,20), true);
  assert.equal(pressure.backedUp(a,1011), false);
  const keep = new Promise<void>(() => {});
  let released = false;
  const first = pressure.waitForOutput(a,keep,1000).then(() => { released = true; });
  pressure.output(b,2,25);
  pressure.output(a,42,25);
  await Promise.resolve();
  assert.equal(released,false);
  pressure.output(a,2,30);
  await first;
  assert.equal(pressure.backedUp(a,31),false);

  const reset = pressure.waitForOutput(b,keep,1000);
  pressure.reset(b);
  await reset;
  await pressure.waitForOutput(lanes[2],Promise.resolve(),1000);
  await pressure.waitForOutput(lanes[2],keep,1);
  for (const lane of lanes.slice(5)) pressure.reset(lane);
  assert.equal(pressure.backedUp(lanes[2],40),false);
});

test("nine views share idle slices, replace queued work and yield to a short deadline", () => {
  const queue = new Map<number, IdleRequestCallback>();
  const source = new ReplaySession();
  const views = Array.from({length: 9}, () => Symbol());
  const calls: number[] = [];
  let id = 0;
  const run = (...budgets: number[]) => {
    assert.equal(queue.size, 1);
    const cb = queue.get(id)!;
    queue.delete(id);
    cb({didTimeout: false, timeRemaining: () => budgets.shift() ?? 0});
  };
  source.queueUpload(views[0], () => assert.fail("missing idle API"));
  Object.assign(globalThis, {
    requestIdleCallback(cb: IdleRequestCallback) { queue.set(++id, cb); return id; },
    cancelIdleCallback(key: number) { queue.delete(key); },
  });
  try {
    views.forEach((v, i) => source.queueUpload(v, () => calls.push(i)));
    source.queueUpload(views[1], () => calls.push(11));
    source.cancelUpload(views[3]);
    run(9, 0);
    source.queueUpload(views[0], () => calls.push(10));
    run(8, 7, 5, 4);
    assert.deepEqual(calls, [0, 11, 2, 4]);
    run(6, 5, 4);
    run(4, 2);
    assert.deepEqual(calls, [0, 11, 2, 4, 5, 6, 7, 8, 10]);
    source.queueUpload(views[0], () => assert.fail("unmounted view"));
    source.cancelUpload(views[0]);
    assert.equal(queue.size, 0);
  } finally {
    Reflect.deleteProperty(globalThis, "requestIdleCallback");
    Reflect.deleteProperty(globalThis, "cancelIdleCallback");
  }
});

test("loop inputs require the same view, index and codec timestamp and have hard byte and entry ceilings", () => {
  const {chunks} = new ReplaySession();
  const lanes = Array.from({length:6}, () => Symbol());
  const input = (timestamp:number, byteLength=1) => ({timestamp, byteLength} as EncodedVideoChunk);
  const large = input(70, 8 * 1024 * 1024);
  const [a,b] = lanes;
  chunks.put(a,0,input(0,0));
  chunks.put(a,0,input(0,large.byteLength+1));
  assert.equal(chunks.get(a,0,0),undefined);
  chunks.put(a,0,large);
  chunks.put(a,0,input(70));
  chunks.put(a,1,input(70));
  assert.equal(chunks.get(a,0,70),large);
  assert.equal(chunks.get(a,0,71),undefined);
  assert.equal(chunks.get(b,0,70),undefined);
  assert.equal(chunks.get(a,1,70),undefined);
  for (const lane of lanes.slice(1)) chunks.put(lane,0,{...large});
  assert.equal(chunks.get(lanes[4],0,70)?.byteLength,large.byteLength);
  assert.equal(chunks.get(lanes[5],0,70),undefined);
  chunks.release(a);
  chunks.release(a);
  assert.equal(chunks.get(a,0,70),undefined);
  for (let i = 0; i < 2045; i++) chunks.put(a,i,input(i));
  assert.ok(chunks.get(a,2043,2043));
  assert.equal(chunks.get(a,2044,2044),undefined);
  chunks.release(b);
  chunks.put(a,2044,input(2044));
  assert.ok(chunks.get(a,2044,2044));
});

test("a late display turn borrows only the newest due output and still waits for its target", () => {
  const pending = new DecodeWindow();
  const closed:number[] = [];
  const output = (timestamp:number) => ({timestamp,close:()=>closed.push(timestamp)} as VideoFrame);
  for (let i = 1; i <= 3; i++) pending.submit(i, i*1000, () => {});
  pending.retain(output(1000));
  pending.retain(output(2000));
  assert.equal(pending.takeDueBefore(2,0,2000),undefined);
  assert.equal(pending.takeDueBefore(3,2000,3000),undefined);
  const earlier = pending.takeDueBefore(3,0,3000);
  assert.equal(earlier?.timestamp,2000);
  assert.equal(pending.take(3)?.frame,undefined);
  assert.deepEqual(closed,[1000]);
  earlier?.close();
  assert.equal(pending.retain(output(3000)),false);
  pending.submit(9,9000,()=>{});
  pending.retain(output(9000));
  pending.submit(0,0,()=>{},true);
  assert.equal(pending.takeDueBefore(10,3000,10000),undefined);
  pending.clear();
  assert.deepEqual(closed,[1000,2000,9000]);
});

test("pace two outstanding dependencies only after a full frame on a dense wall", () => {
  const {pressure} = new ReplaySession();
  const lanes = Array.from({length:6},()=>Symbol());
  for (const lane of lanes) for (const timestamp of [1,2])
    pressure.submit(lane,{decode(){}},{timestamp} as EncodedVideoChunk,10);
  assert.equal(pressure.backedUp(lanes[0],70,66),false);
  assert.equal(pressure.backedUp(lanes[0],76,66),true);
  assert.equal(pressure.backedUp(lanes[0],76),false);
  assert.equal(pressure.backedUp(lanes[0],20,1),false);
  assert.equal(pressure.backedUp(lanes[0],1100,66),false);
  pressure.output(lanes[0],1,80);
  assert.equal(pressure.backedUp(lanes[0],81,66),false);
  pressure.reset(lanes[0]);
  assert.equal(pressure.backedUp(lanes[1],81,66),false);
});

test("a cold wall waits for sibling targets, preserves real PTS and frees abandoned frames", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  let live = 0;
  const seen: number[] = [];
  function frame(timestamp:number): VideoFrame {
    live++;
    let closed = false;
    return {timestamp, displayWidth:1280, displayHeight:720, clone:()=>frame(timestamp),
      close(){assert.equal(closed,false); closed=true; live--;}} as VideoFrame;
  }
  const view = () => ({promote(){}, error(){}, receive(f:VideoFrame){seen.push(f.timestamp); f.close();}});
  const start = () => {
    const session = new ReplaySession();
    const a = session.track(0), b = session.track(1);
    assert.equal(session.joinStartup(a),false);
    const leaveA = a.join(view()), mirror = a.join(view());
    assert.equal(session.joinStartup(a),false);
    mirror();
    const leaveB = b.join(view());
    assert.ok(session.joinStartup(a));
    assert.ok(session.joinStartup(b));
    a.publish(frame(3000000));
    assert.equal(a.displayedPts,undefined);
    assert.equal(live,1);
    return {session,a,b,close(){leaveA(); leaveB(); assert.equal(live,0);}};
  };
  {
    const {session,a,b,close}=start();
    b.publish(frame(2999870));
    assert.deepEqual(seen,[3000000,2999870]);
    assert.equal(session.joinStartup(a),false);
    close();
  }
  {
    const {session,a,b,close}=start();
    session.cancelStartup(a);
    assert.equal(live,0);
    b.fail("offline");
    assert.equal(b.batch,undefined);
    close();
    assert.equal(seen.length,2);
  }
  {
    // The slow track can be the first subscriber notified of the seek.
    const {session,a,b,close}=start();
    session.cancelStartup(b);
    session.cancelStartup(a);
    await Promise.resolve();
    assert.equal(seen.length,2);
    close();
  }
  {
    // A low-rate sibling can still need its original frame after a short seek.
    const {session,a,b,close}=start();
    session.cancelStartup(b);
    await Promise.resolve();
    assert.equal(a.displayedPts,3000000);
    close();
  }
  {
    const {a,b,close}=start();
    b.fail("decoder");
    assert.equal(a.displayedPts,3000000);
    close();
  }
  {
    const {session,a,b,close}=start();
    session.releaseStartup();
    assert.equal(a.displayedPts,3000000);
    assert.equal(b.batch,undefined);
    close();
  }
  {
    const {a,b,close}=start();
    t.mock.timers.tick(399);
    assert.equal(a.displayedPts,undefined);
    t.mock.timers.tick(1);
    assert.equal(a.displayedPts,3000000);
    assert.equal(b.batch,undefined);
    b.publish(frame(2999870));
    assert.equal(b.displayedPts,2999870);
    close();
  }
});

test("a high-rate wall lends a fourth slot only to an imminent staggered key with a ready head", () => {
  const hd = 1920*1080;
  const pending = new DecodeWindow();
  pending.submit(1,33_333,()=>{});
  pending.submit(2,66_667,()=>{});
  assert.ok(pending.canSubmit(3,100_000,0,hd,0,0,3,true));
  pending.submit(3,100_000,()=>{});
  const eligible = (limit=3,pixels=hd,pts=133_333,decoded=0) =>
    pending.canSubmit(4,pts,0,pixels,decoded,0,limit,true,true);
  assert.equal(eligible(),false);
  let closed=0;
  assert.ok(pending.retain({timestamp:33_333,close(){closed++;}} as VideoFrame));
  assert.ok(eligible());
  assert.equal(pending.canSubmit(4,133_333,0,hd,0,0,3,true),false);
  assert.equal(eligible(2),false);
  assert.equal(eligible(3,hd*4),false);
  assert.equal(eligible(3,hd,160_001),false);
  assert.equal(eligible(3,hd,133_333,-100_000),false);
  pending.submit(4,133_333,()=>{});
  assert.equal(pending.canSubmit(5,150_000,0,hd,0,0,3,true,true),false);
  pending.clear();
  assert.equal(closed,1);
});

test("dense presentation waits only for exact sibling PTS and releases on timeout, seek and detach", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const session=new ReplaySession();
  const a=session.track(0), b=session.track(1), c=session.track(2);
  let live=0, generation=0;
  const frame=(timestamp:number):VideoFrame=>{
    live++;
    let closed=false;
    return {timestamp,displayWidth:1920,displayHeight:1080,clone:()=>frame(timestamp),
      close(){assert.equal(closed,false);closed=true;live--;}} as VideoFrame;
  };
  const seen:number[]=[];
  const view={promote(){},error(){},receive(f:VideoFrame){seen.push(f.timestamp);f.close();}};
  const leaveA=a.join(view),leaveB=b.join(view),leaveC=c.join(view);
  const group=(pts:number)=>{
    const current=generation;
    for (const track of [a,b]) session.joinTick(track,pts,pts*1000,()=>generation===current);
  };
  group(30);
  // A separate exposure can have the same WebCodecs timestamp.
  session.joinTick(c,30,30_001,()=>true);
  assert.equal(a.batch?.holding(a,30),false);
  a.publish(frame(30));
  assert.equal(a.batch?.holding(a,30),true);
  assert.equal(a.batch?.holding(a,31),false);
  assert.equal(b.batch?.holding(b,30),false);
  c.publish(frame(30));
  assert.deepEqual(seen,[30]);
  b.publish(frame(30));
  assert.deepEqual(seen,[30,30,30]);
  group(60);
  a.publish(frame(60));
  t.mock.timers.tick(11);
  assert.equal(a.displayedPts,30);
  t.mock.timers.tick(1);
  assert.equal(a.displayedPts,60);
  assert.equal(b.batch,undefined);
  group(90);
  b.publish(frame(90));
  // A new clock sample need not wait for the previous deadline.
  group(120);
  assert.equal(b.displayedPts,90);
  a.publish(frame(120));
  generation++;
  session.releaseTicks();
  assert.equal(a.displayedPts,60);
  group(150);
  a.publish(frame(150));
  b.fail("camera offline");
  assert.equal(a.displayedPts,150);
  group(180);
  a.publish(frame(180));
  leaveA();
  leaveB();
  leaveC();
  t.mock.timers.tick(50);
  assert.equal(live,0);
  assert.deepEqual(seen,[30,30,30,60,90,150]);
});

test("a dense aligned batch accepts a late sibling but cannot hold the next exposure", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const session=new ReplaySession();
  const tracks=Array.from({length:9},(_,i)=>session.track(i));
  let live=0;
  const leaves=tracks.map(track=>track.join({promote(){},error(){},borrow(){return true;},receive(){assert.fail();}}));
  function send(i:number,timestamp:number) {
    live++;
    tracks[i].publish({timestamp,displayWidth:1920,displayHeight:1080,close(){live--;}} as VideoFrame);
  }
  function begin(pts:number) {
    for (const track of tracks) session.joinTick(track,pts,pts*1000,()=>true);
    for (let i=0;i<8;i++) send(i,pts);
  }
  begin(33_333);
  assert.ok(session.waitingForSibling);
  t.mock.timers.tick(32);
  assert.ok(tracks.every(track=>track.displayedPts===undefined));
  send(8,33_333);
  assert.equal(session.waitingForSibling,false);
  assert.ok(tracks.every(track=>track.displayedPts===33_333));
  begin(66_667);
  t.mock.timers.tick(40);
  assert.equal(session.waitingForSibling,false);
  assert.equal(tracks[0].displayedPts,66_667);
  assert.equal(tracks[8].displayedPts,33_333);
  begin(100_000);
  begin(133_333);
  assert.equal(tracks[0].displayedPts,100_000);
  for (const leave of leaves) leave();
  t.mock.timers.tick(50);
  assert.equal(live,0);
});

test("a drained decoder waits for the exact output and its siblings within one deadline", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const session = new ReplaySession();
  const lanes = Array.from({length:9}, () => Symbol());
  const tracks = lanes.map((_, i) => session.track(i));
  const leaves = tracks.map(track => track.join({
    promote(){}, error(){}, borrow(){return true;}, receive(){assert.fail();},
  }));
  const target = 66_667;
  let current = true, closed = 0;
  const waiting = (i:number, now:number) =>
    session.awaitingPresentation(lanes[i], tracks[i], target, 96, now);
  for (const [i, track] of tracks.entries()) {
    session.joinTick(track, 1, target*1000, () => current);
    session.pressure.submit(lanes[i], {decode(){}}, {timestamp:target} as EncodedVideoChunk, 0);
  }
  assert.ok(waiting(0,32)); // Only one outstanding input, already accepted by the codec.
  session.pressure.output(lanes[0], target, 34);
  session.pressure.submit(lanes[0], {decode(){}}, {timestamp:100_000} as EncodedVideoChunk, 34);
  assert.equal(waiting(0,34),false); // An unrelated future output is not the target.
  tracks[0].publish({timestamp:target, displayWidth:64, displayHeight:48, close(){closed++;}} as VideoFrame);
  assert.ok(waiting(0,48)); // The callback moved the target into the batch.
  assert.equal(waiting(0,96),false);
  assert.ok(waiting(1,95));
  assert.equal(waiting(1,96),false);
  session.pressure.reset(lanes[1]);
  assert.equal(waiting(1,50),false);
  current = false;
  assert.equal(waiting(0,50),false);
  t.mock.timers.tick(40);
  assert.equal(tracks[0].displayedPts,undefined);
  assert.equal(closed,1);
  for (const close of leaves) close();
});

test("an older callback neither splits an adjacent handover nor rewinds the displayed frame", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const session = new ReplaySession();
  const tracks = Array.from({length:9}, (_, i) => session.track(i));
  const leaves = tracks.map(track => track.join({
    promote(){}, error(){}, borrow(){return true;}, receive(){assert.fail();},
  }));
  let generation = 0, live = 0;
  function begin(pts:number) {
    const revision = generation;
    for (const track of tracks) session.joinTick(track, pts, pts*1000, () => revision === generation);
  }
  function send(i:number, timestamp:number) {
    live++;
    tracks[i].publish({timestamp, displayWidth:64, displayHeight:48, close(){live--;}} as VideoFrame);
  }
  begin(66_667);
  for (let i=0; i<8; ++i) send(i,66_667);
  begin(100_000);
  send(8,33_333);
  send(8,0);
  assert.equal(tracks[8].displayedPts,33_333);
  assert.ok(tracks.slice(0,8).every(track => track.displayedPts === undefined));
  send(8,66_667);
  assert.ok(tracks.every(track => track.displayedPts === 66_667));
  send(0,100_000);
  begin(133_333);
  generation++;
  send(0,0); // A real backwards seek invalidates both cohorts before the PTS check.
  t.mock.timers.tick(80);
  assert.equal(tracks[0].displayedPts,0);
  for (const close of leaves) close();
  assert.equal(live,0);
});

test("a partial wall hands off once without extending the original deadline or holding a newer frame", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const session = new ReplaySession();
  const tracks = Array.from({length:9}, (_,i) => session.track(i));
  const seen:number[] = [];
  const open = new Set<VideoFrame>();
  const leave = tracks.map(track => track.join({
    promote(){}, error(){}, receive(){assert.fail();},
    borrow(frame){seen.push(frame.timestamp); return true;},
  }));
  function begin(pts:number) {
    for (const track of tracks) session.joinTick(track,pts,pts*1000,()=>true);
  }
  function send(i:number, timestamp:number) {
    const frame = {timestamp,displayWidth:1920,displayHeight:1080,close(){assert.ok(open.delete(frame));}} as VideoFrame;
    open.add(frame);
    tracks[i].publish(frame);
  }
  begin(0);
  for (let i=0;i<6;i++) send(i,0);
  t.mock.timers.tick(33);
  begin(33_333);
  send(6,0);
  send(7,0);
  assert.deepEqual(seen,[]);
  send(8,0);
  assert.deepEqual(seen,Array(9).fill(0));
  send(0,33_333);
  t.mock.timers.tick(36);
  begin(66_667);
  t.mock.timers.tick(4);
  assert.equal(seen.at(-1),33_333);
  send(1,66_667);
  begin(100_000);
  send(2,100_000);
  assert.equal(seen.at(-1),66_667);
  begin(200_000); // A discontinuity must release a partial cohort immediately.
  assert.equal(seen.at(-1),100_000);
  send(1,200_000);
  begin(233_333);
  for (const close of leave) close();
  t.mock.timers.tick(80);
  assert.equal(open.size,0);
  assert.equal(seen.at(-1),100_000);
});

test("an entirely late exposure stays grouped until the next output, timeout or seek", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const session=new ReplaySession();
  const tracks=Array.from({length:6},(_,i)=>session.track(i));
  let live=0, generation=0;
  const seen:number[]=[];
  const leaves=tracks.map(track=>track.join({promote(){},error(){},borrow(f){seen.push(f.timestamp);return true;},receive(){assert.fail();}}));
  function send(i:number,timestamp:number) {
    live++;
    tracks[i].publish({timestamp,displayWidth:1920,displayHeight:1080,close(){live--;}} as VideoFrame);
  }
  function begin(pts:number) {
    const revision=generation;
    for (const track of tracks) session.joinTick(track,pts,pts*1000,()=>generation===revision);
  }
  begin(0);
  begin(33_333);
  t.mock.timers.tick(16); // No surfaces yet. Start the short timeout on output.
  send(0,0);
  t.mock.timers.tick(8);
  assert.deepEqual(seen,[]);
  for (let i=1;i<6;i++) send(i,0);
  assert.deepEqual(seen,Array(6).fill(0));
  begin(66_667);
  send(0,33_333);
  t.mock.timers.tick(12);
  assert.equal(seen.at(-1),33_333);
  begin(100_000);
  send(1,66_667);
  send(2,100_000);
  assert.equal(seen.at(-1),66_667);
  session.releaseTicks();
  assert.equal(seen.at(-1),100_000);
  begin(133_333);
  begin(166_667);
  send(3,133_333);
  generation++;
  session.releaseTicks();
  assert.equal(seen.at(-1),100_000);
  begin(200_000);
  begin(233_333);
  send(3,200_000);
  for(const leave of leaves) leave();
  t.mock.timers.tick(100);
  assert.equal(live,0);
});

test("the clock receives a pacing hint only from six distinct lanes on one source tick", () => {
  const session = new ReplaySession();
  const tracks = Array.from({length: 7}, (_, i) => session.track(i));
  const detach = tracks.map(track => track.join({
    promote() {}, error() {}, receive(frame) { frame.close(); },
  }));
  const current = () => true;
  for (const track of tracks.slice(0, 5)) session.joinTick(track, 100, 97, current);
  session.joinTick(tracks[4], 100, 97, current);
  session.joinTick(tracks[5], 100, 98, current);
  assert.equal(session.alignedPtsNs, undefined);
  session.joinTick(tracks[6], 100, 97, current);
  assert.equal(session.alignedPtsNs, 97);
  session.joinTick(tracks[0], 130, 129, current);
  assert.equal(session.alignedPtsNs, undefined);
  for (const leave of detach) leave();
  assert.ok(tracks.every(track => !track.batch));
});

test("worker reuses only a completely checked range within one batch", () => {
  const reads:number[] = [];
  const index = {
    gop_range_for_frame: () => JSON.stringify({path:"a",offset:8,length:8}),
    gop_first_frame: (i:number) => i<5 ? 0 : 5,
    frame_range_for_frame: (i:number) => {
      reads.push(i);
      return JSON.stringify({path:"a",offset:i===4 ? 16 : i+8,length:1});
    },
  };
  const range=videoSpan(index,1);
  range.batch(2,6);
  for(const i of [1,2,0]) range.check(i);
  assert.deepEqual(reads,[1,2,0]);
  assert.throws(()=>range.through(4),RangeError);
  range.through(5); // fallback to GOP does not validate any more packets
  range.check(3);
  assert.throws(()=>range.check(4),RangeError);
  videoSpan(index,1).check(2);
  assert.deepEqual(reads,[1,2,0,1,2,3,4,3,4,2]);
});

test("a fast lane in the next exact cohort cannot split eight waiting cameras", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const session=new ReplaySession();
  const tracks=Array.from({length:9},(_,i)=>session.track(i));
  let live=0;
  const leaves=tracks.map(track=>track.join({promote(){},error(){},borrow(){return true;},receive(){assert.fail();}}));
  function send(i:number, timestamp:number, width=1920) {
    live++;
    tracks[i].publish({timestamp,displayWidth:width,displayHeight:1080,close(){live--;}} as VideoFrame);
  }
  const begin=(pts:number)=>tracks.forEach(track=>session.joinTick(track,pts,pts*1000,()=>true));
  begin(0);
  for(let i=0;i<8;++i) send(i,0);
  t.mock.timers.tick(32);
  begin(33_333);
  send(0,33_333);
  assert.ok(tracks[0].prior?.holding(tracks[0]));
  assert.equal(tracks[8].prior?.holding(tracks[8]),false);
  assert.ok(tracks.every(track=>track.displayedPts===undefined));
  send(8,0);
  assert.ok(tracks.every(track=>track.displayedPts===0));
  for(let i=1;i<9;++i) send(i,33_333);
  assert.ok(tracks.every(track=>track.displayedPts===33_333));
  begin(66_667);
  for(let i=0;i<8;++i) send(i,66_667);
  t.mock.timers.tick(30);
  begin(100_000);
  send(0,100_000);
  t.mock.timers.tick(10);
  assert.equal(tracks[0].displayedPts,66_667);
  session.releaseTicks();
  begin(133_333);
  for(let i=0;i<8;++i) send(i,133_333,4096);
  begin(166_667);
  send(0,166_667,4096);
  assert.equal(tracks[0].displayedPts,133_333); // shared byte cap
  for(const leave of leaves) leave();
  t.mock.timers.tick(50);
  assert.equal(live,0);
});

test("only recent same-PTS submissions protect an entirely late cohort for a second display turn", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const session = new ReplaySession();
  const tracks = Array.from({length:9}, (_, i) => session.track(i));
  const lanes = tracks.map(()=>Symbol());
  let live = 0;
  const leaves = tracks.map(track=>track.join({
    promote(){}, error(){}, borrow(){return true;}, receive(){assert.fail();},
  }));
  const begin = (pts:number) => tracks.forEach(track=>session.joinTick(track,pts,pts*1000,()=>true));
  const send = (i:number,timestamp:number) => {
    live++;
    session.pressure.output(lanes[i],timestamp);
    tracks[i].publish({timestamp,displayWidth:1920,displayHeight:1080,close(){live--;}} as VideoFrame);
  };
  const now = performance.now();
  begin(0);
  for(const lane of lanes) session.pressure.submit(lane,{decode(){}},{timestamp:0} as EncodedVideoChunk,now);
  assert.ok(session.pressure.cohortInFlight(0,now));
  assert.ok(!session.pressure.cohortInFlight(1,now));
  assert.ok(!session.pressure.cohortInFlight(0,now+221));
  begin(33_333);
  send(0,0);
  send(0,33_333);
  t.mock.timers.tick(17);
  assert.ok(tracks.every(track=>track.displayedPts===undefined));
  for(let i=1;i<9;i++) send(i,0);
  assert.ok(tracks.every(track=>track.displayedPts===0));
  assert.ok(!session.pressure.cohortInFlight(0));
  session.releaseTicks();
  begin(66_667);
  for(const lane of lanes) session.pressure.submit(lane,{decode(){}},{timestamp:66_667} as EncodedVideoChunk);
  begin(100_000);
  send(0,66_667);
  t.mock.timers.tick(24);
  assert.equal(tracks[0].displayedPts,66_667);
  for(const lane of lanes) session.pressure.reset(lane);
  assert.ok(!session.pressure.cohortInFlight(66_667));
  for(const leave of leaves) leave();
  t.mock.timers.tick(60);
  assert.equal(live,0);
});
