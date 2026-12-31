// The same checks run on Vite and the complete Pages bundle. Only public synthetic data.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = new URL(process.env.APP_URL || "http://localhost:5183/");
const browser = await chromium.launch();
const expected = {
  arm:["scene3d","joints","jointplot","endpose"],
  amr:["scene3d","plot","navigation","wall","demoChassis"],
  grasp:["scene3d","wall","toolpath","gripper","episode","joints"],
  humanoid:["scene3d","joints","toolpath","toolpath","robotstate"],
};
try {
  for (const [id, kinds] of Object.entries(expected)) {
    const p = await browser.newPage({locale:"zh-CN",viewport:{width:1500,height:942}});
    p.setDefaultTimeout(18000);
    const errors = [];
    p.on("pageerror",err=>errors.push(err.message));
    p.on("console",msg=>{if (msg.type()==="error" && /NaN|Infinity|Maximum update depth|Invalid value/.test(msg.text())) errors.push(msg.text().slice(0,240));});
    const scene=p.locator("[data-scene-stats]");
    const go=async fraction=>{
      const point=await p.locator("canvas.xv-timeline").evaluate((canvas,f)=>{
        const r=canvas.getBoundingClientRect(), css=getComputedStyle(canvas);
        return [r.left+r.width*f,r.top+(parseFloat(css.getPropertyValue("--xv-tl-ruler-h"))||14)+6];
      },fraction);
      await p.mouse.click(...point);
    };
    const ready=async()=>{
      await p.waitForFunction(()=>document.querySelector("[data-scene-stats]")?.dataset.sceneStats.includes("URDF"));
      await p.waitForFunction(()=>document.querySelector("[data-robot-status]") &&
        !document.querySelector('[data-robot-status]:not([data-robot-status="ready"])'));
      assert.deepEqual((await p.locator("[data-panel-type]").evaluateAll(nodes=>nodes.map(e=>e.dataset.panelType))).sort(),[...kinds].sort());
    };
    // Check each gallery card against its corresponding recording.
    await p.goto(base.href);
    await p.locator("[data-launch-filter=robot]").click();
    await p.locator('[data-sample-id="'+id+'"]').click();
    await ready();
    assert.equal(await p.locator('dialog[data-launch]').count(),0);
    const rig = p.locator(id==="amr" ? '[data-base-drive=differential] svg' :
      '[data-joint-diagram="'+(id==="humanoid"?"body":"arm")+'"]');
    await rig.waitFor();
    const motion=()=>rig.evaluate(svg=>[...svg.querySelectorAll("path")].map(path=>path.getAttribute("d")));
    const initial=await motion();
    assert.ok(initial.length>1);
    assert.ok(await rig.evaluate(svg=>{
      const rect=svg.getBoundingClientRect(),panel=svg.closest("[data-panel-type]").getBoundingClientRect();
      return rect.height>64 && rect.width>64 && rect.top>=panel.top && rect.bottom<=panel.bottom+1;
    }), id+" cropped instrument");
    const stats=await scene.getAttribute("data-scene-stats");
    assert.ok(!stats.includes("NaN"));
    await p.evaluate(()=>{
      window.mountedRobot=[...document.querySelectorAll("[data-robot-panel], [data-scene-stats]")];
      window.missingRobot=[];
      const observer=new MutationObserver(records=>{
        for (const r of records) if (r.target.dataset.robotStatus!=="ready") window.missingRobot.push(r.target.dataset.robotStatus);
      });
      observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:["data-robot-status"]});
    });
    await p.locator('button[aria-label="播放"],button[aria-label="Play"]').first().click();
    await p.waitForFunction(()=> /\b(?:[2-9]|1[0-5])\.\d+ s/.test(document.querySelector("[data-robot-status]")?.innerText ?? ""));
    await p.locator('button[aria-label="暂停"],button[aria-label="Pause"]').first().click();
    assert.notDeepEqual(await motion(),initial,id+" follows recorded motion");
    if (id==="arm") {
      assert.equal(await p.locator(".rb-joints tbody tr").count(),7);
      await p.waitForFunction(()=>document.querySelector('.rb-graph path:not(.rb-axis)')?.getAttribute("d")?.includes("L"));
      await p.locator(".rb-joints tbody tr button").first().click();
      await p.locator('[data-robot-joint="shoulder_pan"]').waitFor();
      await rig.locator('[data-joint-pivot=shoulder_pan][data-active=true]').waitFor();
      assert.equal(await p.locator('.rb-joints tr[aria-selected=true]').count(),1);
      // At release the arm is closest to the camera. The initial framing
      // must keep both fingertips inside the canvas without an auto-refit.
      await go(.375);
      await p.waitForFunction(()=>/\b6\.\d+ s/.test(document.querySelector("[data-robot-status]")?.innerText ?? ""));
      const visible=await p.evaluate(()=>{
        const r=document.querySelector(".xv-scene-canvas").getBoundingClientRect();
        const scene=window.__xvScene, cubes=scene.meshes.cube.opaque;
        const m=window.__xvBuildCamera(scene, window.__xvCam, r.width/r.height);
        const v=cubes.vertexData, links=new Set();
        for (const [i,id] of cubes.entityIds.entries()) {
          if (!/^urdf:(left|right)_finger$/.test(id)) continue;
          links.add(id);
          const j=i*21;
          for (const x of [-.5,.5]) for (const y of [-.5,.5]) for (const z of [-.5,.5]) {
            const [u,w,h]=[0,1,2].map(k=>v[j+9+k]+v[j+3*k]*x*v[j+12]+v[j+3*k+1]*y*v[j+13]+v[j+3*k+2]*z*v[j+14]);
            const clip=k=>m[k]*u+m[k+4]*w+m[k+8]*h+m[k+12];
            if (!(Math.max(Math.abs(clip(0)),Math.abs(clip(1)))<clip(3))) return false;
          }
        }
        return links.size===2;
      });
      assert.ok(visible,"Gripper is cropped at release");
    }
    if (id==="amr") {
      await p.locator('.xv-frame-age[data-static=true]').first().waitFor();
      assert.equal(await p.locator('.xv-frame-age[data-static=true][data-stale=true]').count(),0);
      await p.locator("canvas.rb-map").waitFor();
      const map=p.locator('[data-robot-panel="navigation"]');
      const output=map.locator("[data-navigation-deviation]");
      const exportTrack=map.getByRole("button",{name:/导出轨迹偏差 CSV|Export track deviation CSV/});
      assert.match(await output.innerText(), /^\d+\.\d+ m$/);
      const [file]=await Promise.all([p.waitForEvent("download"),exportTrack.click()]);
      const csv=(await readFile(await file.path(),"utf8")).trim().split("\r\n");
      assert.ok(csv.length>2 && csv[0].includes('"deviation_m"'));
      assert.match(csv[1],/^"map","\/path","\d+","\/plan","\d+","0",/);
      await map.getByRole("button",{name:/面板配置|Panel settings/}).click();
      const plan=map.getByLabel(/^(规划|Plan)$/);
      const previousPlan=await plan.inputValue();
      await plan.selectOption("-1");
      assert.equal(await output.innerText(),"—");
      assert.equal(await exportTrack.isDisabled(),true);
      await plan.selectOption(previousPlan);
      assert.match(await output.innerText(), /^\d+\.\d+ m$/);
      assert.equal(await exportTrack.isEnabled(),true);
    }
    if (id==="grasp") {
      await p.waitForFunction(()=>document.querySelectorAll("[data-camera] [data-pts-us]").length>=3);
      assert.equal(await p.locator("[data-camera]").count(),3);
    }
    if (id==="humanoid") {
      assert.equal(await p.locator(".rb-plane").count(),2);
      const titles=await p.locator(".xv-panel-kind--toolpath .xv-panel-name").allTextContents();
      assert.ok(titles.some(n=>n.includes("left/")) && titles.some(n=>n.includes("right/")),JSON.stringify(titles));
    }
    await go(.78); await go(.18); await go(.50);
    await p.waitForFunction(()=>/\b[78]\.\d+ s/.test(document.querySelector("[data-robot-status]")?.innerText ?? ""));
    await ready();
    assert.ok(await p.evaluate(()=>window.mountedRobot.every(node=>node.isConnected)));
    assert.deepEqual(await p.evaluate(()=>window.missingRobot),[],id+" transient missing status");
    assert.deepEqual(errors,[]);
    console.log("PASS",id,"matching, replay, interaction, reverse seeks and persistent controls");
    await p.close();
  }
} finally {
  await browser.close();
}
