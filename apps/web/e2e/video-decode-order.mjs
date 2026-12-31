// Exercise overlapping frame requests and seek with a deterministic decoder and delayed source.
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
await page.addInitScript(() => performance.setResourceTimingBufferSize(2000));
await page.goto(process.env.APP_URL ?? "http://localhost:5183/", { waitUntil: "domcontentloaded" });

const result = await page.evaluate(async () => {
  const { default: React } = await import("/node_modules/.vite/deps/react.js");
  const { default: { createRoot } } = await import("/node_modules/.vite/deps/react-dom_client.js");
  const { VideoPanel } = await import("/src/VideoPanel.tsx");
  // Vite adds a timestamp to hot-updated imports. A bare import would
  // create a second clock or gate which never sees this panel's frames.
  const panelModule = path => {
    const loaded = performance.getEntriesByType("resource").findLast(entry => {
      const url = new URL(entry.name);
      return url.origin === location.origin && url.pathname === path && url.searchParams.has("t");
    });
    return import(loaded?.name ?? path);
  };
  const drawn = [];
  const decoded = [];
  let observeUpload;
  const failures = [];
  let releaseFrame;
  let waitingForFrame;
  const frameWaiting = new Promise((resolve) => { waitingForFrame = resolve; });
  const frameGate = new Promise((resolve) => { releaseFrame = resolve; });
  let delayFrame = false;
  let lateFrame;
  let holdLoopKey = false;
  let deferLoopKey = false, deliverLoopKey;
  let flushFirst = false;
  let delayTail = false, lateTail;
  let busyTail = false, drainTail;
  let withheld;
  let flushes = 0, needsDrain = false;
  let pauseKey;
  let keyInFlight;
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
    if (this.closest("#video-test") && kind === "2d") return { drawImage(frame) {
      observeUpload?.(frame.timestamp);
      drawn.push(frame.timestamp);
    }};
    return originalGetContext.call(this, kind, ...args);
  };
  Object.defineProperty(navigator, "gpu", { value: undefined, configurable: true });
  window.VideoDecoder = class {
    state = "unconfigured";
    decodeQueueSize = 0;
    needsKey = true;
    constructor(init) { this.init = init; }
    configure() { this.state = "configured"; this.needsKey = true; }
    reset() { this.state = "unconfigured"; this.needsKey = true; }
    close() { this.state = "closed"; }
    decode(chunk) {
      if (this.state !== "configured" || (this.needsKey && chunk.type !== "key")) {
        failures.push(`invalid decode ${chunk.timestamp}`);
        throw new Error("key frame required");
      }
      this.needsKey = false;
      decoded.push(chunk.timestamp);
      const send = () => this.init.output({ timestamp: chunk.timestamp, displayWidth: 16, displayHeight: 16, clone() { return {...this}; }, close() {} });
      if (needsDrain && chunk.timestamp === 5000) {
        this.blocked = send;
      } else if (withheld) {
        send.pts = chunk.timestamp;
        withheld.push(send);
      } else if (chunk.timestamp === 0 && flushFirst) {
        this.blocked = send;
        flushFirst = false;
      } else if (busyTail && chunk.timestamp === 9000) {
        busyTail = false;
        this.decodeQueueSize = 3;
        drainTail = this.blocked = () => {
          this.blocked = undefined;
          this.decodeQueueSize = 0;
          send();
        };
      } else if (chunk.timestamp === 0 && deferLoopKey) {
        deferLoopKey = false;
        deliverLoopKey = send;
      } else if (chunk.timestamp === 0 && holdLoopKey) holdLoopKey = false;
      else if (delayTail && chunk.timestamp === 9000) lateTail = send;
      else if (chunk.timestamp === 19000) lateFrame = send;
      else send();
    }
    async flush() {
      flushes++;
      this.needsKey = true;
      this.blocked?.();
      this.blocked = undefined;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  };
  const source = {
    async video_extradata() { return new Uint8Array([4, 0, 0, 0, 0x67, 0x42, 0, 0x1e]); },
    async delayedKey(track,index) {
      if (pauseKey) {
        keyInFlight();
        await pauseKey;
      }
      return {pts:index*1e6, isKey:true, bytes:await this.video_frame(track,index)};
    },
    async video_frame(_track, index) {
      if (pauseKey && index === 0) { keyInFlight(); await pauseKey; }
      if (delayFrame && index === 7) { waitingForFrame(); await frameGate; }
      return new Uint8Array([1, 0, 0, 0, 1]);
    },
    async frame_is_keyframe(_track, index) { return index % 10 === 0; },
    async frame_pts(_track, index) { return index * 1_000_000; },
    async gop_first_frame(_track, index) { return Math.floor(index / 10) * 10; },
  };
  const el = document.createElement("div");
  el.id = "video-test";
  document.body.append(el);
  const root = createRoot(el);
  const render = (index) => root.render(React.createElement(VideoPanel, { source, trackId: 1, frameIndex: index }));
  const waitFor = async (fn) => {
    const end = performance.now() + 3000;
    while (!fn() && performance.now() < end) await new Promise((resolve) => setTimeout(resolve, 5));
    if (!fn()) throw new Error(`timeout: drawn=${drawn}, decoded=${decoded}`);
  };
  render(5);
  await waitFor(() => drawn.includes(5000));
  await new Promise((resolve) => setTimeout(resolve, 30));
  render(6);
  await waitFor(() => drawn.includes(6000));
  await new Promise((resolve) => setTimeout(resolve, 30));
  delayFrame = true;
  render(7);
  await frameWaiting;
  render(8);
  await new Promise((resolve) => setTimeout(resolve, 30));
  releaseFrame();
  await waitFor(() => drawn.includes(8000));
  render(24);
  await waitFor(() => drawn.includes(24000));
  render(44);
  await waitFor(() => drawn.includes(44000));
  render(15);
  await waitFor(() => drawn.includes(15000));
  // Advance the external clock. Adjacent frames may be decoded early but
  // must not reach the canvas until the clock commits their PTS.
  const {setPlayheadValue}=await panelModule("/src/playheadStore.ts");
  const pkg={frame_pts:i=>i*1e6,frame_first:()=>0,frame_count:()=>100,
    gop_first_frame:i=>Math.floor(i/10)*10,seek_video:t=>JSON.stringify({1:Math.floor(t/1e6)})};
  root.render(React.createElement(VideoPanel,{source,pkg,trackId:1,frameIndex:15,playing:true}));
  await new Promise(r=>setTimeout(r,80));
  const resumeAt = decoded.length;
  setPlayheadValue(16e6);
  await waitFor(()=>decoded.at(-1)===18000);
  if (decoded.at(-2) !== 17000) failures.push("missing first lookahead");
  if(drawn.at(-1)!==16000)failures.push("future PTS presented");
  setPlayheadValue(17e6);
  await waitFor(()=>decoded.at(-1)===19000);
  if (decoded.slice(resumeAt).filter(t=>t===18000).length !== 1) failures.push("duplicate lookahead");
  if(drawn.at(-1)!==17000)failures.push("future PTS presented");
  // Deliver an old callback while the replacement GOP is still in flight.
  const waitForKey = async promise => {
    await Promise.race([promise, new Promise((_,reject) => setTimeout(() =>
      reject(new Error("Key was never requested: " + decoded)), 3000))]);
  };
  let releaseKey;
  const blockKey = () => {
    pauseKey = new Promise(resolve => {releaseKey = resolve});
    return new Promise(resolve => {keyInFlight = resolve});
  };
  source.keyframe_packet = source.delayedKey;
  const waiting = blockKey();
  setPlayheadValue(2e6);
  await waitForKey(waiting);
  lateFrame();
  if (drawn.at(-1) !== 17000) failures.push("late frame presented during rewind");
  releaseKey();
  await waitFor(()=>drawn.at(-1)===2000);

  // A key-only read must not outlive a pause on exactly the same index.
  const {setKeyframesOnly}=await panelModule("/src/videoMode.ts");
  const blocked = blockKey();
  setKeyframesOnly(true);
  setPlayheadValue(28e6);
  await waitForKey(blocked);
  pauseKey = null;
  delete source.keyframe_packet;
  setKeyframesOnly(false);
  render(28);
  await waitFor(()=>drawn.at(-1)===28000);
  releaseKey();
  await new Promise(r=>setTimeout(r,60));
  if (drawn.at(-1) !== 28000) failures.push("key replaced precise pause");
  // Simulate a stalled main thread. A worker can return a short batch
  // because of its byte cap. Submit every dependency in order, once only.
  const previous = drawn.slice();
  const start = decoded.length;
  const batches = [];
  const batched = {...source, async video_frame_batch(track, first, count, through) {
    batches.push([first,count,through]);
    const packets = [];
    for (let i=first; i<first+Math.min(count,3); i++) {
      packets.push({pts:i*1e6, isKey:i%10===0, bytes:await this.video_frame(track,i)});
    }
    return packets;
  }};
  setPlayheadValue(30e6);
  root.render(React.createElement(VideoPanel,{key:"burst",source:batched,pkg,trackId:1,frameIndex:30,playing:true}));
  await waitFor(()=>decoded.at(-1)===32000);
  setPlayheadValue(39e6);
  await waitFor(()=>drawn.at(-1)===39000);
  const burst = decoded.slice(start);
  if (burst.length!==10 || burst.some((pts,i)=>pts!==(30+i)*1000))
    failures.push("out of order catch-up: "+burst);
  if (batches.map(b=>b[0]).join()!=="31,34,37" || batches.some(b=>b[2]!=null))
    failures.push("missing batched dependencies: "+JSON.stringify(batches));
  root.render(null);
  await waitFor(() => !el.querySelector("canvas"));
  // Both lanes can submit the next cached delta before the first HD upload.
  // No network wait and no need to advance the clock a second time.
  const dense = {...pkg,seek_video:t=>JSON.stringify({1:t/1e6,2:t/1e6})};
  const begin = decoded.length;
  const presented = drawn.length;
  setPlayheadValue(0);
  root.render([1,2].map(trackId => React.createElement(VideoPanel, {
    key:trackId,source:batched,pkg:dense,mediaRenderer:"2d",denseWall:true,
    wallSource:batched,trackId,frameIndex:0,playing:true,
  })));
  await waitFor(()=>decoded.slice(begin).filter(pts=>pts===2000).length===2);
  observeUpload = pts => {
    if (pts !== 1000 || decoded.slice(begin).filter(t=>t===3000).length !== 2)
      failures.push("wall upload blocked sibling decoder "+pts+" / "+decoded.slice(begin));
  };
  setPlayheadValue(1e6);
  await waitFor(()=>drawn.length>=presented+4);
  observeUpload = undefined;
  if (drawn.slice(presented).join()!=="0,0,1000,1000") failures.push("wall presented future frames");
  root.render(null);
  await waitFor(() => !el.querySelector("canvas"));
  // Stagger a large resident key and its first delta across two ticks.
  // A miss may not fetch any part of the next GOP on this path.
  for (const [hit,withDelta] of [[false,false],[true,false],[true,true]]) {
    const order = decoded.length, before = drawn.length, reads = batches.length;
    const nextGop = {...batched,
      async residentKey(track, index, includeDeltas) {
        if (!hit || index !== 10) return;
        const key = await source.delayedKey(track,index);
        if (withDelta && includeDeltas)
          key.deltas = [{pts:11e6,isKey:false,bytes:await source.video_frame(track,11)}];
        return key;
      },
      video_frame_batch(track, first, count, through) {
        return batched.video_frame_batch(track, first, Math.min(count,10-first%10), through);
      },
    };
    const index = {...pkg, frame_range_for_frame:()=>JSON.stringify({length:96*1024})};
    setPlayheadValue(7e6);
    root.render(React.createElement(VideoPanel, {key:"handoff",source:nextGop,pkg:index,
      mediaRenderer:"2d", denseWall:true,wallSource:nextGop,trackId:1,frameIndex:7,playing:true}));
    await waitFor(()=>decoded.at(-1)===(hit?10000:9000) && drawn.at(-1)===7000);
    setPlayheadValue(8e6);
    await waitFor(()=>drawn.at(-1)===8000 && (!hit || decoded.at(-1)===11000));
    setPlayheadValue(9e6);
    await waitFor(()=>drawn.at(-1)===9000);
    const expected = Array.from({length:hit?12:10}, (_,i)=>i*1000);
    const prefetched = batches.slice(reads).map(([first])=>first).filter(first=>first>=10);
    if (prefetched.join()!==(hit&&!withDelta?"11":"") || decoded.slice(order).join()!==expected.join() ||
        drawn.slice(before).join()!=="7000,8000,9000")
      failures.push("incorrect GOP handoff "+hit+" "+decoded.slice(order)+" / "+drawn.slice(before));
    root.render(null);
    await waitFor(() => !el.querySelector("canvas"));
  }
  // Submit the loop IDR after the last delta, but keep its timestamp and
  // surface hidden until the natural wrap. A user rewind must invalidate it.
  const loop = {startNs:0, endNs:10e6, wrapped:false};
  const looping = {...batched, async residentKey(track, index) {
    return index === 0 ? source.delayedKey(track, index) : undefined;
  }};
  const rollStart = decoded.length;
  setPlayheadValue(8e6, false, loop);
  root.render(React.createElement(VideoPanel, {key:"roll", source:looping,
    pkg:{...pkg,frame_count:()=>10}, trackId:1, frameIndex:8, playing:true}));
  await waitFor(()=>decoded.slice(rollStart).includes(9000) && decoded.at(-1) === 0);
  if (drawn.at(-1) !== 8000) failures.push("early loop key");
  setPlayheadValue(9e6, false, loop);
  await waitFor(()=>drawn.at(-1) === 9000);
  const wrapStart = decoded.length;
  setPlayheadValue(0, false, {...loop,wrapped:true});
  await waitFor(()=>drawn.at(-1) === 0);
  setPlayheadValue(1e6);
  await waitFor(()=>drawn.at(-1) === 1000);
  if (decoded.slice(wrapStart).includes(0)) failures.push("duplicate loop key");
  setPlayheadValue(8e6, false, loop);
  await waitFor(()=>decoded.at(-1) === 0 && drawn.at(-1) === 8000);
  // A late tick reaches the second delta. Switch laps before the first
  // packet read finishes, then present only the requested delta.
  const delayedWrap = decoded.length, delayedDraw = drawn.length;
  setPlayheadValue(2e6, false, {...loop, wrapped:true});
  await waitFor(()=>drawn.at(-1) === 2000);
  if (decoded.slice(delayedWrap,delayedWrap+2).join() !== "1000,2000" ||
      drawn.slice(delayedDraw).join() !== "0,2000") failures.push("delayed wrap lost or reloaded the IDR");
  setPlayheadValue(8e6, false, loop);
  await waitFor(()=>decoded.at(-1) === 0 && drawn.at(-1) === 8000);
  const staleWrap = drawn.length;
  setPlayheadValue(2e6, false, {...loop, wrapped:true});
  setPlayheadValue(2e6, true); // supersedes the queued wrap without changing its target index
  await waitFor(()=>drawn.at(-1) === 2000);
  if (drawn.slice(staleWrap).join() !== "2000") failures.push("seek presented a stale wrap key");
  setPlayheadValue(8e6, false, loop);
  await waitFor(()=>decoded.at(-1) === 0 && drawn.at(-1) === 8000);
  const seekStart = decoded.length;
  setPlayheadValue(0, true, loop);
  await waitFor(()=>drawn.at(-1) === 0);
  if (decoded[seekStart] !== 0) failures.push("manual rewind reused speculative IDR");
  // A slightly late key must not cause a second request or paint the
  // intermediate dependency. A same-index seek must invalidate the wait.
  for (const seek of [false,true]) {
    deferLoopKey = true;
    deliverLoopKey = undefined;
    setPlayheadValue(8e6, false, loop);
    await waitFor(()=>deliverLoopKey && drawn.at(-1) === 8000);
    const since = decoded.length, paints = drawn.length;
    setPlayheadValue(2e6, false, {...loop, wrapped:true});
    await new Promise(resolve=>setTimeout(resolve, 0));
    // A normal following rAF clears the one-tick wrap marker too, but
    // unlike a same-index seek it must not discard the in-flight IDR.
    setPlayheadValue(2e6, seek);
    deliverLoopKey();
    await waitFor(()=>drawn.at(-1) === 2000);
    if (drawn.slice(paints).join() !== (seek ? "2000" : "0,2000") ||
        (!seek && decoded.slice(since).includes(0))) failures.push("late loop key or stale seek");
  }
  // A new tick that advances to a delta can arrive during the short wait.
  // It inherits the same primed IDR without rejoining the wrap barrier.
  deferLoopKey = true;
  deliverLoopKey = undefined;
  setPlayheadValue(8e6, false, loop);
  await waitFor(()=>deliverLoopKey && drawn.at(-1) === 8000);
  const transfer = decoded.length, transferDraw = drawn.length;
  setPlayheadValue(0, false, {...loop,wrapped:true});
  await Promise.resolve();
  setPlayheadValue(2e6);
  deliverLoopKey();
  await waitFor(()=>drawn.at(-1) === 2000);
  if (decoded.slice(transfer).includes(0) || drawn.slice(transferDraw).join() !== "0,2000")
    failures.push("forward tick lost an in-flight loop IDR");
  // A dropped IDR must still force a clean decoder boundary.
  holdLoopKey = true;
  setPlayheadValue(8e6, false, loop);
  await waitFor(()=>!holdLoopKey && decoded.at(-1) === 0 && drawn.at(-1) === 8000);
  const lateStart = decoded.length;
  setPlayheadValue(0, false, {...loop, wrapped:true});
  await waitFor(()=>drawn.at(-1) === 0);
  if (decoded[lateStart] !== 0) failures.push("late IDR was not reset");
  // A range starting on a delta must decode from its preceding keyframe.
  setPlayheadValue(8e6, false, {...loop, startNs:2e6});
  await waitFor(()=>drawn.at(-1) === 8000 && decoded.at(-1) === 9000);
  const regionStart = decoded.length;
  const batchStart = batches.length;
  setPlayheadValue(2e6, false, {...loop, startNs:2e6, wrapped:true});
  await waitFor(()=>drawn.at(-1) === 2000);
  if (decoded.slice(regionStart, regionStart+3).join() !== "0,1000,2000")
    failures.push("wrong dependencies at A/B loop");
  if (batches[batchStart]?.join() !== "0,3,2") failures.push("missing loop prefix batch");
  // A delayed tail callback must not overwrite a successfully reused IDR.
  delayTail = true;
  setPlayheadValue(8e6, false, loop);
  await waitFor(()=>lateTail && decoded.at(-1) === 0 && drawn.at(-1) === 8000);
  setPlayheadValue(9e6, false, loop);
  await new Promise(resolve=>setTimeout(resolve,5));
  setPlayheadValue(0, false, {...loop, wrapped:true});
  await waitFor(()=>drawn.at(-1) === 0);
  lateTail();
  if (drawn.at(-1) !== 0) failures.push("late tail crossed loop");
  // With a -2 ms comparison offset, A=2 ms selects the resident key at
  // source 0. Moving A to 3 ms selects a delta, even within the same GOP.
  delayTail = false;
  const shifted = {startNs:2e6,endNs:12e6,wrapped:false};
  const shiftedStart = decoded.length;
  setPlayheadValue(10e6, false, shifted);
  root.render(React.createElement(VideoPanel, {key:"shifted",source:looping,sourceShiftNs:-2e6,
    pkg:{...pkg,frame_count:()=>10},trackId:1,frameIndex:8,playing:true}));
  await waitFor(()=>decoded.length>shiftedStart && decoded.at(-1)===0 && drawn.at(-1)===8000);
  const shiftDraw = drawn.length;
  setPlayheadValue(4e6, false, {...shifted,wrapped:true});
  await waitFor(()=>drawn.at(-1)===2000);
  if (drawn.slice(shiftDraw).join()!=="0,2000") failures.push("shifted wrap lost its IDR");
  setPlayheadValue(10e6, false, shifted);
  await waitFor(()=>decoded.at(-1)===0 && drawn.at(-1)===8000);
  const movedDraw = drawn.length;
  setPlayheadValue(4e6, false, {...shifted,startNs:3e6,wrapped:true});
  await waitFor(()=>drawn.at(-1)===2000);
  if (drawn.slice(movedDraw).join()!=="2000") failures.push("shifted range presented a stale key");
  // Isolate the next decoder's zero-based clock from the shifted project.
  root.render(null);
  await waitFor(() => !el.querySelector("canvas"));
  setPlayheadValue(0, true);
  // On a paused first IDR, resuming should not fetch the entire first GOP.
  // A short batch still needs to reach the decoder in order exactly once.
  const pauseStart = drawn.length;
  root.render(React.createElement(VideoPanel, {key:"resume", source:batched,
    pkg, trackId:1, frameIndex:0, playing:false}));
  await waitFor(()=>drawn.length > pauseStart && drawn.at(-1) === 0);
  const resumeBatch = batches.length;
  const afterKey = decoded.length;
  root.render(React.createElement(VideoPanel, {key:"resume", source:batched,
    pkg, trackId:1, frameIndex:0, playing:true}));
  await new Promise(resolve=>setTimeout(resolve,60));
  setPlayheadValue(1e6);
  await waitFor(()=>decoded.at(-1) === 3000 && drawn.at(-1) === 1000);
  if (batches[resumeBatch]?.join() !== "1,2,2" || batches[resumeBatch+1]?.join() !== "3,5,7" || decoded.slice(afterKey).join() !== "1000,2000,3000")
    failures.push("wrong first GOP prefix");
  // Force a decoder to hold the first key until the paused flush. It
  // must receive that key again, from the prefix, before the first delta.
  const reads = [];
  const warmed = [];
  const flushed = {...batched, async warmVideo(index) { warmed.push(index); }, async video_frame_packet(track,index) {
    reads.push(index);
    return {bytes:await source.video_frame(track,index),pts:index*1e6,isKey:index%10===0};
  }};
  flushFirst = true;
  root.render(React.createElement(VideoPanel, {key:"flushed", source:flushed,
    pkg, trackId:1, frameIndex:0, playing:false}));
  await waitFor(()=>!flushFirst && drawn.at(-1) === 0);
  const flushedBatch = batches.length;
  const afterFlush = decoded.length;
  root.render(React.createElement(VideoPanel, {key:"flushed", source:flushed,
    pkg, trackId:1, frameIndex:0, playing:true}));
  await waitFor(()=>batches.length > flushedBatch && decoded.at(-1) === 2000);
  if (drawn.at(-1) !== 0) failures.push("future frame before resume tick");
  setPlayheadValue(1e6);
  await waitFor(()=>decoded.at(-1) === 3000 && drawn.at(-1) === 1000);
  if (batches[flushedBatch]?.join() !== "0,3,2" || batches[flushedBatch+1]?.join() !== "3,4,6" || reads.join() !== "0" || warmed.join() !== "0" ||
      decoded.slice(afterFlush).join() !== "0,1000,2000,3000")
    failures.push("flushed resume fetched a full GOP");
  // Nine independent decoders land directly on the last sample. One is
  // busy, another is waiting on its resident-key lookup. Neither receives
  // another playhead tick before the wrap, so both must recover unprompted.
  root.render(null);
  await waitFor(() => !el.querySelector("canvas"));
  const { playbackGate } = await panelModule("/src/playbackGate.ts");
  playbackGate.clearLoop();
  delayTail = false;
  busyTail = true;
  let releaseProbe, probes = 0;
  const probe = new Promise(resolve => { releaseProbe = resolve; });
  const tracks = Array.from({length:9}, (_, i) => i + 1);
  const cameras = {...looping, async residentKey(track, index, withDeltas) {
    if (++probes === tracks.length) await probe;
    const key = await looping.residentKey(track, index);
    if (withDeltas && key)
      key.deltas = await Promise.all([1,2].map(async i=>({
        pts:i*1e6, isKey:false, bytes:await source.video_frame(track,i),
      })));
    return key;
  }};
  const clips = {...pkg, frame_count:()=>10, seek_video:time =>
    JSON.stringify(Object.fromEntries(tracks.map(id => [id, Math.floor(time / 1e6)])))};
  // The codec accepts all inputs immediately but withholds the outputs.
  // A long tick must yield before all 63 dependencies enter the codecs.
  const runStart = decoded.length;
  busyTail = false;
  setPlayheadValue(0);
  root.render(tracks.map(trackId => React.createElement(VideoPanel, {
    key:trackId, source:batched, pkg:clips, trackId, frameIndex:0, playing:true, denseWall:true,
  })));
  await waitFor(()=>decoded.slice(runStart).filter(t=>t===2000).length===9);
  await new Promise(resolve=>setTimeout(resolve,110));
  withheld = [];
  setPlayheadValue(9e6);
  // Only drain promise continuations. Do not depend on wall time.
  for (let n=0;n<100;n++) await Promise.resolve();
  if (el.querySelectorAll('canvas[data-pts-us="2000"]').length !== 9)
    failures.push("a delayed target discarded the entire decoded window");
  const pending = withheld;
  withheld = undefined;
  if (pending.length !== 27) failures.push("unexpected decode burst "+pending.length);
  if (decoded.lastIndexOf(4000) > decoded.indexOf(5000,runStart))
    failures.push("one camera exhausted the batch before its peers");
  for (const deliver of pending) deliver();
  await waitFor(()=>el.querySelectorAll('canvas[data-pts-us="9000"]').length===9);
  for (let i=0;i<10;i++) {
    if (decoded.slice(runStart).filter(t=>t===i*1000).length!==9)
      failures.push("missing or repeated dependency "+i);
  }
  root.render(null);
  await waitFor(() => !el.querySelector("canvas"));
  busyTail = true;
  const lap = decoded.length;
  const keys = () => decoded.slice(lap).filter(t => t === 0).length;
  const painted = pts => el.querySelectorAll('canvas[data-pts-us="' + pts + '"]').length;
  setPlayheadValue(9e6, false, loop);
  root.render(tracks.map(trackId => React.createElement(VideoPanel, {
    key:trackId, source:cameras, pkg:clips, trackId, frameIndex:9, playing:true, denseWall:true,
  })));
  await waitFor(() => drainTail && probes === 9 && keys() === 16);
  if (!playbackGate.deferLoop(900, 16, 1)) failures.push("premature multi-camera wrap");
  drainTail();
  await waitFor(() => keys() === 17 && painted(9000) === 9);
  if (!playbackGate.deferLoop(916, 16, 1)) failures.push("ignored resident lookup at wrap");
  releaseProbe();
  await waitFor(() => keys() === 18);
  if (painted(9000) !== 9 || playbackGate.deferLoop(932, 16, 1)) failures.push("wrong loop barrier");
  const readsAtWrap = batches.length, decodedAtWrap = decoded.length;
  setPlayheadValue(0, false, {...loop, wrapped:true});
  await waitFor(() => painted(0) === 9);
  if (keys() !== 18) failures.push("multi-camera wrap re-decoded an IDR");
  await waitFor(() => decoded.slice(decodedAtWrap).filter(t => t === 1000).length === 9);
  if (batches.slice(readsAtWrap).some(([first])=>first === 1))
    failures.push("multi-camera wrap re-fetched resident deltas");

  // Pause on the same last index with the decoder holding its tail.
  // Only flush() can return this frame. No wrap or external drain follows.
  root.render(null);
  await waitFor(() => !el.querySelector("canvas"));
  setPlayheadValue(9e6, false, loop);
  drainTail = undefined;
  busyTail = true;
  const tailView = playing => root.render(React.createElement(VideoPanel, {
    key:"pause-tail", source:looping, pkg:clips, trackId:1, frameIndex:9, playing,
  }));
  tailView(true);
  await waitFor(() => drainTail && decoded.at(-1) === 9000);
  if (!playbackGate.deferLoop(1000, 16, 1)) failures.push("missing busy tail probe");
  const stopped = decoded.length;
  tailView(false);
  await waitFor(() => painted(9000) === 1);
  if (decoded.length !== stopped || playbackGate.deferLoop(1016, 16, 1))
    failures.push("same-index pause did not release the loop probe for flush");
  root.render(null);
  await waitFor(() => !el.querySelector("canvas"));
  // Two full laps of a short recording. Only the first lap may ask the
  // worker for the resident loop IDR and deltas. Decode every sample again.
  let coldKeys = 0;
  const short = {...looping, residentKey(...args) {
    coldKeys++;
    return looping.residentKey(...args);
  }};
  const firstInput = decoded.length;
  setPlayheadValue(0,true);
  root.render(React.createElement(VideoPanel, {
    key:"short",source:short,pkg:clips,trackId:1,frameIndex:0,playing:true,denseWall:true,
  }));
  await waitFor(()=>decoded.length >= firstInput+3 && painted(0)===1);
  let coldReads;
  for (let lap=0;lap<2;lap++) {
    for (let i=1;i<10;i++) {
      setPlayheadValue(i*1e6,false,i>=8 ? loop : undefined);
      await waitFor(()=>painted(i*1000)===1);
    }
    await waitFor(()=>decoded.at(-1)===0);
    setPlayheadValue(0,false,{...loop,wrapped:true});
    await waitFor(()=>painted(0)===1 && decoded.at(-1)===2000);
    if (!lap) coldReads = batches.length;
  }
  const sequence = decoded.slice(firstInput);
  if (sequence.length !== 23 || sequence.some((time,i)=>time!==i%10*1000) ||
      batches.length !== coldReads || coldKeys !== 1)
    failures.push("warm-loop input order or duplicate reads "+[sequence,coldKeys,coldReads,batches.length]);
  // The decoder is two ticks behind. The previous demand can still
  // advance the picture once, without redrawing its entire dependency run.
  await new Promise(resolve=>setTimeout(resolve,110));
  withheld = [];
  setPlayheadValue(3e6);
  await waitFor(()=>withheld.length === 3 && painted(2000)===1);
  setPlayheadValue(7e6);
  await waitFor(()=>withheld.length === 7);
  const overdue = withheld;
  withheld = undefined;
  await new Promise(resolve=>setTimeout(resolve,110));
  const latePaints = drawn.length;
  for (const deliver of overdue) deliver();
  if (drawn.slice(latePaints).join() !== "3000,6000,7000")
    failures.push("late demand stalled or repainted obsolete dependencies "+drawn.slice(latePaints));
  setPlayheadValue(0,true);
  await waitFor(()=>decoded.at(-1)===2000 && painted(0)===1);
  // Even after a long gap a manual seek must not borrow the last frame.
  await new Promise(resolve=>setTimeout(resolve,110));
  withheld = [];
  const seekPaints = drawn.length;
  setPlayheadValue(6e6,true);
  await waitFor(()=>withheld.length >= 4);
  if (drawn.length !== seekPaints) failures.push("manual seek borrowed an earlier surface");
  const releaseSeek = withheld;
  withheld = undefined;
  for (const deliver of releaseSeek) deliver();
  await waitFor(()=>painted(6000)===1);
  root.render(null);
  await waitFor(() => !el.querySelector("canvas"));
  // A cold wall key accepted after the ordinary idle-flush delay must
  // not make Play re-seed the decoder. Release from a real delayed task.
  const coldStart = decoded.length;
  setPlayheadValue(0,true);
  withheld = [];
  const coldView = playing => root.render(React.createElement(VideoPanel, {
    key:"cold-wall",source:batched,pkg:clips,trackId:1,frameIndex:0,playing,denseWall:true,
  }));
  coldView(false);
  await waitFor(()=>withheld.length===1);
  const [releaseCold] = withheld;
  withheld = undefined;
  await new Promise(resolve=>setTimeout(resolve,65));
  releaseCold();
  await waitFor(()=>painted(0)===1);
  coldView(true);
  await waitFor(()=>decoded.at(-1)===2000);
  if (decoded.slice(coldStart).join() !== "0,1000,2000")
    failures.push("cold wall forced a second key decode");
  // A refresh just painted the key. Reordering should now use only the
  // normal output path rather than uploading an extra stale surface.
  const fresh = drawn.length;
  withheld = [];
  setPlayheadValue(4e6);
  await waitFor(()=>withheld.length>=2);
  if (drawn.length !== fresh) failures.push("redundant upload right after paint");
  const deliverFresh = withheld;
  withheld = undefined;
  for (const deliver of deliverFresh) deliver();
  await waitFor(()=>painted(4000)===1);
  root.render(null);
  await waitFor(() => !el.querySelector("canvas"));
  // Independent panels share the same source, but the second track's
  // first read is late. A seek must discard the queued first sample.
  const initial = drawn.length;
  let unblock, stalled = false;
  const slow = new Promise(resolve => { unblock = resolve; });
  const paired = {...batched, keyframe_packet:source.delayedKey,
    async video_frame_batch(track, first, count, through) {
      if (track===2 && first===0) { stalled=true; await slow; }
      return batched.video_frame_batch(track, first, count, through);
    }};
  const pair = index => root.render([1,2].map(trackId => React.createElement(VideoPanel, {
    key:trackId, source:paired, pkg:dense, mediaRenderer:"2d", trackId, frameIndex:index,
  })));
  setPlayheadValue(5e6,true);
  pair(5);
  await waitFor(()=>stalled && decoded.at(-1)===5000);
  setPlayheadValue(24e6,true);
  pair(24);
  await waitFor(()=>painted(24000)===2);
  unblock();
  await new Promise(resolve=>setTimeout(resolve,30));
  if (drawn.slice(initial).join()!=="24000,24000") failures.push("cold seek painted a stale frame or IDR");
  root.render(null);
  await waitFor(() => !el.querySelector("canvas"));
  // A cold wall opening between keys must retain the decoded prefix while
  // the last output is still in flight, so Play can continue from it.
  const beforeFlush = flushes, beforePaint = drawn.length;
  withheld = [];
  setPlayheadValue(5e6,true);
  const coldPair = playing => root.render([1,2].map(trackId => React.createElement(VideoPanel, {
    key:trackId, source:batched, pkg:dense, mediaRenderer:"2d", trackId,
    frameIndex:5, playing, denseWall:true,
  })));
  coldPair(false);
  await waitFor(()=>withheld.length===12);
  await new Promise(resolve=>setTimeout(resolve,150));
  // Return only the prefix on each lane. Progress at 400 ms must extend
  // the wait once, but Play must not wait for another timer.
  const delayed = withheld;
  withheld = undefined;
  for (const send of delayed) if (send.pts!==5000) send();
  await new Promise(resolve=>setTimeout(resolve,290));
  for (const send of delayed) if (send.pts===5000) send();
  await waitFor(()=>drawn.length===beforePaint+2);
  const beforePlay = decoded.length;
  coldPair(true);
  await waitFor(()=>decoded.length>beforePlay);
  if (flushes!==beforeFlush || decoded.slice(beforePlay).includes(0))
    failures.push("cold wall flushed a pending GOP prefix before Play");

  // A decoder holding the target for reordering still needs a bounded
  // flush even when neither the source nor the paused clock advances.
  root.render(null);
  await waitFor(() => !el.querySelector("canvas"));
  const stalledFlushes = flushes;
  needsDrain = true;
  setPlayheadValue(5e6,true);
  coldPair(false);
  await waitFor(()=>painted(5000)===2);
  if (flushes!==stalledFlushes+2) failures.push("paused reordered targets did not drain exactly once");
  root.unmount();
  el.remove();
  return { drawn:previous, decoded, batches, failures };
});

const expected = [5000, 6000, 8000, 24000, 44000, 15000, 16000, 17000, 2000, 28000];
const ok = JSON.stringify(result.drawn) === JSON.stringify(expected) &&
  result.failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ...result, errors }));
await browser.close();
if (!ok) process.exit(1);
