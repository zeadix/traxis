/** Synthetic dense layers, real React + shaders. No recording or device required. */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { panelHost } from "./lib/panel-host.mjs";

const browser = await chromium.launch({args:[
  "--enable-unsafe-webgpu","--use-angle=vulkan","--use-vulkan=swiftshader",
  "--enable-features=Vulkan","--enable-unsafe-swiftshader",
]});
try {
  for (const backend of ["webgpu","webgl2","2d"]) {
    const page=await browser.newPage({deviceScaleFactor:2});
    page.setDefaultTimeout(9000);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.addInitScript(mode=>{
      if (mode!=="webgpu") Object.defineProperty(navigator,"gpu",{value:undefined});
      window.glAttempts=0;
      const get=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(id,...rest) {
        if (id==="webgpu" && this.className==="xv-overlay-staging") {
          const ctx=get.call(this,id,...rest);
          const configure=ctx.configure.bind(ctx);
          ctx.configure=options=>{
            window.overlayDevice=options.device;
            configure(options);
          };
          return ctx;
        }
        if (id==="webgl2" && this.className==="xv-overlay-staging") {
          window.glAttempts++;
          if (mode==="2d") return null;
          window.gl=get.call(this,id,...rest);
          return window.gl;
        }
        return get.call(this,id,...rest);
      };
    },backend);
    await panelHost(page);
    await page.evaluate(async()=>{
      const {host,h,root}=window.fixture;
      const {ProjectionLayer}=await import("/src/ProjectionLayer.tsx");
      const {SensorOverlay}=await import("/src/SensorOverlay.tsx");
      host.style.cssText+=";width:320px;height:180px;transform-origin:0 0;transform:translate(12px,15px) scale(1.25)";
      const c="rgb(255,0,0)";
      const lines=Array.from({length:8200},(_,i)=>({
        x1:0, y1:i===0 ? 20 : i===8199 ? 40 : 150, x2:i===0 || i===8199 ? 320 : 1, y2:i===0 ? 20 : i===8199 ? 40 : 150, c,
      }));
      const boxes=[{x:60,y:60,w:80,h:60,channel:7,id:"front",c},{x:220,y:80,w:60,h:20,channel:7,id:"rear",c}];
      const marks=[
        {id:"mask",type:"mask",points:[{x:140,y:65},{x:205,y:65},{x:205,y:115},{x:140,y:115}]},
        {id:"flow",type:"flow",x:10,y:90,dx:30,dy:0},
        {id:"path",points:[{x:50,y:135},{x:65,y:135}]},
        ...Array.from({length:180},(_,i)=>({id:"object"+i,x:280,y:140,w:15,h:25})),
      ];
      const ds={raw_message_bytes:(_,ns)=>new TextEncoder().encode(JSON.stringify({annotations:ns ? marks : []}))};
      const ch={id:11,encoding:"json"};
      window.render=(dense=true,selected=null)=>{
        window.selected=selected;
        const link={linkedObject:selected,onLinkObject:item=>window.render(true,item)};
        root.render(h("div",{style:{position:"relative",width:"100%",height:"100%"}},
          h(SensorOverlay,{ds,ch,time:+dense,width:320,height:180,...link}),
          h(ProjectionLayer,{overlay:{calib:{width:320,height:180},topic:"/plot",lines:dense ? lines : lines.slice(0,2),boxes},...link})
        ));
      };
      window.render();
    });
    const host=page.locator("#panel-fixture");
    await page.waitForFunction(expected=>{
      const layers=document.querySelectorAll("#panel-fixture canvas[data-overlay-backend]");
      return layers.length===2 && Array.from(layers).every(x=>x.dataset.overlayBackend===expected) &&
        (expected!=="2d" || window.glAttempts>0);
    },backend);
    assert.equal(await host.locator("svg,line,g,rect").count(),0);
    const wire=host.locator("canvas.xv-wireframes");
    const marks=host.locator("canvas.xv-sensor-overlay");
    const pixel=(locator,x,y)=>locator.evaluate((canvas,[x,y])=>{
      const ctx=canvas.getContext("2d");
      return Array.from(ctx.getImageData(Math.floor(x*canvas.width/320),Math.floor(y*canvas.height/180),1,1).data);
    },[x,y]);
    const check=async()=>{
      for (const y of [20,40]) {
        const [r,g,b,a]=await pixel(wire,135,y);
        assert.ok(r>240 && g<20 && b<20 && a>180,backend+" chunk pixel "+[r,g,b,a]);
      }
      assert.equal((await pixel(wire,130,30))[3],0);
      assert.ok((await pixel(marks,183,92))[3]>50);
      assert.ok((await pixel(marks,25,90))[3]>180);
      assert.ok((await pixel(marks,53,135))[3]>100);
    };
    await check();
    const color=await pixel(marks,25,90);
    await page.evaluate(async()=>(await import("/src/theme.ts")).toggleTheme());
    assert.notDeepEqual(await pixel(marks,25,90),color);
    const click=async(x,y)=>{
      const r=await wire.boundingBox();
      await page.mouse.click(r.x+r.width*x/320,r.y+r.height*y/180);
    };
    await click(90,80);
    assert.deepEqual(await page.evaluate(()=>window.selected),{channel:7,id:"front"});
    assert.ok((await pixel(wire,90,80))[3]>40);
    await wire.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(()=>window.selected),{channel:7,id:"rear"});
    await page.keyboard.press("Space");
    assert.equal(await page.evaluate(()=>window.selected),null);
    await click(180,90);
    assert.deepEqual(await page.evaluate(()=>window.selected),{channel:11,id:"mask"});
    await host.evaluate(node=>node.style.width="280px");
    await page.waitForFunction(()=>document.querySelector("#panel-fixture .xv-wireframes").width===700);
    await check();
    if (backend==="webgpu") {
      await page.evaluate(()=>window.overlayDevice.destroy());
      await page.waitForFunction(()=>document.querySelectorAll('#panel-fixture [data-overlay-backend="webgl2"]').length===2);
      await check();
    }
    if (backend!=="2d") {
      assert.equal(await page.evaluate(()=>window.glAttempts),1);
      await page.evaluate(()=>window.gl.getExtension("WEBGL_lose_context").loseContext());
      await page.waitForFunction(()=>document.querySelectorAll('#panel-fixture [data-overlay-backend="2d"]').length===2);
      await check();
    }
    await page.evaluate(()=>window.render(false));
    await host.locator("svg.xv-wireframes").waitFor();
    assert.equal(await host.locator("canvas").count(),0);
    assert.equal(await host.locator('svg[data-overlay-backend="svg"]').count(),2);
    await page.evaluate(()=>window.fixture.root.unmount());
    assert.deepEqual(errors,[]);
    await page.close();
    console.log("OK",backend,"dense overlays, two chunks, hit testing, keys, resize, cleanup");
  }
} finally {
  await browser.close();
}
