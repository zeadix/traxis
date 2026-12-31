/** Test a full synthetic catalogue with the same viewer served locally. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const base = new URL(process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183");
const samples = Array.from({length:121},(_,i)=>({
  id:"row-"+i, group:"ros", title:"Catalogue "+i, entryUrl:"/fixtures/"+i,
  previewUrl:i<2?"/previews/"+i+".svg":undefined,
  description:(i<60?" Sixty":"")+(i<61?" SixtyOne":""),
}));
const scenarios=["tracking","regression","streaming","faults","sequence","gps-recovery","protocols","acoustics"];
const {samples:projects}=JSON.parse(readFileSync(new URL("../portal/catalog.json",import.meta.url),"utf8"));
const builtIns=projects.filter(project=>project.local || scenarios.includes(project.id)).map(project=>project.id);
// Published tiers are resources of one reviewed project. A remote entry
// with a colliding ID must never replace any of the reserved scenarios.
const catalogue=[...samples,...[...scenarios,"stream-light","stream-standard","stream-smooth","stream-stress"].map(id=>({
  id,group:"vehicle",title:"Duplicate "+id,entryUrl:"/fixtures/untrusted",
}))];
const browser = await chromium.launch();
try {
  const page=await browser.newPage({locale:"en",serviceWorkers:"block"});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  // The viewer selects its online catalogue by hostname. Mock the entire origin
  // before navigating so no requests (including dev HMR) reach a live service.
  await page.routeWebSocket("**/*",()=>{});
  await page.route("**/*",async route=>{
    const url=new URL(route.request().url());
    if(url.pathname==="/samples/catalog.json")return route.fulfill({json:{schemaVersion:1,samples:catalogue}});
    if(route.request().resourceType()==="image"&&url.pathname.endsWith(".webp"))
      return route.fulfill({status:404,body:""});
    if(url.pathname==="/previews/0.svg")return route.fulfill({contentType:"image/svg+xml",
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><circle cx="50" cy="30" r="20"/></svg>'});
    if(url.pathname==="/previews/1.svg")return route.fulfill({status:404,body:""});
    if(url.pathname.startsWith("/fixtures/"))errors.push(url.pathname);
    const local=new URL(base);
    local.pathname=url.pathname;
    local.search=url.search;
    return route.fulfill({response:await page.request.get(local.href,{maxRedirects:0})});
  });
  await page.goto("https://traxis.zeadix.com/?lang=en");
  const results=page.locator(".xv-launch-results");
  const query=page.locator("[data-launch-search]");
  const next=page.locator("[data-launch-next]");
  const prev=page.locator("[data-launch-previous]");
  const ids=()=>results.locator("[data-sample-id]").evaluateAll(items=>items.map(item=>item.dataset.sampleId));
  const expected=samples.map(s=>s.id);
  const scrollDown=async()=>{
    assert.ok(await results.evaluate(el=>{
      el.scrollTop=el.scrollHeight;
      return el.scrollTop>0 && getComputedStyle(el).overflowY==="auto";
    }));
  };
  const atTop=async()=>assert.equal(await results.evaluate(el=>el.scrollTop),0);
  await results.locator('[data-sample-id="row-0"]').waitFor();
  const tracking=results.locator('[data-sample-id="tracking"]');
  await tracking.locator("img.xv-project-cover[hidden]").waitFor({state:"attached"});
  await tracking.locator("svg.xv-device-preview").waitFor();
  assert.deepEqual((await ids()).slice(0,8),scenarios);
  assert.equal(await results.locator('[data-launch-sample$="/fixtures/untrusted"]').count(),0);
  const allIds=[];
  const total=samples.length+builtIns.length;
  for (let offset=0; offset<total; offset+=60) {
    const current=await ids();
    assert.equal(current.length,Math.min(60,total-offset));
    allIds.push(...current);
    if(offset+60<total)await next.click();
  }
  assert.equal(new Set(allIds).size,total);
  assert.deepEqual(allIds.filter(id=>!id.startsWith("row-")).sort(),[...builtIns].sort());
  assert.deepEqual(allIds.filter(id=>id.startsWith("row-")),expected);
  assert.ok(await next.isDisabled());
  await prev.click();
  await prev.click();
  await results.locator('[data-sample-id="row-0"] .xv-sample-art img').evaluate(img=>img.decode());
  await results.locator('[data-sample-id="row-1"] .xv-device-preview circle').first().waitFor();
  for(const [width,height] of [[1366,860],[390,750]]){
    await page.setViewportSize({width,height});
    await query.fill("Sixty");
    assert.deepEqual(await ids(),expected.slice(0,60));
    assert.equal(await next.count(),0);
    await scrollDown();
    await query.fill("SixtyOne");
    await atTop();
    assert.ok(await prev.isDisabled());
    assert.deepEqual(await ids(),expected.slice(0,60));
    await next.click();
    assert.deepEqual(await ids(),expected.slice(60,61));
    assert.ok(await next.isDisabled());
    await query.fill("Catalogue");
    assert.deepEqual(await ids(),expected.slice(0,60));
    await scrollDown();
    await next.click();
    await atTop();
    assert.deepEqual(await ids(),expected.slice(60,120));
    await scrollDown();
    await prev.click();
    await atTop();
    await next.click();
    await next.click();
    assert.deepEqual(await ids(),expected.slice(120));
    assert.ok(await next.isDisabled());
    await query.fill("");
    await scrollDown();
    await page.locator('[data-launch-filter=ros]').click();
    await atTop();
    assert.equal((await ids()).length,60);
    await page.locator('[data-launch-filter=all]').click();
    assert.ok(await results.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    console.log("PASS launch pagination, catalogue scrolling and reset",width,height);
  }
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
