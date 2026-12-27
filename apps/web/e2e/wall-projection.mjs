/** Two synthetic cameras share one scene and a transform snapshot. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { panelHost } from "./lib/panel-host.mjs";

// foxglove.CameraCalibration, 640x360, fx=fy=500, frame_id=front_optical.
const info = "FYACAAAdaAEAACIJcGx1bWJfYm9iKigAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMkgAAAAAAEB/QAAAAAAAAAAAAAAAAAAAdEAAAAAAAAAAAAAAAAAAQH9AAAAAAACAZkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8D9KDWZyb250X29wdGljYWw=";
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.setDefaultTimeout(7000);
page.on("pageerror",e=>errors.push(e.message));
try {
  await panelHost(page);
  await page.evaluate(async info=>{
    const {host,root,h,base64}=window.fixture;
    const {CameraWall}=await import("/src/CameraWall.tsx");
    const {ImagePanel}=await import("/src/ImagePanel.tsx");
    const {cameraCatalog}=await import("/src/panels/wallPlan.ts");
    host.style.width="740px";
    host.style.height="420px";
    const channels=["/front/image","/right/image","/front/camera_info","/right/camera_info",
      "/objects","/lanes","/tf_static"].map((topic,i)=>({
      topic,id:i+1,encoding:i<4?"protobuf":"json",
      schemaName:i<2?"foxglove.CompressedImage":i<4?"foxglove.CameraCalibration":i<6?"foxglove.SceneUpdate":"foxglove.FrameTransforms",
    }));
    const wallCatalog=cameraCatalog([],channels,c=>c.id<3);
    const enc = new TextEncoder();
    const frame = (x,parent="base") => ({parent,mat4:[1,0,0,0,0,1,0,0,0,0,1,0,x,0,0,1]});
    const bytes = Uint8Array.from(atob(info),c=>c.charCodeAt(0));
    const other = bytes.slice();
    other.set(enc.encode("right_optical"),bytes.length-13);
    window.reads = {};
    const cube = {pose:{position:{x:0,y:0,z:10}},size:{x:2,y:2,z:2},color:{r:1,g:0,b:0,a:1}};
    const line = {points:[{x:0,y:0,z:4},{x:1,y:.2,z:5}]};
    const ds={
      baseUrl:"mem:projection",kind:"xvp",
      latest_log_time:(id,ns)=>ns,
      image_message(id,t) {
        return JSON.stringify({format:"png",frameId:id===1?"front_optical":"right_optical",base64,t,size:base64.length});
      },
      raw_message_bytes(id,ns) {
        const key=id+"@"+ns;
        window.reads[key]=(window.reads[key]??0)+1;
        if (ns===4000 && id===3) throw Error("missing calibration");
        if (id===3 || id===4) return id===3 ? bytes : other;
        if (ns===7000 && id===5) return enc.encode(JSON.stringify({entities:[
          {frame_id:"base",id:"vehicle",spheres:[{...cube,color:{...cube.color,a:.3}}]},
          {frame_id:"base",id:"mast",cylinders:[{...cube,pose:{position:{x:3,y:0,z:10}}}]},
          {frame_id:"base",id:"direction",arrows:[{pose:{position:{x:-3,y:0,z:10}}}]},
        ]}));
        if (ns===3000 && id===5) throw Error("no sample");
        return enc.encode(JSON.stringify({entities:[id===5 ? {frame_id:"base",id:"vehicle",cubes:[cube]} :
          {frame_id:"base",lines:[line]}]}));
      },
      tf_snapshot_multi(ids,ns) {
        window.reads["tf"+ns]=(window.reads["tf"+ns]??0)+1;
        return JSON.stringify({frames:{base:frame(0,""), front_optical:frame(0),
          right_optical:frame(1,ns===2000?"other":"base"),other:frame(0,"")}});
      },
    };
    const projection={enabled:true,scene:"/objects",lanes:"/lanes"};
    const settings={wallPlan:{auto:true,rows:[],projection}};
    let linkedObject=null;
    let timeNs=1000;
    window.renderWall=(ns,fit)=>{
      timeNs=ns;
      if(fit)settings.fit=fit;
      root.render(h(CameraWall,{pkg:ds,ds,wallCatalog,channels,timeNs,entries:[],win:{id:"wall",type:"wall",settings},
        linkedObject,onLinkObject:obj=>{linkedObject=obj;window.renderWall(timeNs);},
        set:(k,v)=>{settings[k]=v;window.renderWall(timeNs);}}));
    };
    window.renderImage=ns=>root.render(h(ImagePanel,{ds,channels,channelId:1,timeNs:ns,overlaySceneChannel:5,calibChannel:3}));
    window.renderWall(1000);
  },info);
  const host=page.locator("#panel-fixture");
  const cells=host.locator("[data-camera]");
  const boxes=host.locator("rect[data-entity=vehicle]");
  await boxes.nth(1).waitFor();
  assert.equal(await host.locator(".xv-wireframes line").count(),26);
  const x=await boxes.evaluateAll(els=>els.map(r=>r.x.baseVal.value));
  assert.ok(Math.abs(x[0]-x[1]-500/9)<0.01);
  assert.deepEqual(await page.evaluate(()=>window.reads),{"3@1000":1,"4@1000":1,"5@1000":1,"6@1000":1,tf1000:1});
  await boxes.first().click();
  await host.locator("rect[aria-pressed=true]").nth(1).waitFor();
  // The selected vehicle changes geometry and opacity between messages.
  await page.evaluate(()=>window.renderWall(7000));
  await host.locator("rect[data-entity=mast]").nth(1).waitFor();
  assert.equal(await host.locator("rect[data-entity=direction]").count(),4);
  assert.equal(await host.locator("rect[data-entity=vehicle][aria-pressed=true]").count(),2);
  await page.evaluate(()=>window.renderWall(1000));
  await host.locator("rect[data-entity=mast]").first().waitFor({state:"detached"});
  const toggle=cells.first().locator("[data-wall-project]");
  await toggle.click();
  assert.equal(await boxes.count(),1);
  await toggle.click();
  await boxes.nth(1).waitFor();
  for (const fit of ["cover","none","contain"]) {
    await page.evaluate(fit=>window.renderWall(1000,fit),fit);
    await host.locator('[data-fit="'+fit+'"]').waitFor();
    const [width,height]=await cells.first().locator(".xv-wall-zoom").evaluate(el=>[el.clientWidth,el.clientHeight]);
    const rect=await cells.first().locator(".xv-wireframes").boundingBox();
    const factor=fit==="none"?1:(fit==="contain"?Math.min:Math.max)(width/320,height/180);
    assert.ok(Math.abs(rect.width-320*factor)<1 && Math.abs(rect.height-180*factor)<1);
  }
  await page.evaluate(()=>window.renderWall(2000));
  await cells.nth(1).locator(".xv-panel-status:visible").waitFor();
  assert.equal(await cells.nth(1).locator("line").count(),0);
  assert.equal(await cells.first().locator("rect[data-entity]").count(),1);
  await page.evaluate(()=>window.renderWall(3000));
  await host.locator('[data-projection-ns="3000"]').nth(1).waitFor();
  assert.equal(await boxes.count(),0);
  assert.equal(await host.locator(".xv-wireframes line").count(),2);
  await page.evaluate(()=>window.renderWall(4000));
  await cells.first().locator("img[data-log-ns='4000']").waitFor();
  await cells.first().locator(".xv-wireframes").waitFor({state:"detached"});
  await cells.nth(1).locator("rect[data-entity]").waitFor();
  await page.evaluate(()=>window.renderWall(5000));
  await boxes.nth(1).waitFor();
  await host.locator("[data-wall-toggle]").click();
  await boxes.first().waitFor({state:"detached"});
  await page.evaluate(()=>window.renderImage(1000));
  await boxes.waitFor();
  const bounds=()=>host.locator(".xv-canvas-toolbar button").evaluateAll(els=>els.map(e=>[e.offsetLeft,e.offsetTop,e.disabled]));
  const initial=await bounds();
  await page.evaluate(()=>window.renderImage(3000));
  await host.locator(".xv-image-footer .xv-panel-status").waitFor();
  assert.deepEqual(await bounds(),initial);
  await page.evaluate(()=>window.renderImage(5000));
  await boxes.waitFor();
  assert.deepEqual(await bounds(),initial);
  await page.evaluate(()=>window.fixture.root.unmount());
  assert.deepEqual(errors,[]);
  console.log("OK camera projection, deduplicated scene/TF, selection, fit, layer gaps, disconnected frames and recovery");
} finally {
  await browser.close();
}
