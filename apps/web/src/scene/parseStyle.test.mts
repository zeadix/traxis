import assert from "node:assert/strict";
import {test} from "node:test";
import {resolveSceneStyle, type ScenePaint, type SceneRole} from "./appearance.ts";
import {mergeScenes, parseSceneUpdate, type SceneEntity} from "./parse.ts";
import {deviceShape,RotorMotion} from "./device.ts";
import {sample as robot} from "../pro/robot/samples.ts";
import {sample as nav} from "../pro/nav/samples.ts";
import {adaptMarker, adaptPath} from "../ros/adapters.ts";

const origin={x:0,y:0,z:0}, x={x:1,y:0,z:0}, y={x:0,y:1,z:0}, xy={x:1,y:1,z:0};
const red={r:1,g:0,b:0,a:1}, blue={r:0,g:0,b:1,a:.5};
const mesh={
  positions:Float32Array.of(0,0,0, 1,0,0, 0,1,0, 1,1,0),
  indices:Uint32Array.of(0,1,2,2,1,3), vertexCount:4,triangleCount:2,
  color:[0,0,1,.5] as [number,number,number,number],
};
const draw=(entity:SceneEntity, paint?:ScenePaint) =>
  parseSceneUpdate({entities:[entity]},undefined,undefined,()=>mesh,paint);

function record(surface:"solid"|"wire"|"outline"="solid") {
  const roles=new Set<SceneRole>();
  const sources=new Set<unknown>();
  const style:ScenePaint={paint(role,source,entity){
    roles.add(role);
    sources.add(entity);
    return {...source,surface,lineWidth:2,textScale:1.5};
  }};
  return {roles,sources,style};
}

test("all scene primitives forward the original entity without altering message or mesh material",()=>{
  const input:SceneEntity={
    id:"42",frame_id:"body",metadata:[{key:"class",value:"car"}],
    cubes:[{color:red}],spheres:[{}],cylinders:[{}],arrows:[{}],
    lines:[{points:[origin,x,y],colors:[red,blue,red],indices:[1,0]}],
    triangles:[{points:[origin,x,y],colors:[red,blue,red]}],
    texts:[{text:"42",font_size:14,color:red}],poses:[{pose:{position:x}}],
    points3d:{points:[x,y],color:red,colors:[blue]},models:[{url:"mesh.glb"}]
  };
  const before=structuredClone({input,mesh});
  const {style,roles,sources}=record();
  const out=draw(input,style);
  assert.deepEqual(roles,new Set(["box","sphere","cylinder","arrow","line","triangle","label","pose","point","mesh"]));
  assert.equal(sources.size,1);
  assert.ok(sources.has(input));
  assert.equal(out.texts.vertexData[9],21);
  assert.deepEqual([...out.lines.widths!],[2,2,2,2]);
  assert.deepEqual([...out.lines.vertexData.slice(0,7)],[1,0,0,0,0,1,.5]);
  assert.deepEqual([...out.lines.transparent.slice(0,2)],[1,0]);
  assert.deepEqual([...out.markerPoints],[1,0,0,0,0,1,.5, 0,1,0,1,0,0,1]);
  assert.equal(out.triangles.vertexCount,9);
  assert.equal(out.triangles.transparentCount,9);
  assert.deepEqual({input,mesh},before);
});

test("semantic class and per-topic field rules recolor primitives, preserve IDs, and leave raw colors recoverable",()=>{
  const entity:SceneEntity={id:"A",metadata:[{key:"class",value:"truck"}],cubes:[{color:red}]};
  const palette={light:"#0000ff",dark:"#00ff00"};
  const style=resolveSceneStyle({
    contrast:false,
    roles:{vehicle:{color:palette,opacity:.5}},
    topics:{"/topic":{rules:[{field:"id",value:"A",opacity:.25,surface:"wire",lineWidth:3}]}}
  },"dark");
  const byClass=draw(entity,style.forTopic("/other"));
  assert.deepEqual([...byClass.meshes.cube.transparent.vertexData.slice(15,19)],[0,1,0,.5]);
  assert.deepEqual(byClass.meshes.cube.transparent.entityIds,["A"]);
  const wire=draw(entity,style.forTopic("/topic"));
  assert.deepEqual(wire.meshes.cube.transparent.entityIds,["A"]);
  assert.equal(wire.meshes.cube.transparent.vertexData[18],0);
  assert.equal(wire.lines.vertexCount,24);
  assert.deepEqual([...wire.lines.vertexData.slice(3,7)],[0,1,0,.25]);
  assert.deepEqual([...wire.lines.widths!],Array(12).fill(3));
  const raw=draw(entity,resolveSceneStyle({mode:"original"},"dark").forTopic("/topic"));
  assert.equal(raw.lines.vertexCount,0);
  assert.deepEqual(raw.meshes.cube.opaque.entityIds,["A"]);
  assert.deepEqual([...raw.meshes.cube.opaque.vertexData.slice(15,19)],[1,0,0,1]);
  assert.deepEqual(raw.center,wire.center);
  assert.equal(raw.radius,wire.radius);
});

