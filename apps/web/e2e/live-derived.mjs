// Real local WebSocket connection, isolated extension package and sandbox.
import {chromium} from "playwright";
import assert from "node:assert/strict";
import {zipStore} from "../../../tools/xvext.mjs";
import {startFoxgloveMock,connectMock,addLivePanel} from "./lib/live-window.mjs";
const server=await startFoxgloveMock();
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1600,height:950}});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto((process.env.XV_BASE??"http://localhost:5183")+"/?pkg=/samples/drive&lang=zh");
  const click=s=>page.locator(s).first().click();
  await click('[data-shell-menu="工具"]');
  await click('[data-menu-window="extensions"]');
  const manifest={name:"live-test",version:"1.0.0",engines:">=3.0.0",permissions:["data:read"],
    contributes:{derivedTopics:[{id:"twice",title:"Twice",topic:"/mock/json"}]}};
  const script='xvdata.registerDerivedTopic("twice",({base64,mode,sequence})=>({mode,sequence,twice:JSON.parse(atob(base64)).seq*2}));';
  const file={name:"live-test.xvext",mimeType:"application/zip",
    buffer:zipStore([["manifest.json",Buffer.from(JSON.stringify(manifest))],["main.js",Buffer.from(script)]])};
  page.once("dialog",d=>d.accept());
  await page.locator('[data-ext-package="file"]').setInputFiles(file);
  await page.locator('[data-ext-installed="live-test"]').waitFor();
  const live=await connectMock(page,"foxglove",server.port);
  const topic=live.getByText("/mock/json",{exact:true}).first();
  await topic.waitFor();
  await topic.locator("..").locator('input[type="checkbox"]').check();
  await addLivePanel(page,"raw");
  const panel=page.locator('[data-panel-type="raw"]').last();
  const select=panel.locator("select").first();
  await page.waitForFunction(()=>window.__xvLiveDs?.channelIdOf("/mock/json")!=null);
  try {
    await select.locator("option").filter({hasText:"Twice"}).waitFor({state:"attached",timeout:6000});
  } catch(e) {
    console.error(errors,await select.textContent(),await page.locator('[data-ext-installed="live-test"]').allTextContents());
    throw e;
  }
  await select.selectOption({label:"Twice · live-test"});
  await panel.locator("[data-share-derived]").click();
  await panel.locator("[data-live-derived]").filter({hasText:/已生成 [2-9]/}).waitFor();
  await select.selectOption({label:"/derived/live-test/twice"});
  await panel.locator("pre").filter({hasText:/"mode"\s*:\s*"live"/}).waitFor();
  const before=await panel.locator("pre").textContent();
  await page.waitForFunction(text=>[...document.querySelectorAll('[data-panel-type="raw"] pre')].at(-1)?.textContent!==text,before);
  await panel.locator("[data-stop-derived]").click();
  await panel.locator("[data-live-derived]").waitFor({state:"detached"});
  assert.doesNotMatch(await panel.textContent(),/\/derived\/live-test/);
  assert.deepEqual(errors,[]);
  console.log("OK · live extension SDK, workspace topic, repeated updates and explicit stop");
} finally {await browser.close();server.kill();}
