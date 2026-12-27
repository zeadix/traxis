// End-to-end model replacement on synthetic data. No network, external recordings or fixtures.
import { chromium } from "playwright";
import assert from "node:assert/strict";
const browser=await chromium.launch();
const base=process.env.APP_URL??"http://localhost:5183";
const p=await browser.newPage({viewport:{width:1512,height:950},locale:"en"});
const errors=[];
p.on("pageerror",err=>errors.push(err.message));
p.setDefaultTimeout(15000);
await p.route("https://traxis.zeadix.com/**",r=>r.abort());
const by=s=>p.locator("[data-model-"+s+"]");
const show=async()=>{if(!await by("controls").count())await by("toggle").click();await by("source").waitFor();};
const apply=async(id)=>{
  await by("apply").click();
  await by('id="'+id+'"').waitFor();
};
const snapshot=()=>p.evaluate(()=>{
  const s=window.__xvScene;
  return [s.meshes.cube.opaque.count,s.meshes.cylinder.opaque.count,s.triangles.vertexCount,s.lines.vertexCount];
});
const card=id=>by('card="'+id+'"');
function syntheticGlb(){
  const json=Buffer.from(JSON.stringify({
    asset:{version:"2.0"},buffers:[{byteLength:84}],bufferViews:[{buffer:0,byteLength:84}],
    accessors:[{bufferView:0,count:3,type:"VEC3",componentType:5126},
      {bufferView:0,byteOffset:36,count:3,type:"VEC3",componentType:5126},
      {bufferView:0,byteOffset:72,count:3,type:"VEC4",componentType:5121,normalized:true}],
    meshes:[{primitives:[{attributes:{POSITION:0,NORMAL:1,COLOR_0:2}}]}],nodes:[{mesh:0},{mesh:0,translation:[2,0,0],scale:[-1,1,1]}],scenes:[{nodes:[0,1]}],
  }));
  const len=(json.length+3)&~3;
  const buf=Buffer.alloc(28+len+84,32);
  [0x46546c67,2,buf.length,len,0x4e4f534a].forEach((n,i)=>buf.writeUInt32LE(n,i*4));
  json.copy(buf,20);buf.writeUInt32LE(84,len+20);buf.writeUInt32LE(0x004e4942,len+24);
  [0,0,0,0,1,0,1,0,1].forEach((n,i)=>buf.writeFloatLE(n,len+28+i*4));
  [0,1,0,0,1,0,0,1,0].forEach((n,i)=>buf.writeFloatLE(n,len+64+i*4));
  buf.set([255,0,0,255,0,255,0,255,0,0,255,255],len+100);
  return buf;
}
try{
  await p.goto(new URL("?sample=aeb&lang=en&renderer=2d",base).href);
  await p.locator('[data-device-scene="road"]').waitFor();
  const original=await snapshot();
  await p.locator(".xv-panel-kind--scene3d .xv-panel-settings-btn").click();
  await p.locator("[data-open-models]").click();
  await by("source").waitFor();
  await by("source").selectOption("off");
  await by("apply").click();
  await by('source-active="off"').waitFor();
  await p.waitForFunction(n=>window.__xvScene.meshes.cube.opaque.count<n,original[0]);
  const hidden=await snapshot();
  assert.ok(hidden[3]>0,"hiding a device should keep the street");
  await by("source").selectOption("recording");
  await by("apply").click();
  await by('source-active="recording"').waitFor();
  await by("close").click();
  await by("warning").waitFor();
  assert.deepEqual(await snapshot(),hidden,"recorded-only mode omits synthetic cars");
  await show();
  await by("reset").click();
  await by("apply").click();
  await p.waitForFunction(n=>window.__xvScene.meshes.cube.opaque.count===n,original[0]);
  await by("source").selectOption("builtin");
  await by("search").fill("   SuV   ");
  await card("suv").click();
  await by('preview="active"').waitFor();
  assert.deepEqual(await snapshot(),original,"draft does not change recorded pose");
  await apply("suv");
  await p.waitForFunction(n=>window.__xvScene.meshes.cube.opaque.count!==n,original[0]);
  const changed=await snapshot();
  assert.ok(changed[3]>0,"retains street layers");
  await by("close").click();
  await p.keyboard.press("Control+z");
  await by('source-active="auto"').waitFor();
  await p.keyboard.press("Control+Shift+z");
  await by('id="suv"').waitFor();
  await p.reload();
  await by('id="suv"').waitFor();
  await show();
  await by("source").selectOption("pack");
  await by("online").click();
  await card("patrol-suv").click();
  assert.ok(await by("apply").isDisabled(),"not installed");
  await by('install="traxis-model-road"').click();
  await apply("patrol-suv");
  await p.waitForFunction(n=>window.__xvScene.meshes.cube.opaque.count!==n,changed[0]);
  await p.reload();
  await by('id="patrol-suv"').waitFor();
  await show();
  await by("source").selectOption("local");
  const local={name:"Private test.glb",mimeType:"model/gltf-binary"};
  await by("local").setInputFiles({...local,buffer:Buffer.alloc(0)});
  await p.locator("[data-model-controls] [role=alert]").waitFor();
  await by("local").setInputFiles({...local,buffer:syntheticGlb()});
  await by('preview="active"').waitFor();
  await by("apply").click();
  await by('source-active="local"').waitFor();
  await p.waitForFunction(n=>window.__xvScene.triangles.vertexCount===n+6,hidden[2]);
  const imported=await p.evaluate(async()=>{
    if(!document.querySelector('script[src*="/@vite/client"]'))return null;
    const {localMesh,localModels}=await import("/src/models/assets.ts");
    const mesh=localMesh(localModels()[0].id);
    return {normals:Array.from(mesh.normals.slice(0,3),x=>x||0),color:[...mesh.colors.slice(0,4)],indices:[...mesh.indices]};
  });
  if(imported)assert.deepEqual(imported,{normals:[0,0,1],color:[1,0,0,1],indices:[0,1,2,3,5,4]});
  assert.doesNotMatch(await p.evaluate(()=>JSON.stringify(localStorage)),/Private test/);
  await p.reload();
  await by("warning").waitFor();
  await show();
  // Persistence is local and opt-in. Reimport the exact same digest.
  await by("persist").check();
  await by("local").setInputFiles({...local,buffer:syntheticGlb()});
  await by("saved").waitFor();
  await p.reload();
  await p.waitForFunction(n=>window.__xvScene?.triangles.vertexCount===n+6,hidden[2]);
  await show();
  await by("saved").waitFor();
  assert.doesNotMatch(await by("controls").innerText(),/Private test/);
  await by("forget").click();
  await by("forget").click();
  await by("saved").waitFor({state:"detached"});
  await p.reload();
  await by("warning").waitFor();
  await show();
  assert.equal(await by("restore").count(),0);
  await by("reset").click();
  await by("apply").click();
  await by('source-active="auto"').waitFor();
  await p.waitForFunction(n=>window.__xvScene.meshes.cube.opaque.count===n,original[0]);
  assert.deepEqual(errors,[]);
  console.log("PASS preview, replacement, undo, redo, layout, offline pack, GLB import, missing file, opted-in offline restore and deletion");
}finally{await browser.close();}
