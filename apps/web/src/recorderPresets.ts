import type {Policies} from "./cameraPolicy";
import type {RecorderTopic} from "./recorderBudget";

export interface ServicePolicy {
  id:string;
  dynamic:boolean;
  resumeFree:number;
  minFree:number;
  archive:boolean;
  keepSegments:number;
  keepArchives:number;
  compression:"none"|"zstd";
  qos:"auto"|"reliable"|"best-effort";
  depth:number;
  topicQos:Record<string,{reliability:"reliable"|"best-effort";durability:"transient-local"|"volatile";depth:number}>;
}

// Treat both local storage and a device's JSON as untrusted. Never persist
// arbitrary service options, paths or credentials alongside a preset.
export function validService(p:ServicePolicy|undefined):p is ServicePolicy{
  if(!p||typeof p!=="object"||Object.keys(p).length!==11||
    typeof p.id!=="string"||!/^[a-f0-9]{64}$/.test(p.id)||
    typeof p.dynamic!=="boolean"||typeof p.archive!=="boolean"||
    ![p.resumeFree,p.minFree,p.keepSegments,p.keepArchives,p.depth].every(x=>Number.isSafeInteger(x)&&x>=0)||
    (!p.archive&&p.keepArchives>0)||p.depth<1||
    !["none","zstd"].includes(p.compression)||!["auto","reliable","best-effort"].includes(p.qos)||
    !p.topicQos||typeof p.topicQos!=="object"||Array.isArray(p.topicQos))return false;
  const entries=Object.entries(p.topicQos);
  return entries.length<=4096&&entries.every(([name,r])=>name.startsWith("/")&&r&&
    Object.keys(r).length===3&&["reliable","best-effort"].includes(r.reliability)&&
    ["transient-local","volatile"].includes(r.durability)&&Number.isSafeInteger(r.depth)&&r.depth>0);
}

export interface RecorderPreset {
  servicePolicy?:ServicePolicy;
  name:string;
  source:string;
  selected:string[];
  types:Record<string,string>;
  cameras:Policies;
  duration:number;
  size:number;
  reserve:number;
}

export function validLimits(duration:number,size:number,reserve:number){
  return Number.isSafeInteger(duration)&&duration>0&&duration<=2**50&&
    Number.isSafeInteger(size)&&size>0&&size<=2**30&&
    Number.isSafeInteger(reserve)&&reserve>=0&&reserve<=2**30;
}

export function parsePresets(raw:string):RecorderPreset[]{
  try{
    const parsed:unknown=JSON.parse(raw);
    if(!Array.isArray(parsed))return [];
    const result:RecorderPreset[]=[];
    for(const p of parsed.slice(0,64)){
      if(!p||typeof p.name!=="string"||!p.name.trim()||p.name.length>80||
        result.some(old=>old.name===p.name)||typeof p.source!=="string"||
        !validLimits(p.duration,p.size,p.reserve)||!Array.isArray(p.selected)||
        !p.selected.every((s:unknown)=>typeof s==="string")||
        !p.types||typeof p.types!=="object"||Array.isArray(p.types)||
        !Object.values(p.types).every(value=>typeof value==="string")||
        !p.cameras||typeof p.cameras!=="object"||Array.isArray(p.cameras)||
        !Object.values(p.cameras).every((v:any)=>v&&["jpeg","h264","hevc"].includes(v.codec)))continue;
      const {name,source,selected,types,cameras,duration,size,reserve}=p;
      if(p.servicePolicy!==undefined&&!validService(p.servicePolicy))continue;
      result.push({name,source,selected,types,cameras,duration,size,reserve,
        ...(p.servicePolicy?{servicePolicy:p.servicePolicy}:{})});
    }
    return result;
  }catch{return [];}
}

export function matchingPreset(p:RecorderPreset,source:string,topics:RecorderTopic[]){
  if(p.source!==source)return false;
  const required=new Set([...p.selected,...Object.keys(p.cameras)]);
  return [...required].every(name=>topics.some(t=>t.name===name && p.types[name]===t.type));
}

export const presetKey="traxis.recordingPresets";
export function savedPresets(){
  try{return parsePresets(localStorage.getItem(presetKey)??"[]");}
  catch{return [];}
}
