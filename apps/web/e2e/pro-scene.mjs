import { showSidebar } from "./lib/sidebar.mjs";
import assert from "node:assert/strict";
import {chromium} from "playwright";

const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:1520,height:980}});
const errors=[];
page.on("pageerror",e=>errors.push(e.message));
page.setDefaultTimeout(12000);
try {
  const base=process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183";
  for (const [id,mode,count,layout="second"] of [
    ["quadruped","robot",4],["wheel-leg","robot",4],["tracked","robot",4],["hexapod","robot",5],
    ["quad-flight","attitude",4],["fixed-wing","attitude",1],["usv","heading",2],["harbor-ais","heading",1],
    ["quad-load","robot",4,"first"],["biped","robot",2,"first"],
    ["gust-flight","attitude",4,"second"],["shoal","heading",2,"second"],
  ]) {
    await page.goto(new URL("?sample="+id+"&lang=en",base).href);
    if(layout!=="first") {
      await showSidebar(page, "layouts");
      await page.locator('[data-demo-layout="demo:'+id+':1"]').click();
    }
    const overlay=page.locator('[data-device-scene="'+mode+'"]');
    await overlay.waitFor();
    assert.equal(await page.locator(".xv-scene:visible").count(),1,id);
    const select=overlay.locator("select");
    assert.equal(await select.locator("option").count(),count+1);
    await page.waitForFunction(()=>window.__xvScene?.texts?.labels?.length>0 && window.__xvBuildCamera);
    const {labels,cubes,finite}=await page.evaluate(()=>{
      const s=window.__xvScene;
      return {labels:s.texts.labels,cubes:s.meshes.cube.opaque.count,
        finite:Object.values(s.meshes).every(m=>m.opaque.vertexData.every(Number.isFinite))};
    });
    assert.ok(finite && cubes>=2);
    if(id==="biped"){
      assert.equal(await select.inputValue(),"L");
      const bounds=await page.locator(".xv-scene-canvas").evaluate(el=>{
        const ds=window.__xvPkg;
        const state=ds.decodedAt(ds.channelIdOf("/biped/state"),12.5e9);
        const m=window.__xvBuildCamera(window.__xvScene,window.__xvCam,el.clientWidth/el.clientHeight);
        return [[state.head[0],state.head[1],state.head[2]+.087],...state.feet.map(f=>f.position)].map(([x,y,z])=>{
          const p=i=>m[i]*x+m[4+i]*y+m[8+i]*z+m[12+i];
          return p(1)/p(3);
        });
      });
      assert.ok(bounds.every(y=>Math.abs(y)<.96),"keep the whole biped in frame: "+bounds);
    }
    if(id==="quadruped") {
      await select.selectOption("RL");
      await page.locator(".pr-phase[data-leg=RL][data-active=true]").waitFor();
      const canvas=page.locator(".xv-scene-canvas");
      const point=await canvas.evaluate(el=>{
        const pkg=window.__xvPkg, at=Number(document.querySelector("[data-pro-kind]").dataset.proT);
        const state=pkg.decodedAt(pkg.channelIdOf("/quadruped/state"),at*1e9);
        const [x,y,z]=state.feet.find(foot=>foot.id==="FR").position;
        const m=window.__xvBuildCamera(window.__xvScene,window.__xvCam,el.clientWidth/el.clientHeight);
        const p=i=>m[i]*x+m[4+i]*y+m[8+i]*z+m[12+i];
        return {x:(p(0)/p(3)+1)*el.clientWidth/2,y:(1-p(1)/p(3))*el.clientHeight/2};
      });
      await canvas.click({position:point});
      await page.locator(".pr-phase[data-leg=FR][data-active=true]").waitFor();
      assert.equal(await select.inputValue(),"FR");
    }
    if(id==="hexapod")assert(!labels.includes("ML"));
    if(mode==="attitude"){
      assert.equal(labels.filter(label=>/^M\d+$/.test(label)).length,count);
      await select.selectOption("M1");
      await overlay.getByText(/\d+ rpm/).waitFor();
    }
    if(id==="harbor-ais")assert(labels.some(label=>label.endsWith("°")));
    if(process.env.XV_DEVICE_SHOTS)await page.locator(".xv-scene").screenshot({
      path:process.env.XV_DEVICE_SHOTS+"/"+id+".png",
    });
    await page.locator('[data-moment="0"]').click();
    await page.waitForFunction(t=>Number(document.querySelector("[data-pro-kind]")?.dataset.proT)===t,
      Number((await page.locator('[data-moment="0"] time').textContent()).slice(3)));
    if(id==="hexapod")await page.locator("[data-device-scene] option[value=ML]").waitFor({state:"attached"});
    assert.deepEqual(errors,[]);
    console.log("PASS device scene",id);
  }
} catch(error) {
  console.error(errors,(await page.locator("body").innerText()).slice(0,900));
  throw error;
} finally {
  await browser.close();
}
