// A local model and latched description must survive indexed MCAP handoffs.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { robotRecording } from "./lib/indexed-mcap.mjs";

const browser=await chromium.launch();
try {
  const page=await browser.newPage({locale:"zh-CN",viewport:{width:1500,height:942}});
  page.setDefaultTimeout(11000);
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  const base=new URL(process.env.APP_URL || "http://localhost:5183/");
  await page.goto(base.href);
  const choose=page.waitForEvent("filechooser");
  await page.locator("[data-launch-file]").click();
  await (await choose).setFiles({name:"indexed-robot.mcap",mimeType:"application/octet-stream",buffer:robotRecording()});
  await page.locator("[data-xv-workspace]").waitFor();
  assert.equal(await page.locator("dialog[data-launch]").count(),0);
  const nav=page.locator(".xv-mcap-nav");
  const field=nav.locator('input[type="number"]');
  const seek=async (t,start)=>{
    await field.fill(String(t));
    await field.press("Enter");
    await page.waitForFunction(n=>window.__xvPkg?.start_time_ns()===1700000000000000000+n*1e9,start);
  };
  const scene=page.locator(".xv-scene");
  const named=name=>page.locator('[data-robot-name="'+name+'"]').waitFor();
  await scene.waitFor();
  assert.equal(await scene.getAttribute("data-robot-name"),null);
  await page.locator('button[aria-label="播放"]').first().click();
  await named("indexed");
  await page.locator('button[aria-label="暂停"]').first().click();
  await seek(128,128);
  await named("indexed");
  await seek(0,0);
  await page.waitForFunction(()=>document.querySelector(".xv-scene") && !document.querySelector("[data-robot-name]"));
  await page.locator("[data-robot-toggle]").click();
  const xml='<robot name="session"><link name="base"><visual><geometry><sphere radius=".25"/></geometry></visual></link></robot>';
  await page.locator("[data-robot-file]").setInputFiles({name:"user.urdf",mimeType:"text/plain",buffer:Buffer.from(xml)});
  await named("session");
  await seek(128,128);
  await named("session");
  await seek(0,0);
  await named("session");
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/user\.urdf|robot name=.session/);
  assert.deepEqual(errors,[]);
  console.log("PASS indexed MCAP seek, delayed description, local model and time isolation");
} finally { await browser.close(); }
