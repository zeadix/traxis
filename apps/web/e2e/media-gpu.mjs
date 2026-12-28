import { swiftshader } from "./lib/swiftshader.mjs";
import { gpuLaunchOptions } from "./lib/native-gpu.mjs";
/** Synthetic image/video probes. No recording, remote media or running workspace required. */
import assert from "node:assert/strict";
import {chromium} from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const native = process.argv.includes("--gpu");
const browser = await chromium.launch(gpuLaunchOptions(native ? [] : swiftshader));
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/media-render-test", route => route.fulfill({contentType:"text/html", body:"<body></body>"}));
  await page.goto(new URL("/media-render-test", base).href);
  if (native) {
    const colors = await page.evaluate(async () => {
      const {createMediaGL} = await import("/src/gpu/media-gl.ts");
      const canvas = document.createElement("canvas");
      document.body.appendChild(canvas);
      const surface = createMediaGL(canvas, {kind:"video",captureFrame:()=>frames[0].clone()}, () => {}, true);
      if (!surface || surface.software !== false) throw Error("Native GL unavailable");
      const source = document.createElement("canvas");
      source.width = source.height = 32;
      const paint = source.getContext("2d");
      const gl = canvas.getContext("webgl2");
      const read = () => {
        const color = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, color);
        return [...color];
      };
      const frames = ["red","lime","blue"].map(color => {
        paint.fillStyle = color;
        paint.fillRect(0,0,32,32);
        return new VideoFrame(source, {timestamp:1});
      });
      try {
        const [red, green, blue] = frames;
        surface.draw(red,32,32);
        surface.stage(green, 12);
        surface.redraw();
        const paused = read();
        surface.stage(green, 12);
        surface.draw(green,32,32,green);
        const advanced = read();
        surface.stage(red, 12);
        surface.draw(blue,32,32,blue);
        return [paused,advanced,read()];
      } finally {
        frames.forEach(f=>f.close());
        surface.dispose();
        canvas.remove();
      }
    });
    assert.deepEqual(colors, [[255,0,0,255],[0,255,0,255],[0,0,255,255]]);
    console.log("PASS native wall staged upload, paused redraw and same-PTS replacement");
  }
  const result = await page.evaluate(async () => {
    const {createMediaRenderer, getSharedDevice, prepareMediaCapture} = await import("/src/gpu/video-pipeline.ts");
    const check = (value, message) => { if (!value) throw Error(message); };
    const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
    const timeout = (promise, name) => Promise.race([
      promise, new Promise((_, reject) => setTimeout(() => reject(Error("Timeout: " + name)), 8000)),
    ]);
    const makeCanvas = (width, height) => Object.assign(document.createElement("canvas"), {width, height});
    const records = [], failures = [];
    const initialDevice = await getSharedDevice();
    const watchDevice = device => device?.addEventListener("uncapturederror", e => failures.push(e.error.message));
    watchDevice(initialDevice);
    document.documentElement.dataset.renderMonitor = "open";
    for (const backend of ["webgl2", "webgpu"]) {
      if (backend === "webgpu" && !initialDevice) continue;
      for (const kind of ["image", "video"]) {
        const video = kind === "video";
        const name = backend + " " + kind;
        const canvas = makeCanvas(1, 1);
        document.body.appendChild(canvas);
        const times = [];
        let lost, restored;
        const loss = new Promise(resolve => { lost = resolve; });
        const recovery = new Promise(resolve => { restored = resolve; });
        let expectLoss = false;
        const renderer = await createMediaRenderer(canvas, {
          kind, start:backend, onGpuTime: ms => times.push(ms),
          onFailure: failed => { if (expectLoss) lost(failed); else failures.push(name + " failed " + failed); },
          onRestored: restored,
        });
        if (!renderer && backend === "webgl2" && !canvas.getContext("webgl2")) {
          canvas.remove();
          break;
        }
        check(renderer?.backend === backend, name + " initialization");
        if (backend === "webgl2") {
          check(!canvas.getContext("webgl2").getContextAttributes().preserveDrawingBuffer, name + " preserved buffer");
        }

        // Non-square canvases detect swapped dimensions; half alpha detects double premultiplication.
        const input = makeCanvas(64,32);
        const paint = input.getContext("2d");
        paint.fillStyle = video ? "red" : "rgba(255,0,0,0.5)";
        paint.fillRect(0,0,32,16);
        paint.fillStyle = "lime";
        paint.fillRect(32,0,32,16);
        paint.fillStyle = "blue";
        paint.fillRect(0,16,64,16);
        const img = new Image();
        img.src = input.toDataURL();
        await img.decode();
        const copy = makeCanvas(64,32).getContext("2d", {willReadFrequently:true});
        function sample(source, label, tolerance = 2) {
          prepareMediaCapture(source);
          copy.clearRect(0,0,64,32);
          copy.drawImage(source,0,0);
          for (const [x,y,expected] of [
            [8,8,[255,0,0,video ? 255 : 128]],
            [48,8,[0,255,0,255]],
            [18,24,[0,0,255,255]],
          ]) {
            const rgba = [...copy.getImageData(x,y,1,1).data];
            check(rgba.every((v,i) => Math.abs(v - expected[i]) <= tolerance),
              name + " " + label + " at " + [x,y] + " got " + rgba + " expected " + expected);
          }
        }
        function draw(source) {
          check(renderer.render(source), name + " render");
          check(canvas.width === 64 && canvas.height === 32, name + " dimensions");
        }
        const smaller = makeCanvas(17,13);
        const first = video ? new VideoFrame(smaller, {timestamp:1}) : await createImageBitmap(smaller);
        try {
          check(renderer.render(first), name + " resize");
          check(canvas.width === 17 && canvas.height === 13, name + " odd size");
        } finally { first.close(); }
        if (video) {
          // The same three patches in limited-range BT.601, as a planar decoder frame.
          const size = 64 * 32;
          const bytes = new Uint8Array(size * 3 / 2);
          for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) {
            const [luma,u,v] = y >= 16 ? [41,240,110] : x < 32 ? [81,90,240] : [145,54,34];
            bytes[y * 64 + x] = luma;
            const chroma = size + (y >> 1) * 32 + (x >> 1);
            bytes[chroma] = u;
            bytes[chroma + size / 4] = v;
          }
          const planar = new VideoFrame(bytes, {
            timestamp:1, format:"I420", codedWidth:64, codedHeight:32,
            colorSpace:{primaries:"bt709",transfer:"bt709",matrix:"smpte170m",fullRange:false},
          });
          try { draw(planar); } finally { planar.close(); }
          sample(canvas,"I420",8);
        } else {
          draw(img);
          sample(canvas,"HTMLImageElement");
        }
        // Replacing pixels at a fixed resolution (and even a repeated PTS)
        // must update the same texture attachment used by paused exports.
        const alternate = makeCanvas(64,32);
        const color = alternate.getContext("2d");
        color.fillStyle = "magenta";
        color.fillRect(0,0,64,32);
        const replacement = video ? new VideoFrame(alternate,{timestamp:1}) : await createImageBitmap(alternate);
        try { draw(replacement); } finally { replacement.close(); }
        await tick();
        prepareMediaCapture(canvas);
        copy.clearRect(0,0,64,32);
        copy.drawImage(canvas,0,0);
        const pixel = copy.getImageData(8,8,1,1).data;
        check(pixel[0] >= 253 && pixel[1] <= 2 && pixel[2] >= 253 && pixel[3] === 255,
          name + " stale same-size replacement " + [...pixel]);
        const source = video ? new VideoFrame(input, {timestamp:2}) : await createImageBitmap(img);
        try {
          draw(source);
          check((video ? source.displayWidth : source.width) === 64, name + " borrowed pixels");
        } finally { source.close(); }
        await tick();
        await tick();
        sample(canvas, "paused copy");
        await tick();
        prepareMediaCapture(canvas);
        const blob = await new Promise(resolve => canvas.toBlob(resolve));
        const png = await createImageBitmap(blob);
        try { sample(png, "paused PNG"); }
        finally { png.close(); }

        if (video) {
          const stream = canvas.captureStream(30);
          const track = stream.getVideoTracks()[0];
          const reader = new MediaStreamTrackProcessor({track}).readable.getReader();
          try {
            prepareMediaCapture(canvas);
            const {value} = await timeout(reader.read(), name + " captured frame");
            try { sample(value, "paused stream", 8); }
            finally { value.close(); }
          } finally { track.stop(); await reader.cancel(); }
        }
        check(times.every(ms => Number.isFinite(ms) && ms > 0), name + " GPU timing");
        if (backend === "webgl2") {
          const gl = canvas.getContext("webgl2");
          check(gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) === null, name + " leaked read target");
          check(gl.getError() === gl.NO_ERROR, name + " GL error");
          expectLoss = true;
          gl.getExtension("WEBGL_lose_context").loseContext();
          check(await timeout(loss,name + " loss") === backend, name + " fallback backend");
          check(!renderer.render(img), name + " stale draw after GL loss");
        } else if (video) {
          initialDevice.destroy();
          await timeout(recovery,name + " rebuild");
          const replacement = await getSharedDevice();
          check(replacement && replacement !== initialDevice, name + " new shared device");
          watchDevice(replacement);
          const next = new VideoFrame(input,{timestamp:3});
          try { draw(next); } finally { next.close(); }
          await replacement.queue.onSubmittedWorkDone();
          sample(canvas, "restored device");
          expectLoss = true;
          replacement.destroy();
          check(await timeout(loss,name + " repeated loss") === backend, name + " bounded recovery");
        }
        renderer.destroy();
        renderer.destroy();
        check(!renderer.render(img), name + " draw after dispose");
        canvas.remove();
        records.push({name,software:renderer.software,times});
        if (backend === "webgl2" && video && renderer.software === false) {
          const {createMediaGL} = await import("/src/gpu/media-gl.ts");
          const wall = makeCanvas(1,1);
          document.body.appendChild(wall);
          const next = Promise.withResolvers();
          const recovered = createMediaGL(wall, {kind:"video",onRestored:next.resolve},
            ()=>next.reject(Error("native wall did not recover")), true);
          try {
            check(recovered?.draw(img,64,32),"native wall first draw");
            const extension = wall.getContext("webgl2").getExtension("WEBGL_lose_context");
            wall.addEventListener("webglcontextlost", () => setTimeout(()=>extension.restoreContext(),0), {once:true});
            extension.loseContext();
            await timeout(next.promise,"native wall restore");
            const restoredFrame = new VideoFrame(input,{timestamp:42});
            try { check(recovered.draw(restoredFrame,64,32),"native wall redraw"); }
            finally { restoredFrame.close(); }
            sample(wall,"restored wall pixels");
            records.push({name:"native wall restore",software:recovered.software,times:[]});
          } finally {
            recovered?.dispose();
            wall.remove();
          }
        }
      }
    }
    await tick();
    return {records, failures};
  });
  assert.deepEqual([...errors, ...result.failures], []);
  if (result.records.some(item=>item.name==="native wall restore"))
    console.log("PASS native wall context restoration and pixel checks");
  for (const backend of ["webgl2","webgpu"]) {
    const results = result.records.filter(item => item.name.startsWith(backend));
    if (!results.length) console.log("SKIP", backend, "device/context unavailable");
    else {
      assert.equal(results.length,2);
      console.log("PASS", backend, "image, RGB + I420 video, resize, alpha, paused export, capture, loss, cleanup", results);
    }
  }
  assert.ok(result.records.length > 0, "No GPU backend tested");
} finally {
  await browser.close();
}
