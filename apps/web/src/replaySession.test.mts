import assert from "node:assert/strict";
import {test} from "node:test";
import { videoSpan } from "./videoSpan.ts";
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

import {playbackGate} from "./playbackGate.ts";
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