test("box, ellipsoid, tapered cylinder and arrow outlines follow their transformed meshes",()=>{
  const entity:SceneEntity={
    cubes:[{color:red}],spheres:[{size:{x:2,y:1,z:3}}],
    cylinders:[{size:{x:1,y:1,z:3},top_scale:.5}],
    arrows:[{pose:{position:x},shaft_length:2,head_length:.5}],
  };
  const solid=draw(entity,record().style);
  const outline=draw(entity,record("outline").style);
  const wire=draw(entity,record("wire").style);
  assert.deepEqual(solid.meshes,outline.meshes);
  assert.deepEqual(wire.stats,solid.stats);
  assert.deepEqual(wire.center,solid.center);
  assert.equal(wire.radius,solid.radius);
  assert.equal(wire.lines.vertexCount,outline.lines.vertexCount);
  assert.notDeepEqual([...wire.lines.vertexData.slice(3,6)],[...outline.lines.vertexData.slice(3,6)]);
  assert.equal(wire.lines.widths!.length,wire.lines.vertexCount/2);
  assert.ok(wire.lines.widths!.every(w=>w===2));
  assert.equal(wire.meshes.cylinder.transparent.count,2);
  assert.equal(wire.meshes.cone.transparent.count,1);
  const arrow=draw({arrows:entity.arrows},record("outline").style);
  const xs=arrow.lines.vertexData.filter((_,i)=>i%7===0);
  assert.equal(Math.min(...xs),1);
  assert.equal(Math.max(...xs),3.5);
  // The shaft's local Z axis points along the same X direction as the cone.
  const shaft=arrow.meshes.cylinder.opaque.vertexData;
  assert.equal(shaft[2],1);
  assert.equal(shaft[14],2);
});

test("indexed and direct triangles share the mesh wire path, retaining physical bounds and source stats",()=>{
  const model:SceneEntity={models:[{url:"model.glb",pose:{position:x}}]};
  const tri:SceneEntity={triangles:[{points:[origin,x,y,xy],indices:[0,1,2,2,1,3]}]};
  for(const item of [model,tri]){
    const wire=draw(item,record("wire").style);
    const outline=draw(item,record("outline").style);
    assert.equal(wire.lines.vertexCount,10); // shared diagonal once
    assert.equal(outline.lines.vertexCount,10);
    assert.equal(wire.triangles.vertexCount,0);
    assert.equal(outline.triangles.vertexCount,6);
    assert.deepEqual(outline.stats,wire.stats);
    assert.deepEqual(wire.center,outline.center);
    assert.equal(wire.radius,outline.radius);
  }
  const wire=record("wire").style;
  const a=draw(model,wire), b=draw(tri,wire);
  assert.deepEqual(a.triangles.wireBounds,{minX:1,minY:0,minZ:0,maxX:2,maxY:0,maxZ:1});
  assert.deepEqual(mergeScenes([a,b])!.triangles.wireBounds,{minX:0,minY:0,minZ:0,maxX:2,maxY:1,maxZ:1});
  assert.equal(draw({triangles:[{points:[x,y,xy]}]},wire).lines.vertexCount,6);
});

test("line multipliers survive channel concatenation and missing, hidden or empty geometry produces no stale strokes",()=>{
  const line={lines:[{points:[origin,x,y]}]};
  const a=draw(line,record().style),b=draw(line,resolveSceneStyle({mode:"original"},"dark").forTopic());
  assert.equal(b.lines.widths,undefined);
  assert.deepEqual([...mergeScenes([b,a,b])!.lines.widths!],[1,1,2,2,1,1]);
  assert.equal(mergeScenes([]),null);
  const unavailable=parseSceneUpdate({entities:[{models:[{url:"missing.glb"}],triangles:[{points:[origin,x]}]}]},
    undefined,undefined,()=>null,record("wire").style);
  assert.equal(unavailable.stats.models,1);
  assert.equal(unavailable.triangles.vertexCount,0);
  assert.equal(unavailable.lines.vertexCount,0);
  const hidden=parseSceneUpdate({entities:[{models:[{url:"hidden.glb"}],cubes:[{}]}]},undefined,
    {triangles:false,cubes:false},()=>assert.fail("hidden mesh resolved"),record("wire").style);
  assert.equal(hidden.lines.vertexCount,0);
  assert.equal(hidden.meshes.cube.transparent.count,0);
  assert.equal(draw({}).lines.widths,undefined);
});

