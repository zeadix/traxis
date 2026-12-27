import {savedFile,deleteSavedFile} from "./localStore";
import {dropMeshes} from "./rigidMesh";
import {buildBuiltin} from "./builtins";
import {parseSceneUpdate} from "../scene/parse";
import type {SceneEntity} from "../scene/parse";
import type {GltfMesh} from "../scene/gltf";
import {rgb,type ScenePaint} from "../scene/appearance";
import {sceneAppearance} from "../scene/skinEnvironment";
import type {ModelBinding,ModelSpec,Triple} from "./types";

// Session-only by default. Layouts refer only to the digest, including for saved files.
const library=new Map<string,{spec:ModelSpec;mesh:GltfMesh}>();
const pending=new Map<string,Promise<ModelSpec>>();
const changes=new Set<()=>void>();
export function watchLocal(cb:()=>void){changes.add(cb);return ()=>{changes.delete(cb);};}
export const localModels=()=>Array.from(library.values(),x=>x.spec);
export const localMesh=(id:string)=>library.get(id)?.mesh;
const restores = new Map<string,Promise<ModelSpec|undefined>>();
export function restoreLocal(id:string):Promise<ModelSpec|undefined>{
  const prior=library.get(id);
  if(prior)return Promise.resolve(prior.spec);
  const running=restores.get(id);
  if(running)return running;
  const job=savedFile(id).then(file=>file && importLocal(file,id)).finally(()=>restores.delete(id));
  restores.set(id,job);
  return job;
}
export async function forgetLocal(id:string,saved:boolean){
  if(saved)await deleteSavedFile(id);
  // A pending decoder must finish before removing the in-memory model.
  await restores.get(id)?.catch(()=>{});
  await pending.get(id)?.catch(()=>{});
  dropMeshes(id);
  if(library.delete(id))changes.forEach(fn=>fn());
}
function decode(data:ArrayBuffer){
  return new Promise<GltfMesh>((resolve,reject)=>{
    const worker=new Worker(new URL("./glb.worker.ts",import.meta.url),{type:"module"});
    const finish=()=>{worker.terminate();clearTimeout(timeout);};
    const timeout=setTimeout(()=>{finish();reject(Error("timeout"));},30000);
    worker.onerror=worker.onmessageerror=()=>{finish();reject(Error("GLB"));};
    worker.onmessage=({data:mesh})=>{finish();if(mesh)resolve(mesh);else reject(Error("GLB"));};
    try{worker.postMessage(data,[data]);}catch(error){finish();reject(error);}
  });
}
export async function importLocal(file:File,expected?:string):Promise<ModelSpec>{
  if(!/\.glb$/i.test(file.name)||!file.size||file.size>32*1024*1024)throw Error("GLB");
  const data=await file.arrayBuffer();
  const id=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),n=>n.toString(16).padStart(2,"0")).join("");
  if(expected && expected!==id)throw Error("GLB digest mismatch");
  const prior=library.get(id);
  if(prior)return prior.spec;
  const job=pending.get(id);
  if(job)return job;
  const promise=decode(data).then(mesh=>{
    // Centre the base at the mounting point and use metres in ROS coordinates.
    const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
    const p=mesh.positions;
    const cost=(m:GltfMesh)=>m.positions.byteLength+m.indices.byteLength+
      (m.normals?.byteLength??0)+(m.colors?.byteLength??0);
    let budget=cost(mesh);
    for(const row of library.values())budget+=cost(row.mesh);
    if(mesh.triangleCount>120000 || budget>96*1024*1024)throw Error("GLB budget");
    for(let i=0;i<p.length;i+=3){
      const y=p[i+1];p[i+1]=-p[i+2];p[i+2]=y;
      if(mesh.normals){
        const n=mesh.normals,ny=n[i+1];n[i+1]=-n[i+2];n[i+2]=ny;
      }
      for(let a=0;a<3;a++){
        min[a]=Math.min(min[a],p[i+a]);max[a]=Math.max(max[a],p[i+a]);
      }
    }
    const size=max.map((n,a)=>Math.max(.0001,n-min[a])) as Triple;
    if(size.some(x=>x>1e5))throw Error("GLB bounds");
    for(let i=0;i<p.length;i++)p[i]-=i%3===2?min[2]:(min[i%3]+max[i%3])/2;
    mesh.zUp=true;
    const spec:ModelSpec={id,name:file.name,zh:file.name,shape:"local",category:"local",size,bytes:file.size};
    library.set(id,{spec,mesh});
    changes.forEach(fn=>fn());
    return spec;
  }).finally(()=>pending.delete(id));
  pending.set(id,promise);
  return promise;
}
export function localEntity(spec:ModelSpec,size:Triple):SceneEntity{
  const [x,y,z]=size.map((s,i)=>s/spec.size[i]);
  return {models:[{scale:{x,y,z}}]};
}
export function modelPaint(paint:ScenePaint,spec:ModelSpec,b:ModelBinding,shadow?:SceneEntity):ScenePaint{
  const color=b.color && spec.shape==="local"?rgb(b.color):undefined;
  return {...paint,paint(role,raw,e){
    const v=paint.paint(role,raw,e);
    if(shadow && e===shadow)return {...v,...raw,surface:"solid"};
    return {...v,...color,a:v.a*(b.opacity??1),surface:b.style??v.surface};
  }};
}
export function previewModel(spec:ModelSpec,binding?:ModelBinding){
  const size=binding?.size??spec.size;
  const entity=spec.shape==="local"?localEntity(spec,size):buildBuiltin({...spec,size,color:binding?.color??spec.color});
  const paint=sceneAppearance({}).forTopic();
  return parseSceneUpdate({entities:[entity]},undefined,undefined,()=>localMesh(spec.id),binding?modelPaint(paint,spec,binding):paint);
}
