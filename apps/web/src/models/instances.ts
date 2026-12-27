import {placeMesh,cachedMesh,dropMeshes} from "./rigidMesh";
import {demoMount,demoAngles} from "./demoMotion";
import type { DataSource } from "../datasource";
import type { Channel } from "../review";
import type { Robot } from "../robot/useRobot";
import { read } from "../pro/read";
import { identity, compose, rigid } from "../robot/kinematics";
import { pose, obj, vec, jointValues, valid, quaternion } from "../robot/robotData";
import { rpyToQuat } from "../ros/urdf";
import type { DeviceShape, DeviceSample } from "../scene/device";
import { parseSceneUpdate, type SceneEntity, type ParsedScene, type FrameXform } from "../scene/parse";
import type { ScenePaint } from "../scene/appearance";
import { installedModels, subscribeModels } from "../extensions/modelPacks";
import { buildBuiltin, builtins, jointNames } from "./builtins";
import { modelPaint, localEntity, localMesh, localModels, watchLocal, restoreLocal } from "./assets";
import { mapAngles } from "./bindings";
import type { ModelBinding, ModelSpec, Triple } from "./types";

// Rehydrate only the requested assets. Serialize reads so a layout cannot
// start dozens of 32 MiB transfers and workers concurrently.
let restoring = Promise.resolve();
export function restoreBound(bindings:ModelBinding[]){
  let disposed=false;
  for(const binding of bindings){
    const id=binding.model;
    if(binding.source!=="local" || !id || !/^[a-f0-9]{64}$/.test(id) || localMesh(id))continue;
    restoring=restoring.then(async()=>{
      if(!disposed)await restoreLocal(id);
    }).catch(()=>{}); // Missing or invalid data retains the recorded fallback and warning.
  }
  return ()=>{disposed=true;};
}

let activePanels=0;
export function subscribeAssets(fn:()=>void){
  const a=subscribeModels(fn),b=watchLocal(fn);
  activePanels++;
  return ()=>{a();b();if(--activePanels===0)dropMeshes();};
}

export function resolveSpec(b:ModelBinding){
  switch (b.source){
    case "local":return localModels().find(s=>s.id===b.model);
    case "pack":return installedModels().find(s=>s.pack===b.pack && s.version===b.version && s.id===b.model);
    case "builtin":return builtins.find(s=>s.id===b.model);
  }
}

type Options={
  ds:DataSource; channels:Channel[]; time:number; robot:Robot; fixed:string; tf:Map<string,FrameXform>;
  bindings:ModelBinding[]; distance:number; paint:ScenePaint; standalonePose?:string;
};
const base:Triple=[0,0,0];
const radians=(a:Triple)=>a.map(n=>n*Math.PI/180) as Triple;
function footprint(size:Triple):SceneEntity{
  const points=[{x:0,y:0,z:.002}];
  const indices:number[]=[];
  for(let i=0;i<24;i++){
    points.push({x:size[0]*.58*Math.cos(i*Math.PI/12),y:size[1]*.57*Math.sin(i*Math.PI/12),z:.002});
    indices.push(0,i+1,(i+1)%24+1);
  }
  return {triangles:[{points,indices,colors:points.map((_,i)=>({r:.05,g:.07,b:.1,a:i?0:.46}))}]};
}

// Shared for the same spec across panels and frames. Only cache neutral, rigid bodies.
const geometry=new WeakMap<ModelSpec,Map<boolean,SceneEntity>>();
function body(spec:ModelSpec,size:Triple,angles:Record<string,number>,far:boolean){
  if(spec.shape==="local")return localEntity(spec,size);
  if(Object.keys(angles).length || size.some((n,i)=>n!==spec.size[i]))return buildBuiltin({...spec,size},angles,far);
  let pool=geometry.get(spec);
  if(!pool){pool=new Map();geometry.set(spec,pool);}
  if(!pool.has(far))pool.set(far,buildBuiltin(spec,{},far));
  return pool.get(far)!;
}

function devicePose(shape:DeviceShape,transform:FrameXform,sample:DeviceSample) {
  if(shape.mode==="attitude" && !shape.rpy)return;
  const value=sample.value;
  // The device transform includes the illustrative zoom. Its translation
  // already removes the old model's base pivot. Do not apply that twice.
  if(shape.mode==="road" || value.deviceType==="omni" || shape.rpy)return transform;
  const mount=demoMount(value);
  if(mount)return mount;
  const bp=pose(obj(value.base_pose));
  if(bp.p && bp.q){const [x,y,z,w]=bp.q;return rigid(bp.p,{x,y,z,w});}
  return;
}

/** Per-frame overrides only. A missing dependency keeps the recorded geometry;
 * an explicitly hidden body returns null. Never alter the source or its shared robot state. */
