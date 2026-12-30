// Requires: python3 -B tests/synth/gen_stream.py --missing
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {streamLevels} from "../../src/showcase/stream.ts";

const base=process.env.APP_URL ?? "http://127.0.0.1:5183";
const browser=await chromium.launch({args:["--enable-unsafe-swiftshader"]});
try {
  for(const level of streamLevels) {
    const page=await browser.newPage({viewport:{width:1500,height:950}});
    page.setDefaultTimeout(15000);
    const count=level==="light"?4:9;
    const errors=[],responses=[];
    page.on("pageerror",error=>errors.push(error.message));
    page.on("response",response=>{
      if(response.url().endsWith(".xvp"))responses.push([response.url(),response.status()]);
    });
    const url=new URL(base);
    url.search=new URLSearchParams({sample:"streaming",level,lang:"en",t:"3"});
    try {
      await page.goto(url.href);
      await page.locator('[data-panel-type="scene3d"] canvas').first().waitFor();
      await page.waitForFunction(n=>document.querySelectorAll("[data-camera] canvas[data-pts-us]:not([hidden])").length===n,count);
      const stats=page.locator("[data-stream-ranges]");
      await stats.filter({hasText:/Network [0-9.]+ MB/}).waitFor();
      assert.ok(Number.parseFloat(await stats.locator("b").first().innerText())>0);
      const pts=await page.locator("[data-camera] canvas[data-pts-us]").evaluateAll(nodes=>nodes.map(n=>n.dataset.ptsUs));
      assert.equal(new Set(pts).size,1);
      await page.keyboard.press("Space");
      await page.waitForFunction(({pts,count})=>{
        const all=Array.from(document.querySelectorAll("[data-camera] canvas[data-pts-us]"));
        return all.length===count && all.every((node,i)=>Number(node.dataset.ptsUs)>Number(pts[i]));
      },{pts,count});
      await page.keyboard.press("Space");
      for(const view of [1,2,0]) {
        await page.locator('[data-stream-view="'+view+'"]').click();
        if(view===1) await page.locator('[data-panel-type="scene3d"]').waitFor({state:"detached"});
        else await page.locator('[data-panel-type="'+(view===2?"health":"scene3d")+'"]').first().waitFor();
        assert.equal(await page.locator("[data-camera]").count(),count);
      }
      assert.deepEqual(errors,[]);
      assert.ok(responses.some(([,status])=>status===206));
      assert.ok(responses.every(([address])=>address.endsWith("/stream-"+level+".xvp")));
      console.log("OK",level,count,"cameras, synchronized seek and playback, 3 views,",await stats.innerText());
    } catch (e) {
      console.log(level,errors,responses.slice(0,3), (await page.locator("body").innerText()).slice(0,1200));
      throw e;
    } finally { await page.close(); }
  }
} finally {await browser.close();}
