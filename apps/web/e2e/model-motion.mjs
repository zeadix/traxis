// Synthetic demonstrations and the generated /samples/arm and /samples/humanoid URDF fixtures.
import {chromium} from "playwright";
import assert from "node:assert/strict";

const base=process.env.APP_URL ?? "http://localhost:5183";
const browser=await chromium.launch();
const projects=[
  ["force","arm","robot"],
  ["quadruped","quadruped","robot"],
  ["quad-flight","quad","attitude"],
  ["fixed-wing","plane","attitude"],
  ["harbor-ais","boat","heading"],
  ["arm","arm","URDF"],
  ["humanoid","humanoid","URDF"],
];

// A change in the whole scene can come from the trail or camera. Only count
// actual instances from the replacement, and compare each part's orientation
// relative to its first cube. Global translation, scale and heading cancel out.
function movingBody({id,previous}){
  const cubes=window.__xvScene?.meshes.cube.opaque;
  if(!cubes?.entityIds?.includes(id))return;
  const stride=cubes.vertexData.length/cubes.count;
  const frames=[];
  for(const [i,key] of cubes.entityIds.entries()){
    if(key!==id)continue;
    const m=cubes.vertexData.subarray(i*stride,(i+1)*stride);
    if(!m.every(Number.isFinite) || !(m[12]>0 && m[13]>0 && m[14]>0))return;
    frames.push(m);
  }
  if(frames.length<2)return;
  const relative=[], a=frames[0];
  // The parser stores a row-major 3×3 transform. Normalize each column
  // before computing the dot products in R_baseᵀ · R_part.
  const norm=(m,i)=>Math.hypot(m[i],m[i+3],m[i+6]);
  for(const m of frames.slice(1))for(let i=0;i<3;i++)for(let j=0;j<3;j++) {
    const scale=norm(a,i)*norm(m,j);
    if(!(scale>0))return;
    relative.push((a[i]*m[j]+a[i+3]*m[j+3]+a[i+6]*m[j+6])/scale);
  }
  if(previous && (previous.length!==relative.length ||
      !relative.some((v,i)=>Math.abs(v-previous[i])>.001)))return;
  return relative;
}

async function check(sample,id,mode) {
  const p=await browser.newPage({viewport:{width:1512,height:950},locale:"en"});
  p.setDefaultTimeout(18000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.route("https://traxis.zeadix.com/**",r=>r.abort());
  const field=key=>p.locator("[data-model-"+key+"]");
  async function replace(model){
    await field("toggle").click();
    await field("source").selectOption("builtin");
    await field('card="'+model+'"').click();
    await field("apply").click();
    await field('id="'+model+'"').waitFor();
    await field("close").click();
  }
  try{
    await p.goto(new URL("?sample="+sample+"&t=2.11&lang=en&renderer=2d",base).href);
    if(mode==="URDF")await p.locator('[data-scene-stats*="URDF"]').waitFor();
    else await p.locator('[data-device-scene="'+mode+'"]').waitFor();
    await p.waitForFunction(()=>window.__xvScene?.meshes.cylinder.opaque.count>0);
    assert.ok(!await p.evaluate(movingBody,{id}),"replacement must be absent initially");
    if(sample==="arm"){
      // Unrelated joint chains must keep the original model and report a
      // binding error. Selecting a matching arm must recover without reloading.
      await replace("quadruped");
      await field("warning").waitFor();
      assert.ok(!await p.evaluate(movingBody,{id:"quadruped"}));
      assert.ok(await p.evaluate(()=>window.__xvScene.meshes.cylinder.opaque.count>0));
    }
    await replace(id);
    const initial=await p.waitForFunction(movingBody,{id});
    const previous=await initial.jsonValue();
    await initial.dispose();
    assert.equal(await field("warning").count(),0);
    await p.locator('button[aria-label="Play"]').first().click();
    const moved=await p.waitForFunction(movingBody,{id,previous});
    await moved.dispose();
    await p.locator('button[aria-label="Pause"]').first().click();
    assert.ok(await p.evaluate(movingBody,{id}),"body survives pause");
    assert.equal(await field("warning").count(),0);
    assert.deepEqual(errors,[]);
    console.log("PASS",sample,"→",id,previous.length/9+1,"body cubes, articulated playback");
  }catch(error) {
    const status=await p.evaluate(()=>({
      warning:document.querySelector("[data-model-warning]")?.textContent,
      model:document.querySelector("[data-model-source-active]")?.dataset.modelId,
      device:document.querySelector("[data-device-scene]")?.dataset.deviceScene,
      stats:document.querySelector("[data-scene-stats]")?.dataset.sceneStats,
      body:[...new Set(window.__xvScene?.meshes.cube.opaque.entityIds)].slice(0,12),
    }));
    throw new Error(sample+" → "+id+" "+JSON.stringify({status,errors}),{cause:error});
  }finally{
    await p.close();
  }
}

try{
  for(const project of projects)await check(...project);
}finally{
  await browser.close();
}