export function createFrame({ds,channels,time,robot,fixed,tf,bindings,distance,paint,standalonePose}:Options){
  const primary=bindings[0];
  const problems=new Set<string>();
  const extras:ParsedScene[]=[];
  const slots=bindings.filter(b=>b.target==="entity" && !["auto","recording"].includes(b.source));
  const found=new Set<string>();
  function resolve(frame:string){
    if(frame && frame===(fixed || robot.model?.root))return identity;
    const transform=tf.get(frame);
    if(transform?.m.length===9 && transform.t.length===3 && transform.m.every(Number.isFinite) &&
        transform.t.every(Number.isFinite))return transform;
  }
  function sampleAt(topic:string){
    const channel=channels.find(c=>c.topic===topic);
    if(!channel)return;
    const hit=read(ds,channel,time);
    return hit && time-hit.ns<=2e9 ? hit.value:undefined;
  }
  function mount(b:ModelBinding,fallback?:FrameXform){
    if(b.poseTopic){
      const p=pose(obj(sampleAt(b.poseTopic)));
      if(!p.p || !p.q || !p.frame)return;
      // The only safe implicit basis is the scene's own standalone pose.
      // Never silently combine an unrelated pose frame with a cloud or map.
      const parent=resolve(p.frame) ?? (!fixed && b.poseTopic===standalonePose?identity:undefined);
      if(!parent)return;
      const [x,y,z,w]=p.q;
      return compose(parent,rigid(p.p,{x,y,z,w}));
    }
    if(b.frame)return resolve(b.frame);
    return fallback;
  }
  function render(b:ModelBinding,fallback?:FrameXform,sample?:DeviceSample,rotors?:number[]):ParsedScene|null|undefined{
    if(b.source==="off")return null;
    if(b.source==="auto"||b.source==="recording")return;
    const spec=resolveSpec(b);
    if(!spec){problems.add(b.source==="pack"?"missingPack":b.source==="local"?"missingLocal":"missingEntity");return;}
    const frame=mount(b,fallback);
    if(!frame){problems.add("missingPose");return;}
    const names=jointNames(spec.shape);
    let values=new Map<string,number>();
    if(b.jointTopic && !b.staticPose){
      const v=obj(sampleAt(b.jointTopic));
      for(const [name,j] of jointValues({name:v.name??v.joint_names,position:obj(v.actual).positions??v.position})){
        if(valid(j.position))values.set(name,j.position);
      }
      if(!names.some(name=>values.has(b.jointMap?.[name]||name))){problems.add("missingJoints");return;}
    }else if(sample){
      const v=sample.value;
      values=demoAngles(spec.shape,v);
      if(rotors?.length===4 && spec.shape==="quad" && v.deviceType==="quad-flight"){
        rotors.forEach((angle,i)=>values.set("rotor_"+(i+1)+"_joint",angle));
      }else if(rotors?.length===1 && (spec.shape==="plane" && v.deviceType==="fixed-wing" ||
          spec.shape==="boat" && v.deviceType==="harbor-ais"))values.set("propeller_joint",rotors[0]);
      if(valid(v.tire_rad))values.set("steering_joint",v.tire_rad);
      if(Array.isArray(v.wheel_rad)){
        const wheels=names.filter(n=>n.includes("wheel_joint"));
        if(wheels.length===v.wheel_rad.length)v.wheel_rad.forEach((q,i)=>{if(valid(q))values.set(wheels[i],q);});
      }
    }else if(b.target==="primary")values=robot.positions;
    const angles=mapAngles(b,spec.shape,names,values,b.target==="primary"&&!b.jointTopic?robot.model?.joints:undefined);
    if(!angles){problems.add("missingJoints");return;}
    if(b.staticPose)problems.add("staticPose");
    const place=compose(frame,rigid(b.offset??base,rpyToQuat(radians(b.rotation??base))));
    const size=b.size??spec.size;
    const far=distance>Math.max(...size)*40*Math.hypot(...frame.m.slice(0,3));
    const entity=body(b.color && spec.shape!=="local"?{...spec,color:b.color}:spec,size,angles,far);
    const shadow=b.shadow?footprint(size):undefined;
    const style=modelPaint(paint,spec,b,shadow);
    const list:SceneEntity[]=[{...entity,frame_id:"__model"}];
    if(shadow){shadow.frame_id="__model";list.push(shadow);}
    if(spec.shape==="local"){
      const mesh=cachedMesh(b,paint,()=>parseSceneUpdate({entities:list},undefined,undefined,()=>localMesh(spec.id),style));
      return placeMesh(mesh,place);
    }
    return parseSceneUpdate({entities:list},()=>place,undefined,()=>localMesh(spec.id),style);
  }
  function mapEntity(topic:string,entity:SceneEntity){
    if(!entity.models?.length)return entity;
    let changed=false;
    const models=entity.models.filter((m,index)=>{
      const b=slots.find(b=>b.topic===topic && b.entity===entity.id && b.slot===index);
      if(!b)return true;
      found.add(b.id);
      const source=entity.frame_id,frame=source?resolve(source):identity;
      const p=m.pose?.position?vec(m.pose.position):base;
      const q=m.pose?.orientation?quaternion(m.pose.orientation):[0,0,0,1];
      const world=frame && p && q ? compose(frame,rigid(p,{x:q[0],y:q[1],z:q[2],w:q[3]})):undefined;
      const replacement=render(b,world);
      if(replacement===undefined)return true;
      changed=true;
      if(replacement)extras.push(replacement);
      return false;
    });
    return changed?{...entity,models}:entity;
  }
  function replace(shape:DeviceShape,xform:FrameXform,sample:DeviceSample){
    // In recorded-only mode preserve measured scene layers but omit the
    // generated demonstration body even when the original sample has a pose.
    if(primary.source==="recording"){problems.add("missingEntity");return null;}
    return render(primary,devicePose(shape,xform,sample),sample,shape.rotorPhase);
  }
  function finish(device:boolean){
    let hideBody=false;
    if(!device){
      const root=robot.model?.root;
      const inherited=root?(fixed?resolve(root):identity):identity;
      const result=render(primary,inherited);
      hideBody=result!==undefined;
      if(result)extras.push(result);
    }
    for(const b of bindings)if(b.target==="extra"){
      const result=render(b);
      if(result)extras.push(result);
    }
    if(slots.some(b=>!found.has(b.id)))problems.add("missingEntity");
    return {hideBody,warning:[...problems].join(",")};
  }
  return {replace,mapEntity:slots.length?mapEntity:undefined,finish,extras};
}
