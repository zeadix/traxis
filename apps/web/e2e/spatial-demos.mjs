/** Default layouts, world motion and layers. Uses only local generators. */
import { showSidebar } from "./lib/sidebar.mjs";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base=process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183";
const groups={
  air:["quad-flight","fixed-wing","gust-flight"],
  marine:["usv","harbor-ais","shoal"],
  road:["aeb","regen","can","steering","motorcycle"],
  robot:["force","omni","quadruped","wheel-leg","tracked","hexapod","bimanual","mobile-pick","biped","quad-load"],
};
const robotInstrument={
  force:"demoArm",omni:"demoChassis","wheel-leg":"proR5",tracked:"proR5",
  bimanual:"proR6","mobile-pick":"proR8",
};
const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:1480,height:930}});
const errors=[];
page.setDefaultTimeout(12000);
page.on("pageerror",err=>errors.push(err.message));
const at=s=>page.locator(s);
const view=at(".xv-spatial-view select");
const geometry=()=>page.evaluate(()=>Object.values(window.__xvScene.meshes)
  .reduce((acc,m)=>acc+m.opaque.vertexData.reduce((n,v,i)=>n+v*(i+1),0),0));
const target=()=>page.evaluate(()=>window.__xvCam.target.map(n=>+n.toFixed(5)));
const ready=async kind=>{
  await at('[data-world="'+kind+'"]').waitFor();
  await page.waitForFunction(()=>window.__xvScene?.lines.vertexCount>0 && window.__xvCam?.target);
  assert.equal(await at(".xv-scene:visible").count(),1);
  assert.equal(await at("[data-scene-grid]").getAttribute("aria-pressed"),"true");
  assert.equal(await page.evaluate(()=>window.__xvScene.showGrid),true);
  assert.ok(await page.evaluate(()=>{
    const s=window.__xvScene;
    return Object.values(s.meshes).every(m=>m.opaque.vertexData.every(Number.isFinite)) &&
      Object.values(s.meshes).some(m=>m.opaque.count>0) && s.lines.vertexData.every(Number.isFinite) &&
      s.triangles.vertexData.every(Number.isFinite);
  }));
};
const choose=async mode=>{
  await view.selectOption(mode);
  await at('[data-view="'+mode+'"]').waitFor();
};
const seek=async i=>{
  await at('[data-moment="'+i+'"]').click();
  await at('[data-moment="'+i+'"][aria-pressed="true"]').waitFor();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
};
try {
  for(const [kind,ids] of Object.entries(groups))for(const id of ids){
    await page.goto(new URL("?sample="+id+"&lang=en",base).href);
    await ready(kind);
    assert.equal(await view.inputValue(),"follow");
    await showSidebar(page, "layouts");
    assert.ok(await at('[data-demo-layout="demo:'+id+':0"][aria-pressed="true"]').isVisible());
    const control = kind==="road" ? "demoCockpit" : kind==="air" ? "proC3" : kind==="marine" ? "proM2"
      : robotInstrument[id] ?? "proR1";
    for(const index of [0,1]){
      const glyph=at('[data-demo-layout="demo:'+id+':'+index+'"] [data-panel-preview="'+control+'"]');
      assert.equal(await glyph.locator("svg").count(),1,id+" instrument preview "+index);
      if(control==="proR1")assert.equal(await glyph.locator("circle").count(),id==="hexapod"?6:id==="biped"?2:4);
      if(control==="demoCockpit")assert.equal((await glyph.locator("title").textContent()).trim(),
        id==="can" || id==="regen" ? "Steering wheel" : "Cockpit");
    }
    const initial=await target(), first=await geometry();
    const initialMoment=Number(await at('[data-moment][aria-pressed="true"]').getAttribute("data-moment"));
    await seek(initialMoment===0?1:0);
    assert.notEqual(await geometry(),first,id+" articulated or moving body");
    if(kind!=="robot" || ["omni","quadruped","tracked"].includes(id))
      assert.notDeepEqual(await target(),initial,id);
    await seek(initialMoment);
    assert.deepEqual(await target(),initial,id+" rewind and resume");
    assert.deepEqual(errors,[]);
    if(id==="motorcycle"){
      await at('[data-vehicle-model="motorcycle"] canvas[data-sample-time]').waitFor();
      await at('[data-steering-control="handlebar"][data-speedometer="digital"]').waitFor();
      const label=()=>at('[data-telemetry-kind="1"] canvas').getAttribute("aria-label");
      assert.match(await label(),/Front .*km.h Rear .*km.h Lean/);
      await at('[data-telemetry-control="tires"] [data-option="1"]').click();
      assert.match(await label(),/Front .*kPa Rear .*kPa Lean/);
    }
    await at('[data-demo-layout="demo:'+id+':1"]').click();
    await at('[data-demo-layout="demo:'+id+':1"][aria-pressed="true"]').waitFor();
    await ready(kind);
    assert.deepEqual(await target(),initial,id+" second layout shares pose");
    console.log("PASS visible on open, seek and second layout",id);
  }
  await page.goto(new URL("?sample=quad-flight&lang=zh",base).href);
  await ready("air");
  // The model and follow camera must be computed from the same sample on
  // intermediate frames too. The first cube is centred at the quad's pivot.
  const play=at(".xv-player__btn--primary");
  await page.evaluate(()=>{
    const motion=window.demoMotion={count:0,errors:0,active:true};
    let last=null;
    const tick=()=>{
      if(!motion.active)return;
      const scene=window.__xvScene;
      if(last!==scene)motion.count++;
      last=scene;
      const v=scene?.meshes.cube.opaque.vertexData;
      const [x,y,z]=window.__xvCam.target;
      if(!v?.length || Math.hypot(v[9]-x,v[10]-y,v[11]-z)>.0001)motion.errors++;
      requestAnimationFrame(tick);
    };
    tick();
  });
  await play.click();
  await page.waitForFunction(()=>parseFloat(document.querySelector(".xv-player__time").textContent)>15);
  await play.click();
  const motion=await page.evaluate(()=>{window.demoMotion.active=false;return window.demoMotion;});
  assert.ok(motion.count>2 && motion.errors===0,JSON.stringify(motion));
  await seek(1);
  const start=await target();
  const distance=()=>page.evaluate(()=>window.__xvCam.dist);
  const followDistance=await distance();
  const scale=at(".xv-device-status strong");
  assert.match(await scale.innerText(),/×14/);
  await choose("detail");
  await scale.waitFor({state:"hidden"});
  assert.ok(await distance()<followDistance);
  assert.deepEqual(await target(),start);
  await choose("overview");
  assert.ok(await distance()>followDistance);
  const overview=await target();
  await seek(0);
  assert.deepEqual(await target(),overview);
  await choose("follow");
  assert.notDeepEqual(await target(),overview);
  const current=await target();
  await choose("free");
  await seek(2);
  assert.deepEqual(await target(),current);
  await choose("follow");
  assert.notDeepEqual(await target(),current);
  await seek(1);
  assert.deepEqual(await target(),start);
  const count=()=>page.evaluate(()=>window.__xvScene.lines.vertexCount);
  const full=await count();
  await at(".xv-spatial summary").click();
  await at('[data-spatial-layer="trail"]').uncheck();
  await page.waitForFunction(n=>window.__xvScene.lines.vertexCount<n,full);
  await page.keyboard.press("Escape");
  assert.equal(await at(".xv-spatial details[open]").count(),0);
  await page.keyboard.press("Control+z");
  await page.waitForFunction(n=>window.__xvScene.lines.vertexCount===n,full);
  await page.keyboard.press("Control+Shift+z");
  await page.waitForFunction(n=>window.__xvScene.lines.vertexCount<n,full);
  await page.reload();
  await ready("air");
  assert.equal(await at('[data-spatial-layer="trail"]').isChecked(),false);
  const withoutTrail=await count();
  await at("[data-scene-grid]").click();
  await page.waitForFunction(()=>window.__xvSceneRef?.showGrid===false);
  assert.equal(await count(),withoutTrail,"Grid visibility must leave scene lines alone");
  await page.keyboard.press("Control+z");
  await page.waitForFunction(()=>window.__xvSceneRef?.showGrid===true);
  assert.equal(await at("[data-scene-grid]").getAttribute("aria-pressed"),"true");
  await page.keyboard.press("Control+Shift+z");
  await page.waitForFunction(()=>window.__xvSceneRef?.showGrid===false);
  await page.reload();
  await at('[data-scene-grid][aria-pressed="false"]').waitFor();
  await page.waitForFunction(()=>window.__xvSceneRef?.showGrid===false && window.__xvScene.lines.vertexCount>0);
  await at("[data-scene-grid]").click();
  await ready("air");
  assert.equal(await at('[data-spatial-layer="trail"]').isChecked(),false);
  await page.setViewportSize({width:390,height:810});
  await page.goto(new URL("?sample=fixed-wing&lang=zh",base).href);
  await ready("air");
  assert.ok(await at("[data-panel-dock]").isVisible());
  assert.ok(await view.isVisible());
  assert.ok(await at(".xv-scene-canvas").evaluate(el=>el.clientHeight>140 && el.clientWidth>240));
  assert.deepEqual(errors,[]);
  console.log("PASS world cameras, layer visibility, undo, narrow layout");
} catch(error) {
  console.error(page.url(),errors);
  throw error;
} finally { await browser.close(); }
