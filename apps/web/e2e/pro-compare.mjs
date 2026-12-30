/** Open the public synthetic humanoid twice. The streams have identical topic
 * names and numeric IDs. Only source identity and recording time distinguish them. */
import assert from "node:assert/strict";
import {chromium} from "playwright";

const pkg="/samples/humanoid";
const layout={
  version:2,outerWindows:{workspace:{id:"workspace",title:"view.workspace"},timeline:{id:"timeline",title:"view.timeline"}},
  outerTree:{type:"split",direction:"column",children:["workspace","timeline"],splitPercentages:[84,16]},
  inner:{version:1,
    tree:{type:"split",direction:"row",children:["a","b","control"],splitPercentages:[33,33,34]},
    windows:{
      a:{id:"a",type:"proR1",bindId:7,settings:{singleTopic:true}},
      b:{id:"b",type:"proR1",bindId:null,settings:{singleTopic:true,reviewSource:"humanoid",
        reviewTopic:{topic:"/balance",schemaName:"json",encoding:"json"}}},
      control:{id:"control",type:"version",bindId:null,settings:{view:"map"}},
    }}
};
const url=new URL(process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183");
url.search=new URLSearchParams({pkg,lang:"en",t:"6.25",layout:Buffer.from(JSON.stringify(layout)).toString("base64url")});

const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1500,height:960}});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  const panels=page.locator("[data-pro-kind=R1]");
  const a=panels.nth(0),b=panels.nth(1);
  const left=panel=>panel.locator('.pr-contacts [data-leg=L]');
  const right=panel=>panel.locator('.pr-contacts [data-leg=R]');
  const issue=panel=>panel.locator("footer [role=status]");
  const reading=async(panel,l,r)=>{
    await left(panel).locator("strong").getByText(l,{exact:true}).waitFor();
    assert.equal(await right(panel).locator("strong").innerText(),r);
    assert.equal(await issue(panel).innerText(),"");
    assert.equal(await panel.locator("footer").getAttribute("title"),"/balance");
  };
  const primary=()=>reading(a,"0.0 N","486.0 N");
  const unloaded=async()=>{
    await b.locator('footer[title=""]').waitFor();
    await issue(b).getByText("Comparison unavailable or ambiguous",{exact:true}).waitFor();
    assert.equal(await b.locator(".pr-contacts button:enabled").count(),0);
    assert.equal(await b.locator("footer").getAttribute("title"),"");
    assert.match(await b.locator("footer").innerText(),/0\/0/);
    await primary();
  };
  const entry=page.locator(".xv-compare-entry");
  const showCompare=async()=>{
    if(!await entry.isVisible()){
      await page.locator("#xv-open-menu").click();
      await page.locator("[data-open-compare]").click();
    }
  };
  const load=async()=>{
    await showCompare();
    await entry.getByRole("textbox").fill(pkg);
    await entry.getByRole("button",{name:"Load",exact:true}).click();
    await b.locator("footer[title='/balance']").waitFor();
    await reading(b,"0.0 N","486.0 N");
  };
  const shift=async milliseconds=>{
    const field=page.locator('[data-panel-type=version] .xv-lab-bar input[type=number]').first();
    await field.fill(String(milliseconds));
    await field.blur();
    await b.locator("footer").getByText("humanoid · "+milliseconds+" ms · /",{exact:true}).waitFor();
    await primary();
    assert.equal(await a.getAttribute("data-pro-t"),await b.getAttribute("data-pro-t"));
  };
  await page.goto(url.href);
  await primary();
  await unloaded();
  await load();
  // An independent selection must not leak into another source at the same scope.
  await right(b).click();
  await left(a).click();
  assert.equal(await right(b).getAttribute("aria-pressed"),"true");
  assert.equal(await right(a).getAttribute("aria-pressed"),"false");
  await shift(250);
  await reading(b,"243.0 N","243.0 N");
  await shift(500);
  await reading(b,"486.0 N","0.0 N");
  await shift(25000);
  await issue(b).getByText("Outside aligned range",{exact:true}).waitFor();
  assert.equal(await b.locator(".pr-contacts button:enabled").count(),0);
  assert.match(await b.locator("footer").innerText(),/0\/1/);
  await shift(0);
  await reading(b,"0.0 N","486.0 N");
  await showCompare();
  await entry.getByRole("button",{name:"Unload",exact:true}).click();
  await unloaded();
  await load();
  await primary();
  assert.deepEqual(errors,[]);
  console.log("PASS proR1 source isolation, aligned readings, out-of-range, unload and reload");
}finally{await browser.close()}
