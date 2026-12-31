/** No external data. Exercise both arrangements, late contact, gaps and replay. */
import { showSidebar } from "./lib/sidebar.mjs";
import assert from "node:assert/strict";
import {chromium} from "playwright";

const base=process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183";
const cases=[
  ["quadruped",["R1","R2","R4","C2"],["R1","R3","R4","R2"],12.08],
  ["wheel-leg",["R5","C2","R1"],["R4","R5","C2"],12.08],
  ["tracked",["R5","R1","C2"],["C2","R5","R4"],12.08],
  ["hexapod",["R1","R4","C2"],["R1","R2","R3","R4"],12.08],
  ["bimanual",["R6","R7","C2"],["R7","C2","R6"],12],
  ["mobile-pick",["R8","R7","C2"],["C2","R8","R7"],12],
  ["quad-flight",["C3","A1","A2","A3","A4"],["C3","A1","C2","A3","C4"],14],
  ["fixed-wing",["C3","A1","A2","A3"],["C3","A1","C4","A2"],14],
  ["usv",["M2","M1","M4","C4"],["M2","C2","M5","C3"],13],
  ["harbor-ais",["M2","M3","M1","M4"],["M2","M3","C4","M5"],15],
  ["quad-load",["R1","R4"],["R1","C2","R4"],13,["left_load_N","right_load_N"]],
  ["biped",["R1","R4","R2"],["R3","R1","C2"],12.5,["left_force","right_force"]],
  ["gust-flight",["C3","A1","C4"],["C3","A1","C2","A2"],15,["cross_track_m","wind_mps"]],
  ["shoal",["M2","M5","M1","M4"],["M2","C2"],15,["depth_m","groundspeed_mps"]],
];
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1420,height:920},locale:"zh-CN"});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    if(cases.some(([id])=>new URL(r.url()).pathname.startsWith("/samples/"+id)))errors.push(r.url());
  });
  page.setDefaultTimeout(15000);
  const at=s=>page.locator(s);
  const moment=i=>at('[data-moment="'+i+'"]');
  const seek=async i=>{
    const expected=Number((await moment(i).locator("time").textContent()).slice(3));
    await moment(i).click();
    await page.waitForFunction(t=>Array.from(document.querySelectorAll("[data-pro-kind]")).every(p=>Number(p.dataset.proT)===t),expected);
  };
  const ready=async keys=>page.waitForFunction(k=>{
    const views=Array.from(document.querySelectorAll("[data-pro-kind]"));
    return views.length===k.length && k.every(id=>views.some(node=>node.dataset.proKind===id &&
      node.querySelector(".pr-scene>:first-child")&&node.querySelector("footer span[role=status]")?.textContent===""));
  },keys);
  const late=at('[data-pro-kind=R2] [data-leg=RR] [data-delay="80"]');
  const instrument=async kind=>{
    const panel=at('[data-pro-kind="'+kind+'"]');
    if(kind==="C3" || kind==="M2"){
      const canvas=panel.locator('canvas[aria-label]');
      await canvas.waitFor();
      const reading=await canvas.getAttribute("aria-label");
      if(kind==="C3")assert.match(reading,/L\s+-?\d\.\d\d\s+-?\d\.\d\d.*R\s+-?\d\.\d\d\s+-?\d\.\d\d/);
      else assert.match(reading,/\d+ rpm|\d+\.\d°/);
      return reading;
    }
    await panel.locator("[data-rig-leg],[data-tool]").first().waitFor();
  };
  for (const [id,first,second,start,paths] of cases) {
    if(paths)await page.setViewportSize({width:1366,height:860});
    await page.goto(new URL("?sample="+id+"&lang="+(id==="fixed-wing"?"en":"zh"),base).href);
    await ready(first);
    const initialReading=await instrument(first[0]);
    assert.equal(await at("[data-moment]").count(),3);
    await showSidebar(page, "layouts");
    assert.equal(await at('[data-demo-layout^="demo:'+id+':"]').count(),2);
    assert.equal(await at('[data-demo-layout^="project:"]:visible').count(),10);
    assert.equal(await at("[data-demo-more],[data-layout-library]").count(),0);
    assert.equal(Number(await at("[data-pro-kind]").first().getAttribute("data-pro-t")),start);
    if(paths){
      for(const path of paths)await at(".xv-plot-legend").getByText(path,{exact:false}).first().waitFor();
      if(id==="gust-flight")await at('[data-map-state="ready"][data-map-count="601"]').waitFor();
      if(id==="gust-flight"||id==="shoal"){
        assert.ok(await at(".pr-nav-scroller").evaluateAll(panels=>panels.length>0 &&
          panels.every(panel=>panel.scrollHeight<=panel.clientHeight)),id+" overview fits the wind and navigation readouts");
      }
      if(id==="biped"||id==="quad-load")await at('[data-device-scene="robot"]').waitFor();
    }
    if(id==="quadruped")await late.waitFor();
    if(id==="hexapod")assert.ok(await at(".pr-contacts [data-leg=ML]").isDisabled());
    if(["fixed-wing","harbor-ais"].includes(id))await at(".xv-panel-kind--map").waitFor();
    await at(".xv-player__btn--primary").click();
    await page.waitForFunction(t=>Number(document.querySelector("[data-pro-kind]")?.dataset.proT)>t+.08,start);
    await seek(2);
    if(initialReading)assert.notEqual(await instrument(first[0]),initialReading,id+" control readings must follow seeks");
    if(id==="biped")await at(".pr-phase[data-leg=R][data-active=true]").waitFor();
    await seek(0);
    await seek(1);
    if(id==="biped")await at(".pr-phase[data-leg=L][data-active=true]").waitFor();
    if(id==="quad-load")await at('.pr-contacts [data-leg=FL][aria-pressed="true"]').getByText("109.3 N").waitFor();
    if(id==="quadruped"){
      await late.waitFor();
      assert.equal(await at(".pr-contacts [data-leg=RR]").getAttribute("aria-pressed"),"true");
      await at(".pr-contacts [data-leg=FL]").click();
      await at(".pr-phase[data-leg=FL][data-active=true]").waitFor();
      await seek(1);
      await at(".pr-phase[data-leg=RR][data-active=true]").waitFor();
    }
    await at('[data-demo-layout="demo:'+id+':1"]').click();
    await ready(second);
    await instrument(first[0]);
    if(id==="gust-flight")await at('[data-device-scene="attitude"]').waitFor();
    if(id==="shoal"){
      await at('[data-device-scene="heading"]').waitFor();
      await at('[data-map-state="ready"][data-map-count="601"]').waitFor();
    }
    assert.equal(Number(await at("[data-pro-kind]").first().getAttribute("data-pro-t")),start);
    if(id==="quadruped"){
      await late.waitFor();
      await at('[data-limb=RR]').waitFor();
      await at(".pr-phase[data-leg=RL] button").first().click();
      await at('[data-limb=RL][data-active=true]').waitFor();
    }
    assert.deepEqual(errors,[]);
    console.log("PASS",id);
  }
  await page.goto(new URL("?sample=biped&lang=en&skin=cloud",base).href);
  // Reopening restores the detailed joint layout selected in the loop.
  await ready(["R3","R1","C2"]);
  await showSidebar(page, "layouts");
  await at('[data-demo-layout="demo:biped:1"][aria-pressed=true]').waitFor();
  await at('[data-demo-layout="demo:biped:0"]').click();
  await ready(["R1","R4","R2"]);
  const balance=at('[data-robot-instrument="R4"]');
  await balance.locator(".pr-values dd").last().waitFor();
  assert.ok(await balance.evaluate(el=>el.scrollHeight<=el.clientHeight),"show both balance readings without scrolling");
  // Evaluate the compact scene beside the default panel list after choosing a layout.
  await showSidebar(page, "panels");
  await page.setViewportSize({width:390,height:800});
  await at('[data-dock-tab-id="plot"]').click();
  await at('.xv-plot-legend span[title*="n=3001"]').nth(1).waitFor();
  await moment(2).click();
  assert.equal(await moment(2).getAttribute("aria-pressed"),"true");
  await at('[data-device-scene=robot] select').waitFor();
  assert.ok(await at('[data-device-scene=robot]').evaluate(el=>el.clientHeight<=el.querySelector("select").offsetHeight+4),
    "keep the foot selector and English caption on one line");
  assert.ok((await at(".xv-plot canvas").boundingBox()).height>=90,"keep paired forces visible in the narrow layout");
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  console.log("PASS biped balance readings and compact plot");
  await page.setViewportSize({width:1420,height:920});
  await page.goto(new URL("?sample=quadruped&lang=zh",base).href);
  await at(".xv-panel-kind--proR2 .xv-panel-settings-btn").click();
  const path=at("[data-pro-path]");
  await path.fill("  feet  ");
  await at("[data-pro-bind]").click();
  await page.waitForFunction(()=>document.querySelector(".pr-settings option:checked")!=null);
  await page.reload();
  await late.waitFor();
  if(!await path.isVisible())await at(".xv-panel-kind--proR2 .xv-panel-settings-btn").click();
  assert.equal(await path.inputValue(),"feet");
  const mapped=at('.pr-settings select:has(option[data-schema="feet"])');
  assert.equal(await mapped.inputValue(),"feet");
  assert.equal(await mapped.locator("option:checked").innerText(),"✓ 足端状态");
  const language=lang=>at(".xv-appbar .xv-language-select").selectOption(lang);
  await language("en");
  assert.equal(await mapped.locator("option:checked").innerText(),"✓ Foot states");
  assert.equal(await path.inputValue(),"feet");
  const pick=async (query,key)=>{
    await mapped.click();
    const search=at(".xv-topic-popup input[role=combobox]");
    await search.fill(query);
    await search.press("Enter");
    assert.equal(await mapped.inputValue(),key);
  };
  await pick("  左脚接触  ","left_contact");
  await language("zh");
  await pick("  Foot STATES  ","feet");
  await pick("  RIGHT_CONTACT  ","right_contact");
  await pick("feet","feet");
  assert.equal(await path.inputValue(),"feet");
  assert.equal(await mapped.locator("option:checked").innerText(),"✓ 足端状态");
  assert.deepEqual(errors,[]);
  console.log("PASS professional mappings survive reload, language changes and bilingual searches");
}finally{await browser.close()}
