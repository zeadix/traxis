/** Inspect the painted SVG and hit targets using in-memory telemetry only. */
import { showSidebar } from "./lib/sidebar.mjs";
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {skinIds} from "./lib/skins.mjs";

const base=process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183";
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1480,height:930}});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  const ids=["wheel-leg","tracked","hexapod","biped","wheel-leg","biped","bimanual","mobile-pick"];
  for(const [i,id] of ids.entries()) {
    const theme=i%2?"dark":"light", skin=skinIds[Math.floor(i/2)];
    const lang=i%2?"en":"zh";
    await page.goto(new URL(`?sample=${id}&lang=${lang}&skin=${skin}&theme=${theme}`,base).href);
    if(id==="biped") {
      await showSidebar(page, "layouts");
      await page.locator('[data-demo-layout="demo:biped:1"]').click();
    }
    const kind=id==="bimanual"?"R6":id==="mobile-pick"?"R8":"R1";
    const rig=page.locator('[data-robot-instrument="'+kind+'"] .pr-figure').first();
    await rig.locator(".pr-action").first().waitFor();
    const layers=await rig.evaluate(svg=>[...svg.querySelectorAll("[data-part],[data-rig-leg],[data-tool]")]
      .map(el=>el.dataset.part??el.dataset.rigLeg??el.dataset.tool));
    if(kind==="R1") {
      if(id==="biped") assert.deepEqual(layers,["L","torso","R","front-arm"]);
      else {
        const split=layers.indexOf("chassis");
        assert.ok(split>=2 && layers.length>=split+3,id);
        assert.ok(layers.slice(0,split).every(n=>n.endsWith("L")),id);
        assert.ok(layers.slice(split+1).every(n=>n.endsWith("R")),id);
        if(id==="hexapod") assert.ok(!layers.includes("ML") && layers.includes("MR"));
      }
    } else {
      assert.deepEqual(layers,kind==="R6" ? ["L","R"] : ["target","tool"]);
      const tool=rig.locator("[data-tool]").last();
      assert.ok(await tool.evaluate(el=>{
        const {x,y}=new DOMPoint(0,0).matrixTransform(el.getScreenCTM());
        return document.elementFromPoint(x,y)?.closest("[data-tool]")===el;
      }),id+" gripper must remain visible and clickable");
    }
    assert.ok(await rig.locator(".pr-marker").evaluateAll(labels=>labels.length>0 && labels.every(el=>{
      const box=el.getBBox(), view=el.ownerSVGElement.viewBox.baseVal;
      return box.x>=0 && box.y>=0 && box.x+box.width<=view.width && box.y+box.height<=view.height &&
        getComputedStyle(el).pointerEvents==="none";
    })),id+" markers fit and don't steal clicks");
  }
  assert.deepEqual(errors,[]);
  console.log("PASS robot layer ordering, markers and tool hit targets");
} finally {
  await browser.close();
}
