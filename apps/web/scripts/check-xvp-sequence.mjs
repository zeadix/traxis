// Run after cargo build -p xvp-agent, with XV_BASE pointing at a local UI.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";
import {dismissLaunch} from "../e2e/lib/launch.mjs";

const root=fileURLToPath(new URL("../../../",import.meta.url));
const dir=mkdtempSync(join(tmpdir(),"traxis-sequence-"));
const base=process.env.XV_BASE??"http://localhost:5183";
const browser=await chromium.launch();
try {
  const archive=join(dir,"sealed");
  execFileSync(join(root,"tools/agent/traxis-agent"),["record","--source","synthetic","--seconds","6",
    "--split-duration","2s","-o",join(dir,"capt"),"--archive",archive],
    {env:{...process.env,PATH:join(root,"target/debug")+":"+process.env.PATH}});
  execFileSync("python3",[join(root,"scripts/xvp-sequence.py"),archive]);
  const doc=JSON.parse(readFileSync(join(archive,"session.xvseq")));
  assert.equal(doc.segments.length,3);
  const files=doc.segments.map(f=>join(archive,decodeURIComponent(f)));
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const nav=page.locator(".xv-mcap-nav");
  const wait=async n=>page.waitForFunction(n=>document.querySelector(".xv-mcap-nav strong")?.textContent.includes("XVP "+n+"/3"),n);
  const start=()=>page.evaluate(()=>window.__xvPkg.start_time_ns());
  async function select(files) {
    await page.locator("#xv-open-menu").click();
    const [chooser]=await Promise.all([page.waitForEvent("filechooser"),page.locator("[data-open-sequence]").click()]);
    await chooser.setFiles(files);
  }
  try {
    await page.goto(base+"/?lang=zh");
    await dismissLaunch(page);
    await select([...files].reverse());
    await wait(1);
    const first=await start();
    await page.locator('button[aria-label="播放"]').first().click();
    await wait(2);
    assert.ok(await start()>first);
    await page.locator('button[aria-label="暂停"]').first().click();
    await nav.locator("input").fill("5");
    await nav.locator("input").press("Enter");
    await wait(3);
    await nav.locator("button").first().click();
    await wait(2);
    await select([files[0],files[0]]);
    await page.getByText(/分段记录时间重叠/).first().waitFor();
    let hits=0;
    await page.route(base+"/test-sequence/**",route=>{
      const name=new URL(route.request().url()).pathname.split("/").at(-1);
      if(name==="session.xvseq")return route.fulfill({json:doc});
      if(!doc.segments.includes(name)||!route.request().headers().range)return route.fulfill({status:404});
      const data=readFileSync(files[doc.segments.indexOf(name)]);
      const [,a,b]=/^bytes=(\d*)-(\d*)$/.exec(route.request().headers().range);
      const from=a?Number(a):Math.max(0,data.length-Number(b)),to=a&&b?Number(b):data.length-1;
      hits++;
      return route.fulfill({status:206,headers:{"Content-Range":"bytes "+from+"-"+to+"/"+data.length},body:data.subarray(from,to+1)});
    });
    await page.goto(base+"/?lang=zh&pkg=/test-sequence/session.xvseq");
    await wait(1);
    assert.equal(await start(),first);
    assert.ok(hits>=3);
    doc.segments[0]="https://invalid.example/a.xvp";
    const prev=hits;
    await page.reload();
    await page.getByText(/检查录制清单/).first().waitFor();
    assert.equal(hits,prev);
    assert.deepEqual(errors,[]);
    console.log("OK · sealed XVP recording, time order, playback, seek, overlap and HTTP manifest limits");
  } catch(e) {console.error(errors,(await page.locator("body").innerText()).slice(0,900));throw e;}
} finally {await browser.close();rmSync(dir,{recursive:true,force:true});}
