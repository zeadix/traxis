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
    // Observe the first actual paint, even if the decoder replaces a preview
    // before Playwright's next poll. The fixture starts at 1700000000 s.
    await page.addInitScript(()=>{
      window.firstPaints = {};
      new MutationObserver(records=>{
        for(const {target} of records){
          const camera=target.closest("[data-camera]")?.dataset.camera;
          if(camera && target.dataset.ptsUs && target instanceof HTMLCanvasElement) {
            window.firstPaints[camera] ??= {pts:Number(target.dataset.ptsUs),ms:performance.now()};
          }
        }
      }).observe(document,{subtree:true,attributes:true,attributeFilter:["data-pts-us"]});
    });
    // Reproduce staggered range returns even with a local server.
    let request=0;
    await page.route("**/stream-"+level+".xvp",async route=>{
      if (route.request().headers().range) await new Promise(r=>setTimeout(r,30+(request++%4)*50));
      await route.continue();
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
      const first=await page.evaluate(()=>Object.values(window.firstPaints));
      assert.ok(request > 0, "the test must exercise staggered range responses");
      const paint=first.map(f=>Math.round(f.ms));
      console.log(level,"first/all (ms)",Math.min(...paint),Math.max(...paint),"first PTS (us)",first.map(f=>f.pts));
      assert.deepEqual(first.map(f=>f.pts),Array(count).fill(1_700_000_003_000_000));
      assert.equal(new Set(pts).size,1);
      if(level==="smooth") {
        const sizes=await page.locator("[data-camera] canvas[data-pts-us]").evaluateAll(nodes=>nodes.map(c=>[c.width,c.height]));
        assert.deepEqual(sizes,Array(9).fill([1920,1080]));
        await page.locator('[data-scene-points="10000"]').first().waitFor();
      }
      await page.keyboard.press("Space");
      await page.waitForFunction(({pts,count})=>{
        const all=Array.from(document.querySelectorAll("[data-camera] canvas[data-pts-us]"));
        return all.length===count && all.every((node,i)=>Number(node.dataset.ptsUs)>Number(pts[i]));
      },{pts,count});
      if(level==="smooth") {
        // The original wall keeps its toolbar mounted. Capture must still
        // use the current clock, including when no grid state has changed.
        await page.waitForFunction(()=>Number(document.querySelector("[data-camera] canvas[data-pts-us]").dataset.ptsUs)
          >= 1_700_000_003_300_000);
        const download=page.waitForEvent("download");
        const shown=await page.locator(".xv-wall-actions").getByRole("button",{name:"PNG",exact:true})
          .evaluate(button=>{
            const seconds=parseFloat(document.querySelector(".xv-player__time").textContent);
            button.click();
            return seconds;
          });
        const image=await download;
        const fileTime=Number(/^cameras-(\d+)\.png$/.exec(image.suggestedFilename())?.[1]);
        assert.ok(Math.abs((fileTime-1_700_000_000_000_000_000)/1e9-shown)<.02,"stale capture timestamp");
        await image.delete();
      }
      await page.keyboard.press("Space");
      for(const view of [1,2,0]) {
        await page.locator('[data-stream-view="'+view+'"]').click();
        if(view===1) await page.locator('[data-panel-type="scene3d"]').waitFor({state:"detached"});
        else await page.locator('[data-panel-type="'+(view===2?"health":"scene3d")+'"]').first().waitFor();
        assert.equal(await page.locator("[data-camera]").count(),count);
        await page.locator('[data-steering-focus="true"] canvas[aria-label*="0.0°"][aria-label*="km/h"]').waitFor();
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
