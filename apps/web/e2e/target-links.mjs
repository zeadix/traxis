import assert from "node:assert/strict";
import { chromium } from "playwright";
import { targetRecording } from "./lib/indexed-mcap.mjs";

const sample=targetRecording();
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1550,height:950}});
  await page.route("**/target-links.mcap",route=>{
    const request=route.request();
    const headers={etag:'"target-links"',"accept-ranges":"bytes","cache-control":"no-store"};
    const range=request.headers().range?.match(/^bytes=(\d+)-(\d+)$/);
    if(!range)return route.fulfill({status:200,headers:{...headers,"content-length":String(sample.length)},body:sample});
    const start=Number(range[1]),end=Math.min(Number(range[2]),sample.length-1);
    return route.fulfill({status:206,headers:{...headers,"content-range":`bytes ${start}-${end}/${sample.length}`},body:sample.subarray(start,end+1)});
  });
  const layout={version:2,outerWindows:{},outerTree:{type:"split",direction:"column",children:["workspace","timeline"],splitPercentages:[88,12]},
    inner:{version:1,tree:{type:"split",direction:"row",children:["scene","map","plot"],splitPercentages:[34,33,33]},
      windows:{scene:{id:"scene",type:"scene3d",bindId:1},map:{id:"map",type:"map",bindId:null},
        plot:{id:"plot",type:"plot",bindId:null,settings:{series:[]}}}}};
  const url=new URL(process.env.APP_URL ?? "http://localhost:5183");
  url.search=new URLSearchParams({pkg:"/target-links.mcap",lang:"en",layout:Buffer.from(JSON.stringify(layout)).toString("base64url")});
  await page.goto(url.href);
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
  await page.getByText("Link target to map and plot",{exact:true}).click();
  const controls=page.locator(".xv-track-link-controls");
  const map=controls.getByRole("group",{name:"Target position topic"});
  const plot=controls.getByRole("group",{name:"Target signal topic"});
  await map.getByLabel("Target position topic").selectOption("/positions");
  await map.getByLabel("List path (blank for root)").fill("positions");
  await map.getByLabel("Target ID path").fill("uuid");
  await map.getByLabel("Alternate ID (optional)").fill("gps-A");
  await map.getByLabel("Latitude path").fill("lat");
  await map.getByLabel("Longitude path").fill("lon");
  await plot.getByLabel("Target signal topic").selectOption("/measurements");
  await plot.getByLabel("List path (blank for root)").fill("stream.objects");
  await plot.getByLabel("Target ID path").fill("identity.code");
  await plot.getByLabel("Alternate ID (optional)").fill("signal-A");
  await plot.getByLabel("Value path").fill("measurement");
  await controls.getByRole("button",{name:"Scan and link target"}).click();
  await controls.getByRole("status").filter({hasText:/Map 6 · Plot 6 · Ambiguous 0/}).waitFor();
  await page.locator('[data-map-target="1:A"][data-map-target-points="6"]').waitFor();
  await page.locator('[data-plot-target="A"]').filter({hasText:"/measurements · measurement · n=6"}).waitFor();
  await page.locator("[data-map-target-select]").selectOption("");
  await page.locator('[data-plot-target="A"]').waitFor({state:"detached"});
  await page.locator("[data-plot-target-select]").selectOption("1:A");
  await page.locator('[data-map-target="1:A"]').waitFor();
  assert.equal(await page.locator("[data-map-target-select]").inputValue(),"1:A");
  await page.locator("[data-plot-target-select]").selectOption("");
  await page.locator('[data-map-target="1:A"]').waitFor({state:"detached"});
  await page.locator("[data-map-target-select]").selectOption("1:A");
  await page.locator('[data-plot-target="A"]').waitFor();
  const plotCanvas=page.locator("[data-panel-type=plot] canvas").first();
  const size=await plotCanvas.boundingBox();
  await plotCanvas.click({position:{x:Math.floor(size.width*.84),y:Math.floor(size.height*.45)}});
  await page.waitForFunction(()=>Number(document.querySelector(".xv-timeline")?.getAttribute("aria-valuenow"))>5);
  await page.locator("[data-inspector] b").filter({hasText:"A"}).waitFor();
  console.log("OK 3D → target map and plot → plot selection → 3D, using distinct ID paths and reordered arrays");
} finally { await browser.close(); }
