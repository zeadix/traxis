import { swiftshader } from "./lib/swiftshader.mjs";
// Exercise the real React consumers with synthetic pixels and a paused track.
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {panelHost} from "./lib/panel-host.mjs";

const nativeVulkan = process.argv.includes("--native-vulkan");
const browser = await chromium.launch({args: nativeVulkan ? ["--enable-unsafe-webgpu", "--use-angle=vulkan", "--use-vulkan=native", "--enable-features=Vulkan", "--enable-unsafe-swiftshader"] : swiftshader});
try {
  const page = await browser.newPage();
  const errors = [];
  page.setDefaultTimeout(10000);
  page.on("pageerror", error => errors.push(error.message));
  if (!nativeVulkan) await page.addInitScript(() => {
    if (!window.GPUAdapter) return;
    // A deliberate destroy normally reports "destroyed". Exercise the browser
    // crash notification separately, while retaining the real rendering APIs.
    const request = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function(...args) {
      const device = await request.apply(this,args);
      const lost = device.lost.then(info => window.simulateReset ? {reason:"unknown"} : info);
      Object.defineProperty(device,"lost",{value:lost});
      return device;
    };
  });
  // Retain module URLs for the full Vite dependency graph, including HMR queries.
  await page.addInitScript(() => performance.setResourceTimingBufferSize(4096));
  await panelHost(page);
  const hasGPU = await page.evaluate(async () => {
    const {root,h} = window.fixture;
    const {ImagePanel} = await import("/src/ImagePanel.tsx");
    const {VideoPanel} = await import("/src/VideoPanel.tsx");
    // Use the same Vite module instances (including their HMR query) as the panels.
    const moduleURL = file => performance.getEntriesByType("resource")
      .map(r => r.name).find(url => new URL(url).pathname.endsWith(file));
    const {sessionFor} = await import(moduleURL("/src/replaySession.ts"));
    const {prepareMediaCapture, getSharedDevice} = await import(moduleURL("/src/gpu/video-pipeline.ts"));
    const pixels = document.createElement("canvas");
    pixels.width = 1280;
    pixels.height = 720;
    const ctx = pixels.getContext("2d");
    ctx.fillStyle = "rgb(18,100,209)";
    ctx.fillRect(0,0,1280,720);
    ctx.fillStyle = "rgb(194,20,88)";
    ctx.fillRect(0,360,1280,360);
    const base64 = pixels.toDataURL().split(",")[1];
    // Keep the original pixels independent of browser GPU-process restarts,
    // just as a camera packet remains available from its recording.
    const raw = ctx.getImageData(0,0,1280,720).data;
    const frameAt = timestamp => new VideoFrame(raw,{format:"RGBA",codedWidth:1280,codedHeight:720,timestamp});
    let decodes = 0;
    window.VideoDecoder = class {
      state = "unconfigured";
      decodeQueueSize = 0;
      constructor(init) { this.init = init; }
      configure() { this.state = "configured"; }
      reset() { this.state = "unconfigured"; }
      close() { this.state = "closed"; }
      async flush() {}
      decode(chunk) {
        decodes++;
        this.init.output(frameAt(chunk.timestamp));
      }
    };
    const ds = {
      baseUrl:"mem:synthetic-image", kind:"xvp",
      raw_message_bytes:() => new TextEncoder().encode('{"boxes":[]}'),
      latest_log_time:(_,ns) => ns,
      async video_extradata(){return new Uint8Array([4,0,0,0,0x67,0x42,0,0x1e]);},
      async video_frame(){return new Uint8Array([1,0,0,0,1]);},
      async frame_is_keyframe(){return true;},
      async frame_pts(){return 321000;},
      async gop_first_frame(){return 0;},
      image_message:(_,t) => JSON.stringify({format:"png",base64,t,size:base64.length,frameId:"optical"}),
    };
    const channels = [{id:1,topic:"/camera",schemaName:"foxglove.CompressedImage",encoding:"protobuf"},
      {id:2,topic:"/marks",schemaName:"annotations",encoding:"json"}];
    const track = sessionFor(ds).track(42);
    const {useMediaSurface} = await import(moduleURL("/src/gpu/useMediaSurface.ts"));
    const sources = [{},{}], outputs = [];
    function View({index,preference="2d",dense=false}) {
      const {canvasRef,canvasKey,present} = useMediaSurface({
        source:sources[index], kind:"video", preference,
        wall:dense?sources[index]:undefined, denseWall:dense, highRate:dense,
        current:()=>frameAt(index+1),
        displayed(canvas,ts){ canvas.dataset.ptsUs = String(ts); },
        error(err){ throw err; },
      });
      outputs[index] = present;
      return h("canvas",{key:canvasKey,ref:canvasRef,"data-media-kind":"video"});
    }
    window.mediaTest = {
      decodes:()=>decodes,
      async resetDevice(){
        window.simulateReset = true;
        const device = await getSharedDevice();
        device.destroy();
        await device.lost;
      },
      wall(preference){ root.render(h(View,{index:0,preference,dense:true})); },
      switchSource(index){ root.render(h(View,{index})); },
      lateFrame(index) {
        const stale = frameAt(900);
        outputs[index](stale);
        return stale.format === null;
      },
      image(mediaRenderer, timeNs = 456000, overlay = false) {
        root.render(h(ImagePanel,{ds,channels,channelId:1,timeNs,settings:{mediaRenderer,overlay2D:overlay?2:undefined}}));
      },
      video(mediaRenderer) {
        root.render(h(VideoPanel,{source:ds,trackId:42,frameIndex:0,mediaRenderer}));
      },
      sample(el) {
        prepareMediaCapture(el);
        const target = document.createElement("canvas");
        target.width = 1; target.height = 2;
        const c = target.getContext("2d");
        // Read the center of each color band without mipmap blending across the seam.
        c.drawImage(el,640,180,1,1,0,0,1,1);
        c.drawImage(el,640,540,1,1,0,1,1,1);
        return Array.from(c.getImageData(0,0,1,2).data);
      },
      release() {
        root.unmount();
        return !track.currentFrame();
      },
    };
    return !!await getSharedDevice();
  });
  const media = page.locator("#panel-fixture [data-media-kind]");
  const check = async (kind,backend,pts) => {
    await page.waitForFunction(({kind,backend,pts})=>{
      const el = document.querySelector("#panel-fixture [data-media-kind]");
      return el?.dataset.mediaBackend === backend && el.dataset.mediaKind === kind &&
        el.dataset.ptsUs === pts && Number(el.dataset.mediaFrames) > 0;
    },{kind,backend,pts});
    const colors = await media.evaluate(el => window.mediaTest.sample(el));
    const reference = [18,100,209,255,194,20,88,255];
    assert.ok(colors.every((v,i)=>Math.abs(reference[i]-v)<5), backend+" pixels "+colors);
  };
  const preferred = hasGPU ? "webgpu" : "webgl2";
  await page.evaluate(()=>window.mediaTest.image("auto"));
  await check("image","native","456");
  await page.evaluate(()=>window.mediaTest.image("auto",456000,true));
  await page.waitForFunction(() => document.querySelector("#panel-fixture canvas[data-media-kind=image][data-pts-us]"));
  const software = await media.getAttribute("data-media-fallback") === "softwareImage";
  await check("image",software ? "2d" : preferred,"456");
  if (process.argv.includes("--measure")) {
    // Decoded frame publication latency. Includes reading the synthetic PNG and
    // React scheduling. Deliberately excludes physical display/scanout time.
    console.log("Chromium", browser.version(), "1280x720 PNG, warm single panel, ms");
    console.log(await page.evaluate(async () => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const ext = gl?.getExtension("WEBGL_debug_renderer_info");
      const webgl2 = ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      const info = (await navigator.gpu?.requestAdapter())?.info;
      return {webgl2, webgpu:[info?.vendor, info?.architecture, info?.description].join(" ")};
    }));
    const measurements = await page.evaluate(async ({hasGPU,nativeVulkan}) => {
      const host = window.fixture.host;
      const results = [];
      let ns = 1e6;
      for (const mode of ["auto","2d","webgl2",...(hasGPU ? ["webgpu"] : [])]) {
        const elapsed = [];
        const backend = mode === "auto" ? "native" : mode;
        for (let i = 0; i < 24; ++i) {
          ns += 1e6;
          const start = performance.now();
          const actual = await new Promise((resolve,reject)=>{
            const observer = new MutationObserver(()=>{
              const el = host.querySelector("[data-media-kind=image]");
              if (el?.dataset.logNs !== String(ns) || (el.tagName==="IMG" && !el.complete)) return;
              const fallback = nativeVulkan && backend === "webgpu" &&
                el.dataset.mediaBackend === "webgl2" && el.dataset.mediaFallback === "webgpu";
              if (el.dataset.mediaBackend !== backend && !fallback) return;
              clearTimeout(timer);
              observer.disconnect();
              resolve(el.dataset.mediaBackend);
            });
            const timer = setTimeout(()=>{observer.disconnect();reject(Error("stalled "+mode+" "+JSON.stringify(host.querySelector("[data-media-kind=image]")?.dataset)));},3000);
            observer.observe(host,{subtree:true,childList:true,attributes:true,attributeFilter:["data-media-frames","data-log-ns"]});
            window.mediaTest.image(mode,ns);
          });
          if (actual !== backend) {
            results.push({backend, fallback:actual, stamp:String(ns/1000)});
            break;
          }
          if (i>=4) elapsed.push(performance.now()-start);
          await new Promise(resolve=>requestAnimationFrame(resolve));
        }
        if (elapsed.length !== 20) continue;
        elapsed.sort((a,b)=>a-b);
        results.push({backend,n:elapsed.length,median:elapsed[10].toFixed(1),p95:elapsed[18].toFixed(1)});
      }
      return results;
    },{hasGPU,nativeVulkan});
    console.table(measurements);
    const lost = measurements.find(v=>v.fallback);
    if (lost) {
      assert.equal(await media.getAttribute("data-media-fallback"),"webgpu");
      await check("image","webgl2",lost.stamp);
    }
  }
  if (!nativeVulkan) {
    // Emulate the measured adapter for the one-time probe. Exercise real
    // VideoFrame drawing, manual override and a failed direct draw on pause.
    await page.evaluate(()=>{
      const get=WebGL2RenderingContext.prototype.getParameter;
      Object.defineProperty(navigator,"userAgent",{configurable:true,value:"Linux Chrome/148"});
      WebGL2RenderingContext.prototype.getParameter=function(key){
        if(key===0x9246) {
          WebGL2RenderingContext.prototype.getParameter=get;
          return "ANGLE (NVIDIA, GeForce)";
        }
        return get.call(this,key);
      };
      window.mediaTest.wall("auto");
    });
    await check("video","2d","1");
    assert.equal(await media.getAttribute("data-media-fallback"),null);
    await page.evaluate(()=>window.mediaTest.wall("webgl2"));
    await check("video","webgl2","1");
    assert.equal(await media.getAttribute("data-media-fallback"),"forced");
    await page.evaluate(()=>{
      const get=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(type,...args){
        if(type==="2d" && this.closest("#panel-fixture")) {
          HTMLCanvasElement.prototype.getContext=get;
          window.directRefused=true;
          return null;
        }
        return get.call(this,type,...args);
      };
      window.mediaTest.wall("auto");
    });
    await page.waitForFunction(()=>window.directRefused);
    await check("video",preferred,"1");
    await page.evaluate(()=>{ delete navigator.userAgent; });
  }
  for (const kind of ["image","video"]) {
    const stamp = kind === "video" ? "321" : "456";
    for (const setting of ["2d","webgpu","webgl2"]) {
      await page.evaluate(({kind,setting})=>window.mediaTest[kind](setting),{kind,setting});
      if (nativeVulkan && setting === "webgpu" && hasGPU) {
        await page.waitForFunction(({kind,stamp})=>{
          const el = document.querySelector("#panel-fixture [data-media-kind]");
          return el?.dataset.mediaKind === kind && el.dataset.ptsUs === stamp &&
            (el.dataset.mediaBackend === "webgpu" || el.dataset.mediaFallback === "webgpu");
        },{kind,stamp});
        // Some Vulkan / software WebGPU pairs fail only on swapchain presentation.
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
        const actual = await media.getAttribute("data-media-backend");
        if (actual !== "webgpu") {
          assert.equal(actual,"webgl2");
          assert.equal(await media.getAttribute("data-media-fallback"),"webgpu");
        }
        await check(kind,actual,stamp);
        console.log("Native Vulkan, requested WebGPU",kind,actual);
      } else await check(kind,setting === "webgpu" ? preferred : setting,stamp);
    }
    await media.evaluate(el => el.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext());
    await check(kind,"2d",stamp);
    assert.equal(await media.getAttribute("data-media-fallback"),"webgl2");
  }
  if (!nativeVulkan) {
    assert.equal(await page.evaluate(()=>window.mediaTest.decodes()),1);
    if (hasGPU) {
      const shown = Number(await media.getAttribute("data-media-frames"));
      await page.evaluate(()=>window.mediaTest.resetDevice());
      await page.waitForFunction(n=>Number(document.querySelector("#panel-fixture [data-media-kind]")?.dataset.mediaFrames)>n,shown);
      assert.equal(await page.evaluate(()=>window.mediaTest.decodes()),2);
      await check("video","2d","321");
    }
  }
  // No GL context available before first draw. Images and video must both
  // repaint even if the source does not emit another frame.
  await page.evaluate(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type,...opts) {
      if (type === "webgl2" && this.closest("#panel-fixture")) return null;
      return get.call(this,type,...opts);
    };
    window.mediaTest.image("webgl2");
  });
  await check("image","2d","456");
  await page.evaluate(()=>window.mediaTest.video("webgl2"));
  await check("video","2d","321");
  assert.match(await media.getAttribute("data-media-codec"),/^avc1\./);
  for (const index of [0,1]) {
    await page.evaluate(i=>window.mediaTest.switchSource(i),index);
    await check("video","2d",String(index+1));
  }
  assert.equal(await page.evaluate(()=>window.mediaTest.lateFrame(0)),true);
  assert.equal(await media.getAttribute("data-pts-us"),"2");
  assert.equal(await page.evaluate(()=>window.mediaTest.release()),true);
  assert.equal(await page.evaluate(()=>window.mediaTest.lateFrame(1)),true);
  assert.deepEqual(errors,[]);
  console.log("OK native and composited image, paused video, pixels, GL loss, unavailable GL, frame cleanup", {hasGPU,software});
} finally { await browser.close(); }
