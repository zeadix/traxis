import {test} from "node:test";
import assert from "node:assert/strict";
import {mapAngles,readBindings} from "../models/bindings.ts";
import {placeMesh,cachedMesh,dropMeshes} from "../models/rigidMesh.ts";
import {resolveSceneStyle} from "./appearance.ts";
import {parseGlb} from "./glbParser.ts";
import {modelKey} from "./gltf.ts";
import {parseSceneUpdate} from "./parse.ts";
import type {UrdfJoint} from "../ros/urdf";

test("untrusted layouts keep only valid model fields and one override per entity slot",()=>{
  const model={id:"x",source:"pack",pack:"rover",version:"1.0.1",model:"a",target:"entity",topic:"/thing",entity:"car",url:"private",size:[-1,2,3]};
  const rows=readBindings([null,[],model,{...model,id:"duplicate"},{...model,id:"y",slot:1}]);
  assert.equal(rows[0].source,"auto");
  assert.deepEqual(rows.map(r=>r.id),["primary","x","y"]);
  assert.equal(rows[1].size,undefined);
  assert.equal(rows[1].version,"1.0.1");
  assert.equal("url" in rows[1],false);
  assert.equal(readBindings({})[0].target,"primary");
  assert.equal(readBindings([{...model,target:["entity"]},{...model,source:["pack"]}]).length,1);
});

test("named joint remap requires complete, unambiguous feedback and compatible kinematics",()=>{
  const [b]=readBindings([{id:"primary",target:"primary",source:"builtin",model:"arm",jointMap:{a:"j1",b:"j2"}}]);
  const angles=new Map([["j1",1],["j2",2]]);
  const names=["a","b"];
  const joints=[{type:"revolute",name:"j1",parent:"base",child:"link"},{type:"continuous",name:"j2",parent:"link",child:"tip"}] as UrdfJoint[];
  assert.deepEqual(mapAngles(b,"arm",names,angles,joints),{a:1,b:2});
  assert.equal(mapAngles(b,"arm",names,angles,[joints[0],{...joints[1],parent:"base"}]),undefined);
  assert.equal(mapAngles(b,"arm",names,new Map([["j1",1]])),undefined);
  assert.equal(mapAngles({...b,jointMap:{a:"j1",b:"j1"}},"arm",names,angles),undefined);
  assert.deepEqual(mapAngles({...b,staticPose:true},"arm",names,new Map()),{});
});

function glb(cyclic=false, normals=false){
  const json={
    asset:{version:"2.0"},buffers:[{byteLength:40}],
    bufferViews:[{buffer:0,byteLength:40}],
    accessors:[{bufferView:0,componentType:5126,byteOffset:4,count:3,type:"VEC3"}],
    meshes:[{primitives:[0,1].map(material=>({attributes:{POSITION:0,...(normals?{NORMAL:0}:{})},material}))}],
    materials:[{pbrMetallicRoughness:{baseColorFactor:[1,0,0,1]}},{alphaMode:"BLEND",pbrMetallicRoughness:{baseColorFactor:[0,1,0,.5]}}],
    scenes:[{nodes:[0]}],nodes:[{mesh:0,translation:[10,0,0],children:[1]},{mesh:0,scale:[2,1,1],children:cyclic?[0]:[]},{mesh:0}],
  };
  const data=Buffer.from(JSON.stringify(json));
  const padded=(data.length+3)&~3;
  const buffer=Buffer.alloc(12+8+padded+8+40,32);
  [0x46546c67,2,buffer.length,padded,0x4e4f534a].forEach((v,i)=>buffer.writeUInt32LE(v,i*4));
  data.copy(buffer,20);
  buffer.writeUInt32LE(40,20+padded);buffer.writeUInt32LE(0x004e4942,24+padded);
  [0,0,0,1,0,0,0,1,0].forEach((v,i)=>buffer.writeFloatLE(v,32+padded+i*4));
  return buffer;
}

