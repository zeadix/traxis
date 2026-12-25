/** Use the public humanoid packet to exercise arbitrary JSON field remapping.
 * A field in newtons is converted to a ratio of total supported weight. */
import {chromium} from "playwright";
import assert from "node:assert/strict";
const base=process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183";
const url=new URL(base);
const pkg="/samples/humanoid";
const layout={
  version:2,outerWindows:{workspace:{id:"workspace",title:"view.workspace"},timeline:{id:"timeline",title:"view.timeline"}},
  outerTree:{type:"split",direction:"column",children:["workspace","timeline"],splitPercentages:[80,20]},
  inner:{version:1,tree:{type:"split",direction:"row",children:["feet","value","all"],splitPercentages:[44,29,27]},
    windows:{
      feet:{id:"feet",type:"proR1",bindId:7,settings:{singleTopic:true}},
      value:{id:"value",type:"demoBattery",bindId:7,settings:{singleTopic:true}},
      all:{id:"all",type:"proC1",bindId:null},
    }}
};
url.search=new URLSearchParams({pkg,lang:"en",t:"2",layout:Buffer.from(JSON.stringify(layout)).toString("base64url")});
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1460,height:920}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  page.setDefaultTimeout(12000);
  await page.goto(url.href);
  const at=selector=>page.locator(selector);
  const battery=at("[data-pro-kind=demoBattery]");
  const feedback=battery.locator(".pr-stats strong").first();
  await at("[data-pro-kind=C1] article").first().waitFor();
  await at("[data-pro-kind=C1] article>div button").first().click();
  await at("[data-pro-kind=C1] article[data-pinned=true]").waitFor();
  await at(".xv-panel-kind--demoBattery .xv-panel-settings-btn").click();
  await at("[data-pro-path]").fill("  LEFT_force   ");
  await at(".pr-settings input[name=scale]").fill(String(1/486));
  await at(".pr-settings input[name=unit]").fill("N");
  await at("[data-pro-bind]").click();
  await feedback.getByText("50.00",{exact:true}).waitFor();
  await page.keyboard.press("Control+z");
  await feedback.getByText("—",{exact:true}).waitFor();
  await page.keyboard.press("Control+Shift+z");
  await feedback.getByText("50.00",{exact:true}).waitFor();
  for(const [index,expected,leg] of [[1,"0.00","R"],[2,"100.00","L"],[0,"50.00",""]]){
    await at('[data-moment="'+index+'"]').click();
    await feedback.getByText(expected,{exact:true}).waitFor();
    if(leg)await at('.pr-contacts [data-leg="'+leg+'"][aria-pressed=true]').waitFor();
  }
  assert.equal(await at(".pr-settings input[name=unit]").inputValue(),"N");
  assert.deepEqual(errors,[]);
  console.log("PASS load-ratio mapping, source units, undo and redo, selected limb, device pinning");
}finally{await browser.close()}
