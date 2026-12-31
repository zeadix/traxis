import assert from "node:assert/strict";
import {chromium} from "playwright";
import {drivingRecording} from "./lib/indexed-mcap.mjs";

const base=process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183";
const split=(a,b)=>({type:"split",direction:"column",children:[a,b],splitPercentages:[65,35]});
const layout={version:2,outerWindows:{},outerTree:split("workspace","timeline"),
  inner:{version:1,tree:split("mode","states"),windows:{
    mode:{id:"mode",type:"driveMode",bindId:null},
    states:{id:"states",type:"driveTimeline",bindId:null},
  }}};
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  const mode=page.locator('[data-drive="driveMode"]');
  const timeline=page.locator('[data-drive="driveTimeline"]');
  const title=value=>mode.locator('strong[title="'+value+'"]');
  const scan=panel=>panel.getByRole("button",{name:"Scan loaded recording range",exact:true}).click();
  const intervals=timeline.locator('[data-lane="control_mode"] button');
  for(const kind of ["autoware","apollo","apollo-bare"]){
    const mcap=drivingRecording(kind);
    const pkg="/driving-"+kind+".mcap";
    await page.route("**"+pkg,route=>{
      const headers={etag:'"driving-'+kind+'"',"accept-ranges":"bytes","cache-control":"no-store"};
      const range=route.request().headers().range?.match(/^bytes=(\d+)-(\d+)$/);
      if(!range)return route.fulfill({status:200,headers:{...headers,"content-length":String(mcap.length)},body:mcap});
      const a=Number(range[1]),b=Math.min(Number(range[2]),mcap.length-1);
      return route.fulfill({status:206,headers:{...headers,"content-range":`bytes ${a}-${b}/${mcap.length}`},body:mcap.subarray(a,b+1)});
    });
    const url=new URL(base);
    url.search=new URLSearchParams({pkg,lang:"en",layout:Buffer.from(JSON.stringify(layout)).toString("base64url")});
    await page.goto(url.href);
    const expected=kind==="autoware"?"MANUAL":"EMERGENCY";
    try {
      await title(expected).waitFor();
      await scan(timeline);
      await timeline.getByRole("status").filter({hasText:"Messages scanned 6"}).waitFor();
      assert.deepEqual(await intervals.evaluateAll(els=>els.map(e=>e.dataset.value)),[expected,"AUTONOMOUS",expected]);
      await scan(mode);
      await mode.locator("time").filter({hasText:"00:00:00.000"}).waitFor();
      for(const [i,value] of [[1,"AUTONOMOUS"],[2,expected],[1,"AUTONOMOUS"],[0,expected]]){
        await intervals.nth(i).click();
        await title(value).waitFor();
        assert.equal(await timeline.locator(".drv-axis b").innerText(),"00:0"+i*2+".000");
      }
      assert.deepEqual(errors,[]);
    }catch(error){
      console.error(kind,errors,await page.locator(".drv-panel").allInnerTexts());
      throw error;
    }
  }
  console.log("OK driving MCAP · Autoware CDR and Apollo Protobuf with and without descriptor, mode 4, scans and seek");
}finally{await browser.close();}
