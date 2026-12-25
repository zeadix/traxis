// Only the installed package can access the extension SDK.
import { chromium } from "playwright";
import assert from "node:assert/strict";

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto("http://localhost:5183/?pkg=/samples/drive&theme=dark", {waitUntil:"domcontentloaded"});
  await page.locator('[data-panel-type="raw"]').first().waitFor();
  await page.locator('[data-shell-menu="工具"]').click();
  await page.locator('[data-menu-window="extensions"]').click();
  await page.locator(".xv-ext-manager").waitFor();
  assert.equal(await page.locator('[data-ext="load"],[data-ext="url"]').count(),0);
  assert.equal(await page.evaluate(() => "xvdata" in window),false);
  await page.locator('[data-ext-package-install="channel-inspector"]').click();
  await page.locator('[data-ext-installed="channel-inspector"]').waitFor();
  await page.keyboard.press("Control+k");
  const palette=page.locator(".xv-palette__input");
  await palette.fill("Channel inspector");
  await palette.press("Enter");
  const host=page.locator('[data-ext-sandbox="channel-inspector/example-channel"][data-ext-phase="ready"]');
  const iframe=host.locator("iframe");
  await iframe.waitFor();
  assert.equal(await iframe.getAttribute("sandbox"),"allow-scripts");
  const sandbox=host.frameLocator("iframe");
  const topic=sandbox.locator("input");
  const firstTopic=await sandbox.locator("option").first().getAttribute("value");
  await topic.fill(firstTopic);
  await sandbox.locator("[role=status]").filter({hasText:/无法读取|Raw data unavailable/}).waitFor();
  await topic.fill("  VEHICLE/STA  ");
  await sandbox.locator("pre").filter({hasText:/\{\s*"/}).waitFor();
  assert.match(await sandbox.locator("[role=status]").innerText(),/\d+ B/);
  const frame=await (await iframe.elementHandle()).contentFrame();
  assert.equal(await frame.evaluate(()=>xvdata.version),3);
  const start=await frame.evaluate(async()=>(await xvdata.playbackState()).timeNs);
  // An iframe must not be able to use the host's embedding interface to bypass RPC.
  await frame.evaluate(()=>parent.postMessage({type:"xvdata.v2",action:"seek",t:7e9},"*"));
  assert.equal(await frame.evaluate(async()=>(await xvdata.playbackState()).timeNs),start);
  await frame.evaluate(()=>xvdata.play());
  await frame.waitForFunction(()=>parseFloat(document.querySelector("#elapsed").textContent)>0.2);
  await frame.evaluate(()=>xvdata.pause());
  await sandbox.locator("button").click();
  await frame.waitForFunction(async t=>Math.abs((await xvdata.playbackState()).timeNs-t)<1e6,start);
  await topic.fill("missing-channel");
  await sandbox.locator("[role=status]").filter({hasText:/没有匹配|No matching/}).waitFor();
  assert.equal(await sandbox.locator("pre").innerText(),"");
  await page.evaluate(()=>window.__xvExt.remove("channel-inspector"));
  await iframe.waitFor({state:"detached"});
  assert.deepEqual(errors,[]);
  console.log("OK package-only manager, sandbox, JSON, topic search, playback, seek, empty state and removal");
} finally {
  await browser.close();
}
