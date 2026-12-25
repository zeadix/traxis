import assert from "node:assert/strict";
import { chromium } from "playwright";

// Real WebCodecs frames and real raster workers. A generated moving pattern
// makes a stale surface, wrong row stride or swapped chroma visible.
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(process.env.APP_URL ?? "http://localhost:5183");
  const rows = await page.evaluate(async () => {
    const {wallRaster} = await import("/src/wallRaster.ts");
    const {directRaster} = await import("/src/videoPixels.ts");
    function pattern(width, height, timestamp) {
      const luma = width * height;
      const bytes = new Uint8Array(luma * 1.5);
      for (let i = 0; i < luma; i++) bytes[i] = 16 + ((i + timestamp) % 220);
      for (let i = luma; i < bytes.length; i++) bytes[i] = 80 + (i + timestamp) % 97;
      return new VideoFrame(bytes, {
        format:"I420", codedWidth:width, codedHeight:height, timestamp,
        colorSpace:{primaries:"bt709", transfer:"bt709", matrix:"bt709", fullRange:false},
      });
    }
    function pixels(source, width, height) {
      const ctx = new OffscreenCanvas(width,height).getContext("2d",{willReadFrequently:true});
      ctx.drawImage(source,0,0);
      return new Uint32Array(ctx.getImageData(0,0,width,height).data.buffer);
    }
    const result = [];
    for (const mode of ["worker","worker-2d","direct-rgba"]) {
      const canvas = document.createElement("canvas");
      const get = canvas.getContext.bind(canvas);
      if (mode === "worker-2d") canvas.getContext = (key,...args) =>
        key === "bitmaprenderer" ? null : get(key,...args);
      let pending;
      const shown = ts => pending.resolve(ts);
      const fail = err => pending.reject(err ?? Error("Worker failed"));
      const raster = mode === "direct-rgba"
        ? directRaster(get("2d",{willReadFrequently:true}),shown,fail)
        : wallRaster({},canvas,shown,fail);
      try {
        for (const [width,height,ts] of [[1920,1080,1000],[1920,1080,67667],[640,360,134333]]) {
          const frame = pattern(width,height,ts);
          const expected = pixels(frame,width,height);
          pending = Promise.withResolvers();
          const timer = setTimeout(() => fail(Error("Timeout: "+mode)),5000);
          let presented;
          try {
            raster.render(frame);
            presented = await pending.promise;
          } finally {
            clearTimeout(timer);
          }
          const actual = pixels(canvas,width,height);
          let different = 0;
          for (let i = 0; i < expected.length; i++) different += Number(expected[i] !== actual[i]);
          result.push({mode, path:canvas.dataset.raster, dimensions:canvas.width===width && canvas.height===height,
            time:ts===presented, different, released:frame.codedWidth===0});
        }
      } finally {
        raster.dispose();
      }
    }
    return result;
  });
  console.table(rows);
  assert.equal(rows.length,9);
  for (const row of rows) {
    assert.equal(row.mode,row.path);
    assert.ok(row.dimensions && row.time && row.released);
    assert.equal(row.different,0);
  }
  assert.deepEqual(errors,[]);
  assert.equal(page.workers().filter(w=>w.url().includes("wallRaster.worker")).length,0);
} finally {
  await browser.close();
}
