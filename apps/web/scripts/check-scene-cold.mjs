// One fresh browser per capture. Start a production preview and point
// APP_URL at its origin. Only the public synthetic scene is opened.
import {chromium} from "playwright";
import {angleRenderer, gpuLaunchOptions} from "../e2e/lib/native-gpu.mjs";

const browser = await chromium.launch(gpuLaunchOptions());
try {
  const page = await browser.newPage({viewport:{width:1600,height:950}});
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype,"gpu",{get:()=>undefined, configurable:true});
    const capture = window.sceneCapture = {links:0,shaderChecks:0,programChecks:0};
    const create = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
      if (kind !== "webgl2" || !this.matches(".xv-scene-canvas") || capture.start != null)
        return create.call(this,kind,...args);
      capture.start = performance.now();
      const gl = create.call(this,kind,...args);
      if (!gl) throw Error("WebGL2 unavailable");
      for (const [method,key] of [["linkProgram","links"],["getShaderParameter","shaderChecks"],["getProgramParameter","programChecks"]]) {
        const original = gl[method].bind(gl);
        gl[method] = (...params) => {
          const result = original(...params);
          capture[key]++;
          capture.setupMs = performance.now()-capture.start;
          return result;
        };
      }
      for (const method of ["drawArrays","drawElements","drawElementsInstanced","drawArraysInstanced"]) {
        const original = gl[method].bind(gl);
        gl[method] = (...params) => {
          const result = original(...params);
          capture.firstDrawMs ??= performance.now()-capture.start;
          return result;
        };
      }
      return gl;
    };
  });
  await page.goto(new URL("/?pkg=/samples/drive&theme=light&t=6",process.env.APP_URL ?? "http://127.0.0.1:5297").href);
  await page.waitForFunction(() => {
    if (window.sceneCapture.firstDrawMs == null) return false;
    const source = document.querySelector(".xv-scene-canvas");
    if (!source?.width || !source.height) return false;
    const ctx = new OffscreenCanvas(96,54).getContext("2d");
    ctx.drawImage(source,0,0,96,54);
    const colors = new Set(new Uint32Array(ctx.getImageData(0,0,96,54).data.buffer)).size;
    if (colors <= 4) return false;
    Object.assign(window.sceneCapture,{colors,width:source.width,height:source.height,software:source.dataset.softwareGl});
    return true;
  },null,{timeout:15000});
  const report = await page.evaluate(()=>window.sceneCapture);
  if (errors.length || !report.links || !report.programChecks ||
      (process.argv.includes("--gpu") && report.software !== "false"))
    throw Error(JSON.stringify({report,errors}));
  console.log(JSON.stringify({...report,chromium:browser.version(),angle:await angleRenderer(browser)}));
} finally {
  await browser.close();
}
