import type {Policies} from "./cameraPolicy";
import type {RecorderTopic} from "./recorderBudget";

export interface RecorderPreset {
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
      result.push({name,source,selected,types,cameras,duration,size,reserve});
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
