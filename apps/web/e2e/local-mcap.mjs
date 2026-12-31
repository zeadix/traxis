// Indexed local playback via a real file input. Only the two ends of the
// synthetic sparse file occupy disk blocks. No fixture data is served.
import assert from "node:assert/strict";
import { mkdtempSync, openSync, closeSync, writeSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { sparse } from "./lib/indexed-mcap.mjs";
import { dismissLaunch } from "./lib/launch.mjs";

const browser = await chromium.launch();
const dir = mkdtempSync(join(tmpdir(),"xv-local-"));
const path = join(dir,"indexed.MCAP");
try {
  const fd = openSync(path,"wx");
  const size = 100e9;
  try {
    sparse(size,(head,tail,pos)=>{
      writeSync(fd,head);
      writeSync(fd,tail,0,tail.length,pos);
    });
  } finally { closeSync(fd); }
  const page = await browser.newPage();
  // Keep browser interception active before the first keyboard shortcut.
  let pickerCount = 0;
  page.on("filechooser", () => { pickerCount++; });
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  const leaked = [];
  page.on("request",r=>{
    if (/indexed\.mcap|mem:local|mem:conv/i.test(r.url()) || r.method()==="POST") leaked.push(r.method());
  });
  await page.addInitScript(()=>{
    const slice = File.prototype.slice;
    window.slices=[];
    File.prototype.slice=function(start,end,...rest) {
      window.slices.push([start,end]);
      if (window.badHeader && start === 0 && end === 17) {
        window.badHeader = false;
        return new Blob([new Uint8Array(17)]);
      }
      return slice.call(this,start,end,...rest);
    };
    const Native = window.Worker;
    window.Worker=class extends Native {
      constructor(url,opts){
        super(url,opts);
        if (String(url).includes("mcapConvert.worker")) {
          const post=this.postMessage.bind(this);
          this.postMessage=(...args)=>{
            if (window.blockConversion) window.converting=true;
            else post(...args);
          };
          const stop=this.terminate.bind(this);
          this.terminate=()=>{window.stopped=true;stop();};
        }
      }
    };
  });
  const base=process.env.XV_BASE ?? "http://localhost:5183";
  await page.goto(base+"/?lang=zh");
  const open=page.locator("#xv-open-menu");
  const pickFile=async()=>{
    await open.click();
    await page.locator(".xv-recording-open").click();
  };
  await page.locator('dialog[data-launch="gallery"][open] [data-launch-focus]:focus').waitFor();
  await page.locator('.xv-recording-tools input[type="file"][multiple]').waitFor({state:"attached"});
  await page.waitForFunction(()=>window.__xvOpenConvertedFile);
  const choose=async (action,file)=>{
    const before=pickerCount;
    const [picker]=await Promise.all([page.waitForEvent("filechooser",{timeout:5000}),action()]);
    await picker.setFiles(file);
    assert.equal(pickerCount,before+1);
  };
  const active=async (start,count)=>page.waitForFunction(([s,n])=>
    window.__xvPkg?.start_time_ns()===1700000000000000000+s*1e9 &&
    window.__xvPkg.message_count()===n && document.querySelector(".xv-mcap-nav"),[start,count],{timeout:12000});
  await choose(()=>page.keyboard.press("Control+o"),path);
  await active(0,64);
  assert.equal(await page.locator("[data-source-name]").textContent(),"indexed.MCAP");
  assert.equal(await page.locator("[data-source-location]").textContent(),"本地文件");
  assert.doesNotMatch(await page.locator(".xv-status").getAttribute("title"),/mem:|fakepath/);
  const nav=page.locator(".xv-mcap-nav");
  await nav.locator("button").nth(1).click();
  await active(64,64);
  const target=nav.locator('input[type="number"]');
  await target.fill("128");
  await target.press("Enter");
  await active(128,2);
  const slices=await page.evaluate(()=>window.slices);
  const total=slices.reduce((n,[a,b])=>n+b-a,0);
  assert.ok(total>0 && total<1024*1024);
  assert.equal(slices.filter(([a])=>a===size-37).length,1);
  console.log({size,reads:slices.length,bytes:total});
  // The last two samples span one second. Automatic loop handoff must
  // reuse the same File and must not request a synthetic mem: URL.
  await page.locator('button[aria-label="播放"]').first().click();
  await active(0,64);
  await page.locator('button[aria-label="暂停"]').first().click();
  assert.equal(await page.evaluate(n=>window.slices.filter(([a])=>a===n-37).length,size),1);
  const unindexed="public/convert-fixture.mcap";
  await choose(pickFile,unindexed);
  await page.waitForFunction(()=>document.body.innerText.includes("/cmd"),null,{timeout:12000});
  assert.equal(await nav.count(),0);
  const recent=page.locator(".xv-source-recent button").filter({hasText:"indexed.MCAP"});
  await open.click();
  await recent.click();
  await active(0,64);
  // A slow page must leave the current view usable. Cancelling it, and
  // then superseding a second request, must both terminate the old worker.
  await page.evaluate(()=>{window.blockConversion=true;window.originalNav=document.querySelector(".xv-mcap-nav");});
  await nav.locator("button").nth(1).click();
  await page.waitForFunction(()=>window.converting);
  await nav.locator("button").last().filter({hasText:"取消"}).click({timeout:5000});
  await page.waitForFunction(()=>window.stopped);
  await active(0,64);
  await page.evaluate(()=>{window.stopped=false;window.converting=false;});
  await nav.locator("button").nth(1).click();
  await page.waitForFunction(()=>window.converting);
  await page.evaluate(()=>{window.blockConversion=false;});
  await target.fill("128");
  await target.press("Enter");
  await active(128,2);
  assert.ok(await page.evaluate(()=>window.stopped && window.originalNav.isConnected));
  // A failed handoff must show a retry action without blanking the old view.
  await page.evaluate(()=>{window.badHeader=true;});
  await nav.locator("button").first().click();
  const failure = page.locator(".xv-neterror");
  await failure.waitFor({timeout: 5000});
  await active(128,2);
  await failure.locator("button").click();
  await active(64,64);
  assert.equal(await failure.count(),0);
  assert.ok(await page.evaluate(()=>window.originalNav.isConnected));
  await page.evaluate(()=>{window.blockConversion=true;window.stopped=false;window.converting=false;});
  await choose(pickFile,path);
  await page.waitForFunction(()=>window.converting);
  await page.locator(".xv-file-progress button").click();
  await page.waitForFunction(()=>window.stopped && !document.querySelector(".xv-file-progress"));
  await page.evaluate(()=>{window.blockConversion=false;});
  await choose(pickFile,{name:"bad.mcap",mimeType:"application/octet-stream",buffer:Buffer.alloc(100)});
  await page.locator('[role="alert"]').first().waitFor({timeout:5000});
  await choose(pickFile,path);
  await active(0,64);
  assert.equal(await page.locator('[role="alert"]').count(),0);
  assert.deepEqual(errors,[]);
  assert.deepEqual(leaked,[]);
  await page.reload();
  await dismissLaunch(page);
  await open.click();
  await recent.waitFor();
  assert.match(await recent.textContent(),/indexed\.MCAP.*重新选择/);
  await choose(()=>recent.click(),path);
  await active(0,64);
  // Remove the index reference in the synthetic footer. Oversized recordings
  // must fail after the two small probes, without a whole-file allocation.
  const unindexedFd = openSync(path, "r+");
  try { writeSync(unindexedFd, Buffer.alloc(8), 0, 8, size - 37 + 9); }
  finally { closeSync(unindexedFd); }
  await page.evaluate(()=>{window.slices=[];});
  await choose(pickFile,path);
  await page.getByText(/超过 64 MiB 的无索引 MCAP/).first().waitFor({timeout:5000});
  assert.deepEqual(await page.evaluate(()=>window.slices),[[0,17],[size-37,size]]);
  assert.deepEqual(errors,[]);
  assert.deepEqual(leaked,[]);
  console.log("OK local selection, paging, cancellation, invalid input, recent, reselection and large unindexed rejection");
} finally {
  await browser.close();
  unlinkSync(path);
  rmdirSync(dir);
}