test("GLB supports nested node transforms, repeated primitives, material ranges, offsets and bounded invalid input",()=>{
  const bytes=glb(),mesh=parseGlb(bytes);
  assert.ok(mesh);
  assert.equal(mesh.triangleCount,4);
  assert.equal(mesh.positions[3],11);
  assert.equal(mesh.positions[21],12);
  const scene=parseSceneUpdate({entities:[{models:[{}]}]},undefined,undefined,()=>mesh);
  assert.equal(scene.triangles.vertexCount,12);
  assert.equal(scene.triangles.transparentCount,6);
  assert.equal(parseGlb(bytes.subarray(0,-1)),null);
  assert.equal(parseGlb(glb(true)),null);
});

test("interior GLB changes do not share a cached mesh, even with identical headers and trailers",()=>{
  const a=glb(), b=Buffer.from(a);
  b[b.length-18]^=1;
  assert.notEqual(modelKey({data:a}),modelKey({data:b}));
  assert.equal(modelKey({data:a}),modelKey({data:Array.from(a)}));
  assert.notEqual(modelKey({data:a.toString("base64")}),modelKey({data:b.toString("base64")}));
});

test("moving a cached GLB preserves the original mesh, material and wire bounds",()=>{
  const mesh=parseGlb(glb())!;
  const [binding]=readBindings([{id:"primary",target:"primary",source:"local",model:"a"}]);
  const matrix={m:Float32Array.of(0,-1,0,1,0,0,0,0,1),t:[1,2,3] as [number,number,number]};
  for(const surface of ["wire","solid"] as const){
    const paint=resolveSceneStyle({roles:{mesh:{surface}}},"dark").forTopic();
    const entities=[{models:[{}],frame_id:"base"}];
    const build=()=>parseSceneUpdate({entities},undefined,undefined,()=>mesh,paint);
    const scene=cachedMesh(binding,paint,build);
    const moved=placeMesh(scene,matrix);
    const expected=parseSceneUpdate({entities},()=>matrix,undefined,()=>mesh,paint);
    assert.deepEqual(moved.triangles,expected.triangles);
    assert.deepEqual(moved.lines,expected.lines);
    assert.deepEqual(moved.center,expected.center);
    assert.deepEqual(moved.radius,expected.radius);
    assert.equal(cachedMesh(binding,paint,build),scene);
    assert.deepEqual(scene,build());
    dropMeshes("a");
    assert.notEqual(cachedMesh(binding,paint,build),scene);
    dropMeshes();
  }
});
test("GLB node normals are transformed without applying translation",()=>{
  const mesh=parseGlb(glb(false,true));
  assert.ok(mesh?.normals);
  assert.deepEqual(Array.from(mesh.normals.slice(3,6)),[1,0,0]);
  assert.deepEqual(Array.from(mesh.normals.slice(6,9)),[0,1,0]);
  const plain=parseSceneUpdate({entities:[{models:[{}]}]},undefined,undefined,()=>mesh);
  assert.ok(plain.triangles.vertexData.some(Number.isFinite));
  const explicit=parseSceneUpdate({entities:[{models:[{color:{r:1,g:0,b:0,a:1}}]}]},undefined,undefined,()=>mesh);
  assert.equal(explicit.triangles.vertexData[10],1);
});

function colorMesh({mode,normalized=true,invalid=false}:{mode?:string;normalized?:boolean;invalid?:boolean}={}){
  const json=Buffer.from(JSON.stringify({
    asset:{version:"2.0"},buffers:[{byteLength:48}],bufferViews:[{buffer:0,byteLength:48}],
    accessors:[
      {bufferView:0,count:3,type:"VEC3",componentType:5126},
      {bufferView:0,count:3,type:"VEC4",componentType:5121,normalized,byteOffset:36},
    ],
    meshes:[{primitives:[{attributes:{POSITION:0,NORMAL:0,COLOR_0:1},material:0},
      {attributes:{POSITION:0},material:1}]}],
    materials:[{alphaMode:mode,pbrMetallicRoughness:{baseColorFactor:[1,.5,.25,.75]},
      extensions:{KHR_materials_unlit:{}}},{alphaMode:"MASK",pbrMetallicRoughness:{baseColorFactor:[0,1,0,.1]}}],
    nodes:[{mesh:0,scale:[-1,2,1],rotation:invalid?[0,0,0,0]:[0,0,0,1]}],scenes:[{nodes:[0]}],
  }));
  const len=(json.length+3)&~3;
  const buf=Buffer.alloc(28+len+48,32);
  [0x46546c67,2,buf.length,len,0x4e4f534a].forEach((n,i)=>buf.writeUInt32LE(n,i*4));
  json.copy(buf,20);buf.writeUInt32LE(48,len+20);buf.writeUInt32LE(0x004e4942,len+24);
  [1,0,0,0,1,0,0,0,1].forEach((n,i)=>buf.writeFloatLE(n,len+28+i*4));
  buf.set([255,0,0,0,0,255,0,255,0,0,255,128],len+64);
  return buf;
}

