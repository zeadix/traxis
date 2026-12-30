// Match only the SHA-256 pinned synthetic samples. No network requests leave
// the local test server and no private files are opened.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {chromium} from "playwright";
import original from "../src/start/sampleDigests.json" with {type:"json"};
import robots from "../src/showcase/robotDigests.json" with {type:"json"};
const review=process.argv.includes("--review");
const digests=review?{...original,...robots}:original;

const site="https://traxis.zeadix.com";
const base=new URL(process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183");
const browser=await chromium.launch();
try{
  const page=await browser.newPage({locale:"en",serviceWorkers:"block"});
  page.setDefaultTimeout(20000);
  const errors=[],requests=[];
  page.on("pageerror",error=>errors.push(error.message));
  const ids=["arm","misc-ros2-bundle"];
  const samples=ids.map(id=>({id,title:id,entryUrl:digests[id].path,revision:digests[id].revision,
    durationSec:id==="arm"?16:"snapshot",group:id==="arm"?"robot":"ros"}));
  const version="a".repeat(64),prefix="/samples/v/"+version;
  const paths=new Set(ids.flatMap(id=>digests[id].files.map(f=>f.path)));
  let disconnected=false,damage=true;
  await page.routeWebSocket("**/*",()=>{});
  await page.route("**/*",async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==site)return route.abort();
    if(url.pathname==="/samples/catalog.json")
      return disconnected?route.abort():route.fulfill({json:{schemaVersion:1,samples},headers:{"X-Traxis-Sample-Version":version}});
    if(url.pathname.startsWith("/samples/")||url.pathname.startsWith("/ros-samples/")){
      requests.push(url.pathname);
      const original=url.pathname.slice(prefix.length);
      if(disconnected||!url.pathname.startsWith(prefix+"/")||!paths.has(original))return route.abort();
      const body=readFileSync((review&&original.startsWith("/samples/arm/")?".dev-samples/robot-review":"public")+original);
      if(damage&&url.pathname.endsWith("robot.urdf"))body[0]^=1;
      return route.fulfill({body});
    }
    const local=new URL(base);
    local.pathname=url.pathname;local.search=url.search;
    return route.fulfill({response:await page.request.get(local.href,{maxRedirects:0})});
  });
  await page.goto(site+"/?lang=en");
  const card=id=>page.locator('[data-offline-card="'+id+'"]');
  const state=(id,value)=>page.locator('[data-offline-card="'+id+'"][data-offline-state="'+value+'"]').waitFor();
  const arm=card("arm");
  await state("arm","absent");
  assert.deepEqual(requests,[]);
  await arm.locator("[data-save-sample]").click();
  await arm.getByText(/Check connection/).waitFor();
  assert.equal(await arm.getAttribute("data-offline-state"),"absent");
  damage=false;
  for(const id of ids){
    await card(id).locator("[data-save-sample]").click();
    await state(id,"ready");
    await card(id).locator("[data-verify-sample]").click();
    await card(id).locator("[data-verify-sample]:enabled").waitFor();
  }
  requests.length=0;
  disconnected=true;
  await page.reload();
  await state("arm","ready");
  await arm.locator("[data-sample-id]").click();
  await page.waitForFunction(()=>document.querySelector("[data-scene-stats]")?.dataset.sceneStats.includes("URDF"));
  if(review)assert.ok(await page.evaluate(()=>JSON.parse(window.__xvPkg.channels_json()).some(ch=>ch.topic==="/arm/tracking")));
  await page.reload();
  await state(ids[1],"ready");
  await card(ids[1]).locator("[data-sample-id]").click();
  await page.waitForFunction(()=>window.__xvPkg?.channel_count()>0);
  // Let asynchronous scene providers finish probing missing companion files.
  await page.waitForLoadState("networkidle");
  assert.deepEqual(requests,[]);
  await page.reload();
  await state("arm","ready");
  await arm.locator("button[aria-label^='Remove copy']").click();
  await arm.locator("[data-remove-sample]").click();
  await state("arm","absent");
  assert.ok(await arm.locator("[data-sample-id]").isDisabled());
  await state(ids[1],"ready");
  assert.deepEqual(requests,[]);
  assert.deepEqual(errors,[]);
  console.log("PASS hash rejection, offline directory + URDF, bundle, recheck and isolated removal");
}finally{await browser.close();}