test("measured body, articulated parts, contact hulls, trails, rotors and highlights have distinct semantic roles",()=>{
  for(const type of ["quadruped","biped","wheel-leg","tracked","quad-flight","fixed-wing","usv","harbor-ais"]){
    const marine=type==="usv" || type==="harbor-ais";
    const flight=type==="quad-flight" || type==="fixed-wing";
    const source=marine || flight ? nav : robot;
    const row=(t:number)=>({ns:t*1e9,value:source(type,t)});
    const m=new RotorMotion();
    const shape=deviceShape(row(1),[row(.99)],"",m)!;
    const {style,roles}=record();
    draw(shape.entity,style);
    assert.ok(roles.has(marine?"vessel":flight?"drone":"robot"),type);
    assert.ok(roles.has("label"),type);
    assert.equal(shape.entity.deviceType,type);
    if (marine || flight) assert.ok(roles.has("joint"),type);
    else {
      assert.ok(roles.has("contact"),type);
      if(type!=="tracked") assert.ok(roles.has("joint"),type);
      if(type==="quadruped"){
        assert.ok(roles.has("support"));
        assert.ok(roles.has("path"));
      }
    }
    assert.ok(!roles.has("selected"));
    const highlighted=deviceShape(row(1),[],shape.picks[0].id,m)!;
    draw(highlighted.entity,style);
    assert.ok(roles.has("selected"),type);
    assert.deepEqual(highlighted.picks,shape.picks);
  }
});

test("contact, swing and highlights stay distinct across themes, and all labels respect the font scale",()=>{
  const value=robot("quadruped",1);
  const feet=(value.feet as Record<string,unknown>[]).map((f,i)=>({...f,contact:i%2===0}));
  const input=deviceShape({ns:1e9,value:{...value,feet}},[],"FL",new RotorMotion())!;
  const spheres=input.entity.spheres!;
  const foot=spheres.findIndex(s=>s.sceneRole==="foot");
  const contact=spheres.findIndex(s=>s.sceneRole==="contact");
  const selected=spheres.findIndex(s=>s.sceneRole==="selected");
  assert.ok(Math.min(foot,contact,selected)>=0);
  for(const mode of ["light","dark"] as const){
    const paint=resolveSceneStyle({roles:{label:{textScale:2}}},mode).forTopic();
    const scene=draw(input.entity,paint);
    const rgb=(i:number)=>[...scene.meshes.sphere.opaque.vertexData.slice(i*21+15,i*21+18)];
    assert.notDeepEqual(rgb(foot),rgb(contact));
    assert.notDeepEqual(rgb(foot),rgb(selected));
    assert.notDeepEqual(rgb(contact),rgb(selected));
    assert.equal(scene.texts.vertexData[9],30);
    assert.equal(scene.texts.vertexData[4*11+9],26);
  }
});

test("pose axes retain X red, Y green and Z blue in all presets",()=>{
  for(const preset of ["standard","mechanical","wireframe","contrast"] as const){
    for(const mode of ["light","dark"] as const){
      const paint=resolveSceneStyle({preset},mode).forTopic();
      const {vertexData}=draw({poses:[{pose:{position:origin}}]},paint).lines;
      for(let axis=0;axis<3;axis++) {
        const rgb=vertexData.slice(axis*14+3,axis*14+6);
        assert.equal(rgb.indexOf(Math.max(...rgb)),axis,preset+" "+mode);
      }
    }
  }
});

test("custom axes, path semantics and ROS marker rules keep the source RGB for export",()=>{
  const color={light:"#ff00ff",dark:"#00ffff"};
  const profile=resolveSceneStyle({
    mode:"custom",contrast:false,environment:{axisX:color},roles:{path:{color}},
    topics:{"/objects":{rules:[{field:"ns",value:"person",color}]}},
  },"dark");
  const axes=draw({poses:[{pose:{position:origin}}]},profile.forTopic());
  assert.deepEqual([...axes.lines.vertexData.slice(3,6)],[0,1,1]);
  const path=adaptPath({poses:[{pose:{position:origin}},{pose:{position:x}}]});
  assert.deepEqual([...draw(path,profile.forTopic()).lines.vertexData.slice(3,6)],[0,1,1]);
  const marker=adaptMarker({ns:"person",id:7,type:8,color:red,points:[origin,x]});
  const scene=draw(marker,profile.forTopic("/objects"));
  assert.equal(scene.markerTopic,"/objects");
  assert.deepEqual([...scene.markerPoints.slice(3,6)],[0,1,1]);
  assert.deepEqual([...scene.markerSource!.slice(3,6)],[1,0,0]);
  assert.equal(draw(marker,profile.forTopic("/other")).markerSource,undefined);
});
