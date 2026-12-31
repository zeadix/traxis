/** Confirm actual SVG paint order, readable IDs and hit testing on both sides. */
import { showSidebar } from "./lib/sidebar.mjs";
import {chromium} from "playwright";
import assert from "node:assert/strict";
const base=process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183";
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1420,height:920}});
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  for(const [id,count,skin] of [["quad-flight",4,"studio"],["gust-flight",4,"cloud"],["usv",2,"paper"],["usv",2,"cockpit"]]){
    for(const theme of ["light","dark"]){
      await page.goto(new URL("?sample="+id+"&skin="+skin+"&theme="+theme,base).href);
      await showSidebar(page, "layouts");
      await page.locator('[data-demo-layout="demo:'+id+':1"]').click();
      const model=page.locator(".pr-model");
      await model.locator("[data-actuator-label]").nth(count-1).waitFor();
      for(const orbit of [0,1]){
        if(orbit)for(let i=0;i<19;i++)await model.press("ArrowRight");
        const result=await model.evaluate(el=>{
          const body=el.querySelector('[data-part="body"]');
          const parts=[...el.querySelectorAll("[data-strut],[data-rotor]")];
          const names=[...el.querySelectorAll("[data-actuator-label]")];
          const before=(a,b)=>!!(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING);
          const visible=names.every(label=>{
            const r=label.getBoundingClientRect();
            return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("[data-actuator-label]")===label;
          });
          return {arms:parts.filter(p=>p.hasAttribute("data-strut")&&before(p,body)).length,
            labels:names.filter(n=>before(body,n)&&parts.every(p=>before(p,n))).length,visible};
        });
        assert.deepEqual(result,{arms:count,labels:count,visible:true},[id,theme,orbit].join(" "));
      }
      const target=id==="usv"?"S":"M3";
      await model.locator('[data-actuator-label="'+target+'"]').click();
      await page.locator('.pr-matrix tr[data-selected="true"] button').filter({hasText:target}).waitFor();
      console.log("PASS actuator callouts",id,skin,theme);
    }
  }
  assert.deepEqual(errors,[]);
} finally {await browser.close()}
