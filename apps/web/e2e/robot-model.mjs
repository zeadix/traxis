// Browser-native URDF parsing, scene transforms, local mesh loading and Joints-only replay.
import assert from "node:assert/strict";
import fs from "node:fs";
import {chromium} from "playwright";

const base = process.env.APP_URL ?? "http://localhost:5183";
const browser = await chromium.launch();
try {
  const p = await browser.newPage({viewport:{width:1500,height:940}});
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(15000);
  await p.route("**/__robot_blank",r=>r.fulfill({contentType:"text/html",body:"<!doctype html>"}));
  await p.goto(new URL("/__robot_blank",base).href);
  await p.evaluate(async()=>{
    const {parseUrdf}=await import("/src/ros/urdf.ts");
    const {poses,identity}=await import("/src/robot/kinematics.ts");
    const {parseMesh,meshPath}=await import("/src/robot/mesh.ts");
    const check=(value, msg)=>{ if (!value) throw new Error(msg); };
    const close=(actual, expected)=>Array.isArray(actual) && actual.every((v,i)=>Math.abs(v-expected[i])<1e-5);
    const rejects=(fn)=>{try {fn();return false;} catch {return true;}};
    const model=parseUrdf(`<robot name="test">
      <link name="base"/><link name="arm"/><link name="tool"/><link name="mimic"/><link name="end"/>
      <joint name="mirror" type="prismatic"><parent link="tool"/><child link="mimic"/><mimic joint="slide" multiplier="-1" offset="0.1"/></joint>
      <joint name="turn" type="continuous"><parent link="base"/><child link="arm"/><axis xyz="0 0 3"/></joint>
      <joint name="slide" type="prismatic"><parent link="arm"/><child link="tool"/><origin xyz="1 0 0"/><limit lower="0" upper="0.5"/></joint>
      <joint name="tip" type="fixed"><parent link="mimic"/><child link="end"/><origin xyz="0 0 0.25"/></joint>
    </robot>`);
    const joints=new Map([["turn", Math.PI/2],["slide",0.4]]);
    const actual=poses(model,joints);
    check(close(actual.get("tool")?.t,[0,1.4,0]), "continuous + prismatic axis");
    check(close(actual.get("end")?.t,[0,1.1,.25]), "mimic and fixed");
    check(poses(model,new Map()).size===1,"missing position cannot become zero");
    check(!poses(model,joints,"auto",new Map(),"map").size, "unknown root transform");
    const tf=new Map([["arm",{...identity,t:[2,0,0]}]]);
    check(close(poses(model,joints,"auto",tf).get("end")?.t,[3.1,0,.25]),"TF priority");
    check(!poses(model,joints,"tf",tf).has("tool"), "TF only");
    check(rejects(()=>parseUrdf("<robot/>")), "empty model");
    check(rejects(()=>parseUrdf('<robot><link name="a"/><joint name="x"><parent link="a"/><child link="a"/></joint></robot>')), "cycle");
    check(meshPath("package://robot/link.dae","assets")==="assets/robot/link.dae","package resource");
    for (const path of ["../../bad.stl","https://host/a.stl","%2e%2e/file.stl","file:///tmp/a.stl"])
      check(rejects(()=>meshPath(path)),path);
    const stl=new Uint8Array(134);
    const dv=new DataView(stl.buffer);
    dv.setUint32(80,1,true);
    dv.setFloat32(108,1,true);
    dv.setFloat32(124,1,true);
    check(parseMesh("link.stl",stl).triangleCount===1,"binary STL");
    check(rejects(()=>parseMesh("link.stl",stl.slice(0,-1))), "truncated STL");
    const dae=new TextEncoder().encode(`<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema">
    <asset><unit meter="0.001"/><up_axis>Z_UP</up_axis></asset>
    <library_geometries><geometry id="cube"><mesh>
      <source id="xyz"><float_array>0 0 0 1000 0 0 0 1000 0</float_array></source>
      <vertices id="v"><input semantic="POSITION" source="#xyz"/></vertices>
      <triangles><input semantic="VERTEX" source="#v"/><p>0 1 2</p></triangles>
    </mesh></geometry></library_geometries>
    <library_visual_scenes><visual_scene><node><translate>0 0 2000</translate><instance_geometry url="#cube"/></node></visual_scene></library_visual_scenes>
    </COLLADA>`);
    check(close([...parseMesh("link.dae",dae).positions],[0,0,2,1,0,2,0,1,2]), "COLLADA coordinates");
    const gltf=JSON.stringify({meshes:[{primitives:[{attributes:{POSITION:0}}]}],accessors:[{bufferView:0,componentType:5126,count:3,type:"VEC3"}],bufferViews:[{buffer:0,byteLength:36}]});
    const padded=gltf.padEnd(Math.ceil(gltf.length/4)*4);
    const glb=new Uint8Array(28+padded.length+36);
    new Uint32Array(glb.buffer,0,5).set([0x46546c67,2,glb.length,padded.length,0x4e4f534a]);
    glb.set(new TextEncoder().encode(padded),20);
    new Uint32Array(glb.buffer,20+padded.length,2).set([36,0x004e4942]);
    glb.set(stl.slice(96,132),28+padded.length);
    check(close([...parseMesh("tool.glb",glb).positions],[0,0,0,1,0,0,0,0,1]),"GLB axis");
  });
  console.log("PASS FK, TF overrides, missing data, mesh readers, malformed inputs and path containment");
  const layout=JSON.parse(fs.readFileSync("public/samples/drive/layout.json","utf8"));
  layout.inner={version:1,windows:{s:{id:"s",type:"scene3d",bindId:1,settings:{sceneChannels:[1]}}},tree:"s"};
  const url=new URL(base);
  url.searchParams.set("pkg","/samples/arm");
  url.searchParams.set("layout",Buffer.from(JSON.stringify(layout)).toString("base64url"));
  await p.goto(url.href);
  const scene=p.locator(".xv-scene[data-robot-name=xv_arm]");
  const controls=scene.locator("[data-robot-toggle]");
  await controls.click();
  const mode=scene.locator("[data-robot-mode]");
  await mode.selectOption("fk");
  await p.waitForFunction(()=>window.__xvScene?.meshes.cube.opaque.count>0);
  const sample=()=>p.evaluate(()=>Array.from(window.__xvScene.meshes.cube.opaque.vertexData));
  const before=await sample();
  await p.locator('button[aria-label="播放"],button[aria-label="Play"]').first().click();
  await p.waitForFunction(a=>window.__xvScene.meshes.cube.opaque.vertexData.some((x,i)=>x!==a[i]),before);
  await p.locator('button[aria-label="暂停"],button[aria-label="Pause"]').first().click();
  assert.notDeepEqual(before,await sample());
  const source=scene.locator("[data-robot-description]");
  await source.selectOption("4");
  await mode.selectOption("tf");
  await p.waitForFunction(()=>document.querySelector("[data-scene-stats]")?.dataset.sceneStats.includes("URDF 10 个连杆"));
  await p.locator('button[aria-label="播放"],button[aria-label="Play"]').first().click();
  await p.waitForTimeout(2450);
  await p.locator('button[aria-label="暂停"],button[aria-label="Pause"]').first().click();
  assert.equal(await p.locator("[data-robot-name]").count(),1,"Latched description persists across sparse blocks");
  const file=scene.locator("[data-robot-file]");
  const local='<robot name="local"><link name="base_link"><visual><geometry><mesh filename="package://pkg/link.stl"/></geometry></visual></link></robot>';
  const fileInput=(name,text)=>({name,mimeType:"text/plain",buffer:Buffer.from(text)});
  await file.setInputFiles([fileInput("model.urdf",local),fileInput("link.stl","solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 0 1 0\nvertex 1 0 0\nendloop\nendfacet\nendsolid a")]);
  await p.waitForFunction(()=>document.querySelector("[data-robot-name=local]") && window.__xvScene?.triangles?.vertexCount===3);
  assert.doesNotMatch(await p.evaluate(()=>JSON.stringify(localStorage)), /model\.urdf|link\.stl|robot name=.local/);
  await p.locator("[data-robot-description]").selectOption("off");
  await p.waitForFunction(()=> !document.querySelector("[data-robot-name]") && window.__xvScene?.triangles?.vertexCount===0);
  // A named link picked in 3D selects the same joint in the table and vice versa.
  layout.inner.windows.j={id:"j",type:"joints",bindId:1};
  layout.inner.tree={type:"split",direction:"row",children:["s","j"],splitPercentages:[68,32]};
  url.searchParams.set("layout",Buffer.from(JSON.stringify(layout)).toString("base64url"));
  url.searchParams.set("lang","en");
  await p.goto(url.href);
  const joints=p.locator(".rb-joints");
  // A fresh navigation loads the joint table and 3D scene independently.
  await scene.waitFor({state:"visible"});
  await p.waitForFunction(()=>window.__xvScene?.meshes.cube.opaque.entityIds.includes("urdf:upper_arm"));
  await joints.getByRole("button",{name:"elbow",exact:true}).click();
  await p.waitForFunction(()=>document.querySelector("[data-robot-joint=elbow]"));
  const point=await p.evaluate(()=>{
    const canvas=document.querySelector(".xv-scene-canvas");
    const rect=canvas.getBoundingClientRect();
    const scene=window.__xvScene;
    const cubes=scene.meshes.cube.opaque;
    const index=cubes.entityIds.indexOf("urdf:upper_arm");
    if(index<0) throw new Error("Missing URDF visual");
    const [x,y,z]=cubes.vertexData.slice(index*21+9,index*21+12);
    const m=window.__xvBuildCamera(scene,window.__xvCam,rect.width/rect.height);
    const clip=(i)=>m[i]*x+m[i+4]*y+m[i+8]*z+m[i+12];
    return [rect.x+(1+clip(0)/clip(3))*rect.width/2,rect.y+(1-clip(1)/clip(3))*rect.height/2];
  });
  await p.mouse.click(...point);
  await p.waitForFunction(()=>document.querySelector(".rb-joints tr[aria-selected=true] button")?.textContent==="shoulder_lift");
  assert.deepEqual(errors,[]);
  console.log("PASS 3D joint-only channel, FK playback, description Topic, local file loading and clear");
} finally {await browser.close();}
