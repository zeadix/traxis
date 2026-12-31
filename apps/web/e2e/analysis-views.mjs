import assert from "node:assert/strict";
import {chromium} from "playwright";
import {checkInstrument} from "./lib/sample-instruments.mjs";
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  for (const id of ["aeb","regen","quadruped","biped","can","quad-flight","harbor-ais","fusion","lidar","drive","arm","amr"]) {
    await page.goto(new URL("?lang=en&sample="+id,process.env.APP_URL??"http://localhost:5183").href);
    const control=page.locator("[data-analysis-view]");
    try {
      if(id==="arm"||id==="amr"){
        // Both public generations have measured joints/odometry. Only the
        // dedicated review bundles include the extra tracking-error channel.
        await checkInstrument(page,id);
        const topics=await page.evaluate(()=>JSON.parse(window.__xvPkg.channels_json()).map(ch=>ch.topic));
        if(!topics.includes("/"+id+"/tracking")){
          assert.equal(await control.count(),0);
          assert.deepEqual(errors,[]);
          console.log(id,"base instrument, no tracking channel in this bundle");
          continue;
        }
      }
      await control.click();
      const [type,count]=id==="fusion"?["image",2]:id==="lidar"?["scene3d",3]:["plot",id==="amr"?1:2];
      const panels=page.locator('[data-panel-type="'+type+'"]');
      await panels.nth(count-1).waitFor();
      await checkInstrument(page,id,{analysis:true});
      if(id==="fusion") await panels.nth(1).locator("img, canvas").first().waitFor({state:"attached"});
      assert.deepEqual(errors,[]);
      console.log(id,type,count);
    } catch(e) {throw new Error("Analysis "+id,{cause:e});}
  }
} finally {await browser.close();}
