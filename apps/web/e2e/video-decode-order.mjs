// Exercise overlapping frame requests and seek with a deterministic decoder and delayed source.
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
await page.goto(process.env.APP_URL ?? "http://127.0.0.1:5183/", { waitUntil: "domcontentloaded" });

const result = await page.evaluate(async () => {
  const { default: React } = await import("/node_modules/.vite/deps/react.js");
  const { default: { createRoot } } = await import("/node_modules/.vite/deps/react-dom_client.js");
  const { VideoPanel } = await import("/src/VideoPanel.tsx");
  const drawn = [];
  const decoded = [];
  const failures = [];
  let releaseFrame;
  let waitingForFrame;
  const frameWaiting = new Promise((resolve) => { waitingForFrame = resolve; });
  const frameGate = new Promise((resolve) => { releaseFrame = resolve; });
  let delayFrame = false;
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
    if (this.closest("#video-test") && kind === "2d") return { drawImage: (frame) => drawn.push(frame.timestamp) };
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
      this.init.output({ timestamp: chunk.timestamp, displayWidth: 16, displayHeight: 16, clone() { return {...this}; }, close() {} });
    }
    async flush() { this.needsKey = true; await new Promise((resolve) => setTimeout(resolve, 15)); }
  };
  const source = {
    async video_extradata() { return new Uint8Array([4, 0, 0, 0, 0x67, 0x42, 0, 0x1e]); },
    async video_frame(_track, index) {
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
  const {setPlayheadValue}=await import("/src/playheadStore.ts");
  const pkg={frame_pts:i=>i*1e6,frame_first:()=>0,frame_count:()=>100,
    gop_first_frame:i=>Math.floor(i/10)*10,seek_video:t=>JSON.stringify({1:Math.floor(t/1e6)})};
  root.render(React.createElement(VideoPanel,{source,pkg,trackId:1,frameIndex:15,playing:true}));
  await new Promise(r=>setTimeout(r,80));
  setPlayheadValue(16e6);
  await waitFor(()=>decoded.at(-1)===17000);
  if(drawn.at(-1)!==16000)failures.push("future PTS presented");
  setPlayheadValue(17e6);
  await waitFor(()=>decoded.at(-1)===18000);
  if(drawn.at(-1)!==17000)failures.push("future PTS presented");
  setPlayheadValue(2e6);
  await waitFor(()=>drawn.at(-1)===2000);
  root.unmount();
  el.remove();
  return { drawn, decoded, failures };
});

const expected = [5000, 6000, 8000, 24000, 44000, 15000, 16000, 17000, 2000];
const ok = JSON.stringify(result.drawn) === JSON.stringify(expected) &&
  result.failures.length === 0 && errors.length === 0;
console.log(JSON.stringify({ ...result, errors }));
await browser.close();
if (!ok) process.exit(1);
