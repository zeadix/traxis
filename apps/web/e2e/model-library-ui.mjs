// Model previews use the synthetic city drive. They must not drive playback,
// change the scene camera, or be counted as frames by the main renderer.
import assert from "node:assert/strict";
import {chromium} from "playwright";

const base=process.env.APP_URL ?? "http://127.0.0.1:5183";
const browser=await chromium.launch();
try{
  const page=await browser.newPage({viewport:{width:1512,height:960},locale:"zh-CN"});
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  page.setDefaultTimeout(15000);
  await page.route("https://traxis.zeadix.com/**",r=>r.abort());
  const get=key=>page.locator("[data-model-"+key+"]");
  const card=id=>get('card="'+id+'"');
  const active=get('preview="active"');
  await page.goto(new URL("?sample=aeb&lang=zh&renderer=2d",base).href);
  await page.locator('[data-device-scene="road"]').waitFor();
  await get("toggle").click();
  await get("source").selectOption("builtin");
  await get("filter").selectOption("marine");
  assert.ok(await card("boat").isVisible());
  assert.equal(await card("sedan").count(),0);
  await get("filter").selectOption("all");
  await get("search").fill("  SIX-Axis ");
  await get('favorite="arm"').click();
  await get("search").clear();
  await get("filter").selectOption("favorites");
  assert.equal(await get("card").count(),1);
  await card("arm").click();
  await get("static").check();
  await active.scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>{
    const canvas=document.querySelector('[data-model-preview="active"]');
    return canvas?.width>0 && canvas.getContext("2d").getImageData(0,0,1,1).data[3]>0;
  });
  const before=await active.evaluate(el=>el.toDataURL());
  await active.press("ArrowRight");
  await page.waitForFunction(data=>document.querySelector('[data-model-preview="active"]').toDataURL()!==data,before);
  assert.equal(await page.locator("[data-model-source-active]").getAttribute("data-model-source-active"),"auto");
  await get("filter").selectOption("all");
  await card("sedan").click();
  await get("apply").click();
  await get('id="sedan"').waitFor();
  await get("filter").selectOption("recent");
  assert.equal(await get("card").count(),1);
  assert.equal(await card("sedan").getAttribute("aria-pressed"),"true");

  await get("add").click();
  await card("sensor").click();
  assert.ok(await get("apply").isDisabled(),"an additional body needs an explicit pose");
  await get("target").selectOption("entity");
  await get("entity").fill("object-4");
  assert.ok(await get("apply").isDisabled(),"missing scene topic");
  await get("remove").click();
  assert.equal(await get("device").inputValue(),"primary");
  assert.ok(await get("undo").isDisabled(),"adding then removing a draft device restores the original list");
  await page.setViewportSize({width:680,height:410});
  await page.locator(".xv-model-compact").waitFor();
  await get("search").fill("  摩托车  ");
  await card("motorcycle").click();
  assert.ok(await get("apply").isEnabled());
  for(const control of [get("apply"),get("close")]){
    assert.ok(await control.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
    }),"compact popup keeps its actions visible");
  }
  await get("close").click();
  await get("controls").waitFor({state:"detached"});
  await get('id="sedan"').waitFor();
  assert.deepEqual(errors,[]);
  console.log("PASS model filters, favorites, preview orbit, recent choices, draft validation and compact editor");
}finally{await browser.close();}
