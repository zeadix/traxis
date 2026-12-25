import type {FrameXform,ParsedScene} from "../scene/parse";
import type {ModelBinding} from "./types";
import type {ScenePaint} from "../scene/appearance";

// GLB and its optional contact shadow have only triangle and line buffers.
// Keep the expanded mesh in mount coordinates. During playback only transform
// positions, without re-reading materials, resolving indices or tessellating edges.
export function placeMesh(scene:ParsedScene,{m,t}:FrameXform):ParsedScene{
  if(t.every(v=>v===0) && m.every((v,i)=>v===(i%4===0?1:0)))return scene;
  const bounds={minX:Infinity,minY:Infinity,minZ:Infinity,maxX:-Infinity,maxY:-Infinity,maxZ:-Infinity};
  function move(data:Float32Array){
    const out=data.slice();
    for(let i=0;i<data.length;i+=7){
      const a=data[i],b=data[i+1],c=data[i+2];
      const x=out[i]=m[0]*a+m[1]*b+m[2]*c+t[0];
      const y=out[i+1]=m[3]*a+m[4]*b+m[5]*c+t[1];
      const z=out[i+2]=m[6]*a+m[7]*b+m[8]*c+t[2];
      bounds.minX=Math.min(bounds.minX,x);bounds.maxX=Math.max(bounds.maxX,x);
      bounds.minY=Math.min(bounds.minY,y);bounds.maxY=Math.max(bounds.maxY,y);
      bounds.minZ=Math.min(bounds.minZ,z);bounds.maxZ=Math.max(bounds.maxZ,z);
    }
    return out;
  }
  const lines={...scene.lines,vertexData:move(scene.lines.vertexData)};
  const wireBounds=scene.triangles.wireBounds?{...bounds}:undefined;
  const triangles={...scene.triangles,wireBounds,vertexData:move(scene.triangles.vertexData)};
  const {minX,minY,minZ,maxX,maxY,maxZ}=bounds;
  if(!Number.isFinite(minX))return scene;
  return {...scene,lines,triangles,center:[(minX+maxX)/2,(minY+maxY)/2,(minZ+maxZ)/2],
    radius:Math.max(1,Math.hypot(maxX-minX,maxY-minY,maxZ-minZ)/2)};
}

// Both bindings and topic paints are immutable, stable for the lifetime of a
// panel preference. Limit memory even when replaying many distinct layouts.
const expanded=new Map<ModelBinding,{paint:ScenePaint;scene:ParsedScene;bytes:number}>();
export function dropMeshes(id?:string){
  for(const b of expanded.keys())if(!id || b.model===id)expanded.delete(b);
}
export function cachedMesh(binding:ModelBinding,paint:ScenePaint,build:()=>ParsedScene){
  const hit=expanded.get(binding);
  expanded.delete(binding);
  let entry=hit;
  if(!entry || entry.paint!==paint){
    const scene=build();
    const bytes=[scene.lines,scene.triangles].reduce((n,s)=>n+s.vertexData.byteLength+s.transparent.byteLength,0)
      +(scene.lines.widths?.byteLength??0);
    entry={paint,scene,bytes};
  }
  expanded.set(binding,entry);
  let bytes=0;
  for(const [i,[key,v]] of [...expanded].reverse().entries()){
    bytes+=v.bytes;
    if(i>=24 || bytes>48*1024*1024)expanded.delete(key);
  }
  return entry.scene;
}
