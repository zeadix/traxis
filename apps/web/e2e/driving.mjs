/** Synthetic examples only. Verify recognition, timeline, event export and portable profiles. */
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright";
import {showSidebar} from "./lib/sidebar.mjs";

const base=process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183";
const browser=await chromium.launch();
try{
  const page=await browser.newPage({viewport:{width:1440,height:880},locale:"zh-CN"});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const at=s=>page.locator(s);
  const go=id=>page.goto(new URL("?sample="+id+"&lang=zh",base).href);
  const layout=(id,n)=>at('[data-demo-layout="demo:'+id+':'+n+'"]');
  const time=s=>page.waitForFunction(s=>document.querySelector(".xv-player__time")?.textContent===s.toFixed(2)+"s",s);
  const mode=s=>at('.drv-mode header strong[title="'+s+'"]').waitFor();
  const wheel=at('.pr-road[data-steering-focus=true] canvas[aria-label*="°"]');
  async function checkDriverViews(){
    await wheel.waitFor();
    const [top,bottom]=await Promise.all([at('[data-drive=driveMode]').boundingBox(),wheel.boundingBox()]);
    assert.ok(top && bottom && top.y+top.height<=bottom.y && Math.abs(top.x-bottom.x)<5);
    assert.match(await wheel.getAttribute("aria-label"),/\d+\.\d+° [DRP] .*km\/h/);
    assert.equal(await at(".xv-panel-kind--demoCockpit .xv-panel-name").innerText(),"方向盘");
  }
  const seek=async(lane,value)=>at('[data-lane="'+lane+'"] [data-value="'+value+'"]').first().click();
  for(const id of ["havp","highway-noa","urban-noa","apa","takeover"]){
    await go(id);
    await at(".drv-panel").first().waitFor();
    await at("[data-panel-dock]").waitFor();
    await checkDriverViews();
    if(id==="apa"||id==="havp"){
      if(id==="havp")await at('[data-moment="2"]').click();
      await at('[data-slot="B23"][data-target=true]').waitFor();
      if(id==="apa"){
        assert.match(await wheel.getAttribute("aria-label"),/右 434\.5° R/);
        await seek("phase","PAUSED");await time(17);
        assert.match(await at('[data-drive=driveParking]').innerText(),/障碍物/);
        await seek("phase","COMPLETED");await time(27);
        await at('.pr-road canvas[aria-label*="居中 0.0° P"]').waitFor();
        assert.match(await at('[data-drive=driveParking]').innerText(),/100%/);
        await seek("phase","SEARCHING");await time(0);
        assert.equal(await at('[data-slot][data-target=true]').count(),0);
      }
    }
    if(id==="urban-noa"){
      await seek("functions.AEB","ACTIVE");
      await time(12);
      await at('[data-field="AEB"][data-tone=active]').waitFor();
    }
    if(id==="highway-noa")await at('[data-field="HNOA"][data-tone=active]').waitFor();
    if(id!=="takeover"){
      await showSidebar(page,"layouts");
      await layout(id,1).click();
      await at("[data-drive=driveEvents] [data-event]").first().waitFor();
      await checkDriverViews();
    }
    if(id==="takeover"){
      await showSidebar(page,"layouts");
      await layout(id,1).click();
      await at('[data-panel-type="plot"]').waitFor();
      await checkDriverViews();
      await layout(id,0).click();
      await at('[data-event=takeover_request] button').first().click();
      await time(13);
      await mode("ASSISTED");
      const brake=at('[data-event=event]').filter({hasText:"制动接管"});
      await brake.locator("button").first().click();await time(19);await mode("MANUAL");
      await brake.locator("button").nth(1).click();await time(14);await mode("ASSISTED");
      await brake.locator("button").nth(2).click();await time(24);
      await brake.getByRole("button",{name:"回放事件前后各 5 秒"}).click();
      await page.waitForFunction(()=>parseFloat(document.querySelector(".xv-player__time")?.textContent)>14.1);
      const region=at("[data-xv-region]");
      assert.deepEqual(JSON.parse(await region.getAttribute("data-xv-region")),[14,24]);
      await region.locator("button").click();
      await seek("phase","TAKEOVER");await time(16);
      const download=async button=>{
        const [file]=await Promise.all([page.waitForEvent("download"),button.click()]);
        return JSON.parse(await readFile(await file.path(),"utf8"));
      };
      await at("[data-drive=driveEvents] select").selectOption("event");
      const events=await download(at("[data-drive=driveEvents] button.xv-btn").first());
      assert.deepEqual(events.map(e=>[e.log_time_ns,e.value]),[["16000000000","STEERING_OVERRIDE"],["19000000000","BRAKE_OVERRIDE"]]);
      await at(".xv-panel-kind--demoCockpit .xv-panel-settings-btn").click();
      await at('button[data-steering-focus="false"]').click();
      await at('.pr-road[data-steering-focus="false"]').waitFor();
      assert.equal(await at(".xv-panel-kind--demoCockpit .xv-panel-name").innerText(),"驾驶舱");
      await page.keyboard.press("Control+z");
      await checkDriverViews();
      await at(".xv-panel-kind--driveMode .xv-panel-settings-btn").click();
      const form=at(".drv-settings form");
      const topic=form.locator("select[name=topic]");
      await topic.selectOption(await topic.locator("option").filter({hasText:"/vehicle/adas"}).getAttribute("value"));
      await form.locator("[name=path]").fill("control_mode");
      await form.locator("textarea").fill("MANUAL=OEM_DRIVER");
      await form.locator("button[type=submit]").click();
      await mode("OEM_DRIVER");
      const button=name=>at(".drv-settings").getByRole("button",{name,exact:true});
      await button("保存到本机").click();
      const config=await download(button("导出 JSON"));
      assert.equal(config.rules[0].values.MANUAL,"OEM_DRIVER");
      await button("应用到本工作区的智驾面板").click();
      const remapped=at('[data-lane=control_mode] [data-value=OEM_DRIVER]');
      await remapped.first().waitFor();
      await page.keyboard.press("Control+z");
      await at('[data-lane=control_mode] [data-value=MANUAL]').first().waitFor();
      await mode("OEM_DRIVER");
      await page.keyboard.press("Control+Shift+z");await remapped.first().waitFor();
      await button("恢复自动识别").click();await mode("MANUAL");
      const upload=data=>at(".drv-settings input[type=file]").setInputFiles({
        name:"drive.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(data))});
      await upload({...config,rules:[{...config.rules[0],path:"__proto__.unsafe"}]});
      await at(".drv-settings [role=status]").filter({hasText:"映射无效"}).waitFor();
      await mode("MANUAL");
      await upload(config);await mode("OEM_DRIVER");
      await at(".xv-appbar .xv-language-select").selectOption("en");
      await at(".drv-settings").getByText("Profile name",{exact:true}).waitFor();
      assert.doesNotMatch((await at("[data-drive]").allInnerTexts()).join(""),/\p{Script=Han}/u);
      await page.setViewportSize({width:920,height:630});
      await at(".xv-theme-toggle").click();
      await mode("OEM_DRIVER");
      await page.setViewportSize({width:1440,height:880});
      if(!await at("[data-demo-dock]").isVisible())await at("[data-window-switch=layouts]").click();
      await at("[data-demo-save]").click();
      await at("[data-demo-save]").waitFor({state:"detached"});
      await page.reload();
      await mode("OEM_DRIVER");
      await remapped.first().waitFor();
    }
    console.log("OK driving",id);
  }
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
