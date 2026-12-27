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
  let revision=1;
  await page.route("https://traxis.zeadix.com/plugins/registry.json",route=>{
    const version="1.0."+revision;
    return route.fulfill({headers:{"access-control-allow-origin":"*"},json:{schema:1,extensions:[
      {name:"test-registry",title:"Test catalog",version,url:"extensions/test-registry-"+version+".xvext",sha256:"f".repeat(64)}
    ]}});
  });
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
  const ids=()=>page.locator('[data-panel-type="raw"]').evaluateAll(nodes=>nodes.map(n=>n.dataset.panelId));
  const existing=await ids();
  await addLivePanel(page,"raw");
  await page.waitForFunction(previous=>[...document.querySelectorAll('[data-panel-type="raw"]')]
    .some(n=>!previous.includes(n.dataset.panelId)),existing);
  const id=(await ids()).find(id=>!existing.includes(id));
  const panel=page.locator('[data-panel-id="'+id+'"]');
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
  const status=panel.locator("[data-live-derived]");
  await status.filter({hasText:/已生成 [1-9]/}).waitFor();
  const generated=Number((await status.textContent()).match(/已生成 (\d+)/)[1]);
  // Catalog discovery can finish after the user starts a derived topic.
  // Force that transition on every run, independent of the network.
  revision++;
  if (!await page.locator(".xv-ext-manager").isVisible()) {
    await click('[data-shell-menu="工具"]');
    await click('[data-menu-window="extensions"]');
  }
  await click('[data-ext-package="registry-refresh"]');
  await page.locator('.xv-ext-manager').getByText(/1\.0\.2/).first().waitFor();
  await page.waitForFunction(({id,generated})=>{
    const text=document.querySelector('[data-panel-id="'+id+'"] [data-live-derived]')?.textContent;
    return Number(text?.match(/已生成 (\d+)/)?.[1])>=generated+2;
  },{id,generated});
  assert.match(await status.textContent(),/超限丢弃 0 · 派生失败 0/);
  await select.selectOption({label:"/derived/live-test/twice"});
  await panel.locator("pre").filter({hasText:/"mode"\s*:\s*"live"/}).waitFor();
  const before=await panel.locator("pre").textContent();
  await page.waitForFunction(({id,before})=>{
    const text=document.querySelector('[data-panel-id="'+id+'"] pre')?.textContent;
    return text && text!==before && /"mode"\s*:\s*"live"/.test(text);
  },{id,before});
  await panel.locator("[data-stop-derived]").click();
  await panel.locator("[data-live-derived]").waitFor({state:"detached"});
  assert.doesNotMatch(await panel.textContent(),/\/derived\/live-test/);
  await select.selectOption({label:"Twice · live-test"});
  await panel.locator("[data-share-derived]").click();
  await status.filter({hasText:/已生成 [1-9]/}).waitFor();
  await page.evaluate(()=>window.__xvExt.remove("live-test"));
  await status.waitFor({state:"detached"});
  assert.doesNotMatch(await panel.textContent(),/live-test/);
  assert.deepEqual(errors,[]);
  console.log("OK · live extension SDK, catalog refresh, updates, explicit stop and uninstall");
} finally {await browser.close();server.kill();}
