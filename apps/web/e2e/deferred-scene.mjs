import assert from "node:assert/strict";
import { chromium } from "playwright";

// Same input, GL context and camera for both paths. Read the full drawing
// buffer so that premultiplication, depth or flipped axes cannot go unnoticed.
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport: {width: 1280, height: 720}});
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  const url = new URL(process.env.APP_URL ?? "http://localhost:5183");
  url.search = "?pkg=/samples/drive&lang=zh&msaa=off";
  await page.goto(url.href);
  await page.waitForFunction(() => window.__xvScene?.points?.vertexCount && window.__xvCamera);
  const result = await page.evaluate(async () => {
    const {createSceneRendererWebGL2} = await import("/src/scene/rendererWebGL2.ts");
    const scene = window.__xvScene;
    const camera = window.__xvCamera;
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:absolute;top:0;left:0;width:420px;height:280px";
    document.body.append(canvas);
    const renderer = createSceneRendererWebGL2(canvas);
    const gl = canvas.getContext("webgl2");
    const pixels = () => {
      const bytes = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      return new Uint32Array(bytes.buffer);
    };
    const diff = (a,b) => a.reduce((n,v,i)=>n+Number(v!==b[i]),0);
    const redraw = c => renderer.render(scene,c);
    const other = {...camera, yaw:camera.yaw+0.75};
    let blits = 0;
    const blit = gl.blitFramebuffer.bind(gl);
    gl.blitFramebuffer = (...args) => { blits++; blit(...args); };
    try {
      renderer.setTextAtlas(scene.texts.labels);
      const wait = async () => {
        const start = performance.now();
        while (!blits && performance.now()-start < 2000) await new Promise(requestAnimationFrame);
      };
      redraw(camera);
      const reference = pixels();
      redraw(other);
      const moved = diff(reference,pixels());
      renderer.render(scene,camera,true);
      if (canvas.dataset.softwareGl==="true") await wait();
      const changed = diff(reference,pixels());
      renderer.render(scene,other,true);
      redraw(camera);
      await new Promise(r=>setTimeout(r,220));
      const stale = diff(reference,pixels());
      canvas.style.width="512px";
      renderer.render(scene,other,true);
      await new Promise(r=>setTimeout(r,240));
      const resized=pixels();
      redraw(other);
      const resizedDiff=diff(resized,pixels());
      return {software:canvas.dataset.softwareGl==="true",blits,changed,moved,stale,resizedDiff,
        colors:new Set(reference).size,error:gl.getError()};
    } finally {
      renderer.destroy();
      canvas.remove();
    }
  });
  console.log(result);
  assert.ok(result.colors>10 && result.moved>100);
  if (result.software) assert.equal(result.blits,2);
  assert.equal(result.error,0);
  for (const k of ["changed","stale","resizedDiff"]) assert.equal(result[k],0);
  assert.deepEqual(errors,[]);
  console.log("OK WebGL full frame, paused view and resize");
} finally { await browser.close(); }
