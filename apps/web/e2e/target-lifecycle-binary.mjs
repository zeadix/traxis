import assert from "node:assert/strict";
import { chromium } from "playwright";
import { targetRecording } from "./lib/indexed-mcap.mjs";

let sample=targetRecording({binary:true});
const first=1775000000000000017n;
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1500,height:1000}});
  await page.route("**/target-lifecycle-binary.mcap",route=>{
    const headers={etag:'"target-lifecycle-binary"',"accept-ranges":"bytes","cache-control":"no-store"};
    const range=route.request().headers().range?.match(/^bytes=(\d+)-(\d+)$/);
    if (!range) return route.fulfill({status:200,headers:{...headers,"content-length":String(sample.length)},body:sample});
    const start=Number(range[1]),end=Math.min(Number(range[2]),sample.length-1);
    return route.fulfill({status:206,headers:{...headers,"content-range":`bytes ${start}-${end}/${sample.length}`},
      body:sample.subarray(start,end+1)});
  });
  const layout={version:2,outerWindows:{},outerTree:{type:"split",direction:"column",
    children:["workspace","timeline"],splitPercentages:[88,12]},
    inner:{version:1,tree:"scene",windows:{scene:{id:"scene",type:"scene3d",bindId:1}}}};
  const url=new URL(process.env.APP_URL ?? "http://localhost:5183");
  url.search=new URLSearchParams({pkg:"/target-lifecycle-binary.mcap",lang:"en",
    layout:Buffer.from(JSON.stringify(layout)).toString("base64url")});
  await page.goto(url.href);
  // The initial floating-point playhead can precede the exact first log time.
  await page.locator(".xv-timeline").press("ArrowRight");
  await page.waitForFunction(()=>window.__xvScene?.meshes.cube.opaque?.entityIds?.includes("A"));
  const pick=await page.evaluate(()=>{
    const canvas=document.querySelector("[data-panel-type=scene3d] [data-scene-stats] canvas");
    const rect=canvas.getBoundingClientRect();
    const scene=window.__xvScene;
    const cubes=scene.meshes.cube.opaque;
    const m=window.__xvBuildCamera(scene,window.__xvCam,canvas.clientWidth/canvas.clientHeight);
    const i=cubes.entityIds.indexOf("A");
    const [x,y,z]=cubes.vertexData.slice(i*21+9,i*21+12);
    const w=m[3]*x+m[7]*y+m[11]*z+m[15];
    return {x:rect.x+((m[0]*x+m[4]*y+m[8]*z+m[12])/w*.5+.5)*rect.width,
      y:rect.y+(.5-(m[1]*x+m[5]*y+m[9]*z+m[13])/w*.5)*rect.height};
  });
  await page.mouse.click(pick.x,pick.y);
  await page.locator("[data-inspector] b").filter({hasText:"A"}).waitFor();
  await page.getByRole("button",{name:"Selection details",exact:true}).click();
  await page.locator("[data-target-lifecycle]").click();
  const panel=page.locator(".xv-target-life");
  const scan=panel.getByRole("button",{name:"Scan entire recording"});
  const topic=panel.getByLabel("Target history topic");
  const id=panel.getByLabel("Target business ID");
  const status=panel.getByRole("status");
  const expected=[
    [String(first),String(first),String(first)],
    [String(first+2_000_000_000n),String(first+2_000_000_000n),String(first+3_000_000_000n)],
  ];
  const readRuns=()=>panel.locator("[data-target-run]").evaluateAll(rows=>rows.map(row=>
    [...row.querySelectorAll("td[title]")].map(cell=>cell.title)));

  for (const name of ["/cdr-targets","/ros1-targets"]) {
    await topic.selectOption(name);
    await id.fill("9223372036854775831");
    await panel.getByLabel("Target array path (blank for root array)").fill("targets");
    await scan.click();
    await status.filter({hasText:/Recording scanned · Messages 5 · Lifecycle intervals 2 · Observation gaps 0 · Invalid messages 1/}).waitFor();
    assert.deepEqual(await readRuns(),expected);
    assert.equal(await panel.locator("[data-target-run] td:nth-child(3)").filter({hasText:"Absent from list"}).count(),2);
  }
  await topic.selectOption("/protobuf-targets");
  await id.fill("A");
  await scan.click();
  await status.filter({hasText:/Recording scanned · Messages 5 · Lifecycle intervals 2 · Observation gaps 0 · Invalid messages 0/}).waitFor();
  assert.deepEqual(await readRuns(),expected);
  assert.equal(await panel.locator("[data-target-run] td:nth-child(3)").filter({hasText:"Deleted"}).count(),2);

  await topic.selectOption("/unknown-targets");
  await scan.click();
  await status.filter({hasText:/Partial scan coverage · Messages 0/}).waitFor();
  await panel.getByText("No matching topic with a decodable definition was found.").waitFor();
  sample=targetRecording({binary:true,pure:true});
  layout.inner.windows.scene={id:"scene",type:"raw",bindId:4};
  url.searchParams.set("layout",Buffer.from(JSON.stringify(layout)).toString("base64url"));
  await page.goto(url.href);
  await page.locator("[data-panel-type=raw]").waitFor();
  await page.getByRole("button",{name:"Selection details",exact:true}).click();
  await page.locator("[data-target-lifecycle]").click();
  await topic.selectOption("/cdr-targets");
  await id.fill("9223372036854775831");
  await panel.getByLabel("Target array path (blank for root array)").fill("targets");
  await scan.click();
  await status.filter({hasText:/Recording scanned · Messages 5 · Lifecycle intervals 2/}).waitFor();
  assert.deepEqual(await readRuns(),expected);
  console.log("OK exact CDR, ROS1 and Protobuf target lifecycle scans, duplicate timestamps and unavailable schema");
} finally { await browser.close(); }
