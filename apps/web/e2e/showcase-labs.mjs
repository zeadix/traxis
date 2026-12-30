// All four recordings are generated in memory. Downloads stay in Chromium's
// temporary directory, which is destroyed together with its context.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser=await chromium.launch({args:["--enable-unsafe-swiftshader"]});
try {
  const page=await browser.newPage({viewport:{width:1500,height:950}});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  async function open(id) {
    const url=new URL(process.env.APP_URL??process.env.XV_BASE??"http://localhost:5183");
    url.search=new URLSearchParams({sample:id,lang:"zh"});
    await page.goto(url.href);
    await page.locator("[data-lab-files='"+id+"']").waitFor();
  }
  const moment=index=>page.locator("[data-moment='"+index+"']").click();
  async function download(name) {
    const [file]=await Promise.all([
      page.waitForEvent("download"),page.locator("[data-lab-save='"+name+"']").click(),
    ]);
    assert.equal(file.suggestedFilename(),name);
    assert.equal(await file.failure(),null);
    await file.delete();
  }
  await open("gps-recovery");
  await page.locator('[data-map-state="ready"][data-map-count="241"]').waitFor();
  assert.equal(await page.locator("[data-map-comparison] > span").count(),3);
  await moment(0);
  await page.locator('[data-map-state="stale"]').waitFor();
  await moment(1);
  await page.locator('[data-map-state="ready"]').waitFor();
  await download("fleet.csv");
  console.log("OK GPS outage at 10 s, recovery at 16 s, three routes, CSV");

  await open("protocols");
  for (const [i,kind,t] of [[0,"demoCockpit",6],[1,"A1",15],[2,"M1",24]]) {
    await moment(i);
    const panel=page.locator('[data-pro-kind="'+kind+'"][data-pro-t="'+t+'"]');
    await panel.locator(".pr-scene canvas[aria-label]").first().waitFor();
    assert.equal(await panel.locator('footer [role="status"]').innerText(),"");
  }
  for (const name of ["motion.log","motion.dbc","flight.tlog","harbor.nmea","flight.ulg"]) {
    await page.locator("[data-lab-files] select").selectOption(name);
    await download(name);
  }
  console.log("OK simultaneous CAN, MAVLink, NMEA and original files");

  await open("acoustics");
  const audio=page.locator(".xv-audio");
  await audio.locator('input[type="range"][max="30"]').waitFor();
  await audio.locator('button[aria-pressed="false"]:enabled').waitFor();
  for(const [index,t] of [[1,12],[2,19],[0,8]]) {
    await moment(index);
    await page.locator('[data-media-kind="image"][data-log-ns="'+(t*1e9)+'"]').waitFor();
    assert.equal(await audio.locator('input[type="range"]').inputValue(),String(t));
  }
  await download("bearing.wav");
  console.log("OK synchronized JPEG and muted WAV with start, recovery and backwards seek");

  await open("sequence");
  await page.locator(".xv-mcap-nav").waitFor();
  const part=async (index,n)=>{
    await moment(index);
    await page.locator('[data-panel-type="raw"]').filter({hasText:new RegExp("segment.{0,8}"+n)}).waitFor();
  };
  await part(1,2);
  await part(2,3);
  await part(0,2);
  await page.locator("[data-lab-files] select").selectOption("drive-02.mcap");
  await download("drive-02.mcap");
  assert.deepEqual(errors,[]);
  console.log("OK MCAP sequence, forward/backward paging, original segment download");
} finally { await browser.close(); }
