import {defaultModel, type ModelBinding, type Triple} from "./types.ts";
import type {UrdfJoint} from "../ros/urdf";
import {obj, valid} from "../robot/robotData.ts";

const label=(x:unknown)=>typeof x==="string" && x.length<=512 && x.trim()?x.trim():undefined;
function triple(v:unknown,positive=false):Triple|undefined{
  if(Array.isArray(v)&&v.length===3 && v.every(n=>valid(n)&&Math.abs(n)<=100000&&(!positive||n>0)))return v as Triple;
}

/** The layout is untrusted. Never resolve paths, URLs or code from a model preference. */
export function readBindings(value:unknown):ModelBinding[]{
  const out=[defaultModel],seen=new Set<string>(),slots=new Set<string>();
  if(!Array.isArray(value))return out;
  for(const raw of value.slice(0,32)){
    const r=obj(raw),id=label(r.id);
    if(!id || seen.has(id) || typeof r.target!=="string" || typeof r.source!=="string" ||
        !["primary","entity","extra"].includes(r.target) ||
        !["auto","recording","builtin","pack","local","off"].includes(r.source))continue;
    const target=r.target as ModelBinding["target"],source=r.source as ModelBinding["source"];
    if((target==="primary")!==(id==="primary"))continue;
    const topic=label(r.topic),entity=label(r.entity),slot=valid(r.slot)&&Number.isSafeInteger(r.slot)&&r.slot>=0?r.slot:0;
    if(target!=="primary" && out.length>=32)continue;
    if(target==="entity"){
      if(r.slot!==undefined && r.slot!==slot)continue;
      const key=JSON.stringify([topic,entity,slot]);
      if(!topic||!entity||slots.has(key))continue;
      slots.add(key);
    }
    seen.add(id);
    const jointMap=Object.fromEntries(Object.entries(obj(r.jointMap)).slice(0,128).filter(([k,v])=>label(k)&&label(v))) as Record<string,string>;
    const next:ModelBinding={
      id,target,source,topic,entity,slot,model:label(r.model),pack:label(r.pack),version:label(r.version),
      frame:label(r.frame),poseTopic:label(r.poseTopic),jointTopic:label(r.jointTopic),jointMap,
      size:triple(r.size,true),offset:triple(r.offset),rotation:triple(r.rotation),staticPose:r.staticPose===true,
      color:typeof r.color==="string"&&/^#[0-9a-f]{6}$/i.test(r.color)?r.color:undefined,
      opacity:valid(r.opacity)?Math.max(0,Math.min(1,r.opacity)):1,shadow:r.shadow===true,
      style:r.style==="wire"?"wire":"solid"
    };
    if(target==="primary")out[0]=next;
    else out.push(next);
  }
  return out;
}

export function mapAngles(binding:ModelBinding,shape:string,names:string[],values:Map<string,number>,joints?:UrdfJoint[]){
  const angles:Record<string,number>={};
  if(binding.staticPose)return angles;
  const articulated=["arm","humanoid","quadruped"].includes(shape);
  const mapped=new Set<string>();
  for(const name of names){
    const alias=binding.jointMap?.[name]||name;
    const q=values.get(alias);
    if(!valid(q)){
      if(articulated || binding.jointMap?.[name])return;
      continue;
    }
    if(mapped.has(alias))return;
    mapped.add(alias);
    angles[name]=q;
  }
  if(joints?.length && articulated){
    const movable=joints.filter(j=>j.type!=="fixed"&&!j.mimic);
    const selected=movable.filter(j=>mapped.has(j.name));
    if(selected.length!==names.length || selected.some(j=>!["revolute","continuous"].includes(j.type)))return;
    // A serial arm needs one ordered chain, not two branches with the same joint count.
    const parents=new Map(joints.map(j=>[j.child,j]));
    const parentJoint=(j:UrdfJoint)=>{
      let p=parents.get(j.parent);
      for(let n=0;p && p.type==="fixed" && n<joints.length;n++)p=parents.get(p.parent);
      return p?.name;
    };
    const expected=names.map(n=>binding.jointMap?.[n]||n);
    const edges=selected.map(j=>[j.name,parentJoint(j)] as const);
    const parent=new Map(edges);
    if(shape==="arm" && (parent.get(expected[0])||expected.slice(1).some((n,i)=>parent.get(n)!==expected[i])))return;
    if(shape==="quadruped" && expected.some((n,i)=>i%2===1 && parent.get(n)!==expected[i-1]))return;
    if(shape==="humanoid" && [3,4,6,7,9,10,12,13].some(i=>parent.get(expected[i])!==expected[i-1]))return;
  }
  return angles;
}
