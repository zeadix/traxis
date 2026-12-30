import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {chromium} from "playwright";

const layout = JSON.parse(readFileSync("public/samples/drive/layout.json","utf8"));
const ids = ["video-0","video-1","scene3d-1","raw-4"];
const windows = Object.fromEntries(ids.map(id => [id, layout.inner.windows[id]]));
windows["video-1"].bindId = 0;
windows["scene3d-1"].settings.sceneChannels = [6];
const row = children => ({type:"split",direction:"row",children,splitPercentages:[50,50]});
layout.inner = {version:1, windows, tree:{type:"split",direction:"column",children:[row(ids.slice(0,2)),row(ids.slice(2))],splitPercentages:[36,64]}};
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:1500,height:940}});
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(()=>{
    window.activeDecoders = 0;
    window.VideoDecoder = class extends VideoDecoder {
      constructor(init){ super(init); window.activeDecoders++; }
      close(){ super.close(); window.activeDecoders--; }
    };
  });
  const url = new URL(process.env.APP_URL ?? "http://localhost:5183");
  url.searchParams.set("pkg","/samples/drive");
  url.searchParams.set("layout",Buffer.from(JSON.stringify(layout)).toString("base64url"));
  await page.goto(url.href);
  await page.waitForFunction(()=>document.querySelectorAll("[data-xv-video] canvas[data-pts-us]").length === 2 && window.__xvScene?.meshes.cube.opaque.count>0);
  assert.equal(await page.evaluate(()=>window.activeDecoders),1);
  const pts = () => page.locator("[data-xv-video] canvas").evaluateAll(nodes=>nodes.map(n=>n.dataset.ptsUs));
  const first = await pts();
  await page.locator('button[aria-label="播放"],button[aria-label="Play"]').first().click();
  await page.waitForTimeout(1350);
  const now = await pts();
  assert.equal(now[0],now[1]);
  assert.ok(Number(now[0]) > Number(first[0]));
  await page.locator('button[aria-label="暂停"],button[aria-label="Pause"]').first().click();
  await page.waitForTimeout(350);
  await page.locator("[data-scene-stats] canvas.xv-scene-canvas").waitFor();
  const target = await page.evaluate(()=>{
    const canvas = document.querySelector("[data-scene-stats] canvas.xv-scene-canvas");
    const scene = window.__xvScene;
    const m = window.__xvBuildCamera(scene,window.__xvCam,canvas.clientWidth/canvas.clientHeight);
    const rect = canvas.getBoundingClientRect();
    const cubes = scene.meshes.cube.opaque;
    for (let i=0;i<cubes.count;i++){
      const [x,y,z] = cubes.vertexData.slice(i*21+9,i*21+12);
      const w=m[3]*x+m[7]*y+m[11]*z+m[15];
      const u=(m[0]*x+m[4]*y+m[8]*z+m[12])/w*.5+.5;
      const v=.5-(m[1]*x+m[5]*y+m[9]*z+m[13])/w*.5;
      if (w>0 && u>.15 && u<.85 && v>.18 && v<.85 && cubes.entityIds[i])
        return {x:rect.x+u*rect.width,y:rect.y+v*rect.height,id:cubes.entityIds[i]};
    }
    throw Error("No selectable cube");
  });
  await page.mouse.click(target.x,target.y);
  await page.locator("[data-inspector] b").filter({hasText:target.id}).waitFor({timeout:4000});
  await page.locator('label').filter({hasText:/跟随选中对象|Follow selection/}).locator("input").check();
  await page.waitForFunction(id=>[...document.querySelectorAll("pre")].some(p=>{
    try {return JSON.parse(p.textContent).id===id;} catch {return false;}
  }),target.id,{timeout:4000});
  await page.getByRole("button",{name:/选中项详情|Selection details/}).click();
  await page.locator("[data-target-lifecycle]").click();
  const lifecycle = page.locator(".xv-target-life");
  const scan = lifecycle.getByRole("button",{name:/扫描整段录制|Scan entire recording/});
  await scan.click();
  await lifecycle.getByRole("status").filter({hasText:/已扫描整段|Recording scanned/}).waitFor();
  const run = lifecycle.locator("[data-target-run]").first();
  await run.waitFor();
  assert.match((await run.locator("td").first().getAttribute("title")) ?? "", /^1700000\d{12}$/);
  const downloading = page.waitForEvent("download");
  await lifecycle.getByRole("button",{name:"CSV",exact:true}).click();
  const download = await downloading;
  const csv = readFileSync(await download.path(),"utf8");
  assert.match(csv,/from_log_ns/);
  assert.match(csv,/deadline_clock/);
  assert.ok(csv.includes(target.id));
  await run.getByRole("button").click();
  assert.deepEqual(errors,[]);
  console.log("OK shared decode, mirrored playback, 3D → Raw and target lifecycle scan/export",target.id);
} finally { await browser.close(); }