test("mirrored GLB honors unlit vertex factors and opacity modes, respecting explicit override",()=>{
  const mesh=parseGlb(colorMesh())!;
  assert.deepEqual([...mesh.indices],[0,2,1,3,5,4]);
  assert.deepEqual([...mesh.colors!.subarray(0,12)],[1,0,0,1,0,.5,0,1,0,0,.25,1]);
  const original=parseSceneUpdate({entities:[{models:[{}]}]},undefined,undefined,()=>mesh);
  assert.equal(original.triangles.vertexCount,3,"fully masked material excluded");
  assert.deepEqual([...original.triangles.vertexData.slice(3,7)],[1,0,0,1]);
  assert.equal(original.triangles.transparentCount,0);
  const override=parseSceneUpdate({entities:[{models:[{color:{r:.5,g:.25,b:1,a:1}}]}]},undefined,undefined,()=>mesh);
  assert.deepEqual([...override.triangles.vertexData.slice(3,7)],[.5,.25,1,1]);
  const blend=parseGlb(colorMesh({mode:"BLEND"}))!;
  assert.ok(Math.abs(blend.colors![11]-.75*128/255)<1e-6);
  assert.equal(parseGlb(colorMesh({normalized:false})),null);
  assert.equal(parseGlb(colorMesh({invalid:true})),null);
});

test("GLB expands nested static instances, mirrors strips and fans and rejects unsafe counts", () => {
  const make = (mode:number, count=2) => {
    const words = [0,0,0, 1,0,0, 0,1,0, 1,1,0, 2,0,0, 4,0,0, 1,1,1, -1,1,1];
    const model = {
      asset:{version:"2.0"}, buffers:[{byteLength:words.length*4}],
      bufferViews:[{buffer:0,byteLength:words.length*4}],
      accessors:[0,48,72].map((byteOffset,i)=>({bufferView:0,componentType:5126,byteOffset,
        count:i===0?4:i===1?count:2,type:"VEC3"})),
      meshes:[{primitives:[{mode,attributes:{POSITION:0}}]}],
      nodes:[{translation:[10,0,0],children:[1]},{mesh:0,extensions:{
        EXT_mesh_gpu_instancing:{attributes:{TRANSLATION:1,SCALE:2}}}}],
    };
    const json = Buffer.from(JSON.stringify(model));
    const n = (json.length+3)&~3;
    const b = Buffer.alloc(28+n+words.length*4,32);
    [0x46546c67,2,b.length,n,0x4e4f534a].forEach((v,i)=>b.writeUInt32LE(v,i*4));
    json.copy(b,20);
    b.writeUInt32LE(words.length*4,20+n); b.writeUInt32LE(0x004e4942,24+n);
    words.forEach((v,i)=>b.writeFloatLE(v,28+n+4*i));
    return parseGlb(b);
  };
  const strip=make(5)!;
  assert.equal(strip.triangleCount,4);
  assert.deepEqual([...strip.indices],[0,1,2,2,1,3,4,6,5,6,7,5]);
  assert.deepEqual([strip.positions[0],strip.positions[3],strip.positions[12],strip.positions[15]],[12,13,14,13]);
  assert.deepEqual([...make(6)!.indices],[0,1,2,0,2,3,4,6,5,4,7,6]);
  for(const count of [0,1,4097]) assert.equal(make(5,count),null);
  assert.equal(make(1),null);
});
