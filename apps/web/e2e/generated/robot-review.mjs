// Requires: the two optional generated robot review projects.
import assert from "node:assert/strict";
import {chromium} from "playwright";

const base=process.env.APP_URL??"http://127.0.0.1:5183";
const browser=await chromium.launch({args:["--enable-unsafe-swiftshader"]});
try {
  const page=await browser.newPage({viewport:{width:1500,height:950}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(12000);
  const open=async(sample,t)=>{
    const url=new URL(base);
    url.search=new URLSearchParams({sample,lang:"en",t:String(t)});
    await page.goto(url.href);
  };
  for (const sec of [6,8,4]) {
    await open("amr",sec);
    const meter=page.locator("[data-navigation-deviation]");
    await meter.filter({hasText:/[0-9]/}).waitFor();
    assert.equal(await meter.innerText(),(sec===6?"0.500":"0.000")+" m");
  }
  for (const sec of [12,13]) {
    await open("arm",sec);
    const delta=page.locator(".rb-joints tbody tr").filter({hasText:"shoulder_pan"}).locator("td").nth(3);
    await delta.filter({hasText:/[0-9]/}).waitFor();
    assert.ok(Math.abs(Number(await delta.innerText())-(sec===12?.464:0))<.001);
  }
  assert.deepEqual(errors,[]);
  console.log("OK AMR deviation and recovery, shoulder tracking error and recovery");
} finally { await browser.close(); }
