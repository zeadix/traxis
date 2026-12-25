/** Use the public drive twice to verify fix timing and reverse seek on a shifted source. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(12000);
  const layout=JSON.parse(readFileSync("public/samples/drive/layout.json","utf8"));
  layout.inner={
    version:1,
    tree:{type:"split",direction:"row",children:["a","b"],splitPercentages:[50,50]},
    windows:{
      a:{id:"a",type:"map",bindId:null},
      b:{id:"b",type:"version",bindId:null,settings:{view:"map"}},
    },
  };
  const url=new URL(process.env.APP_URL ?? "http://localhost:5183");
  url.search=new URLSearchParams({pkg:"/samples/drive",lang:"en",t:"6.25",layout:Buffer.from(JSON.stringify(layout)).toString("base64url")});
  await page.goto(url.href);
  const a=page.locator('[data-panel-type="map"]');
  const b=page.locator('[data-panel-type="version"]');
  const ready='[data-map-state="ready"][data-map-count="30"]';
  await a.locator(ready).waitFor();
  const position=panel=>panel.locator("[data-map-readout]").getAttribute("data-lat");
  const start=await position(a);
  assert.ok(start);
  await page.getByRole("button",{name:"Compare",exact:true}).first().click();
  await page.locator('input[placeholder*="Compare package"]').fill("/samples/drive");
  await page.getByRole("button",{name:"Load",exact:true}).first().click();
  await b.locator(ready).waitFor();
  assert.equal(await position(b),start);
  const offset=async value=>{
    const field=b.locator(".xv-lab-bar input[type=number]").first();
    await field.fill(String(value));
    await field.blur();
  };
  await offset(1000);
  const fix=b.locator("[data-map-readout]");
  await page.waitForFunction(start=>{
    const lat=document.querySelector('[data-panel-type="version"] [data-map-readout]')?.dataset.lat;
    return lat && lat!==start;
  },start);
  const previous=await position(b);
  assert.equal(await position(a),start);
  // Keyboard steps, like pointer hits, seek via the shifted recording clock.
  await b.locator("[data-map-canvas]").press("ArrowLeft");
  await a.locator('[data-map-readout][data-lat="'+previous+'"]').waitFor();
  await b.locator("[data-map-canvas]").press("ArrowRight");
  await a.locator('[data-map-readout][data-lat="'+start+'"]').waitFor();
  await offset(60000);
  await b.locator("[data-outside=true]").waitFor();
  assert.equal(await fix.getAttribute("data-lat"),null);
  await offset(0);
  await b.locator(ready).waitFor();
  assert.equal(await position(b),await position(a));
  await b.locator("[data-map-layers]").click();
  assert.equal(await b.locator('[data-map-field=lat]').inputValue(),"latitude");
  assert.deepEqual(errors,[]);
  console.log("OK primary and secondary map, time shift, reverse seek, outside and recovery");
} finally {
  await browser.close();
}
