import type {PanelInstance, ChannelLike} from "../panels/registry";
import {candidates,validateProfile,type Profile} from "./mapping.ts";

export function resolve(win:PanelInstance,channels:ChannelLike[]) {
  const config=win.settings;
  const age=config?.driveAge;
  const maxAge=typeof age==="number" && Number.isFinite(age) && age>=0.01 && age<=600 ? age : 2;
  const available=channels.filter(c=>!["image","video","audio","pointcloud"].includes(c.kind??""));
  let profile:Profile|undefined, invalid=false;
  if(config?.driveProfile!=null){
    try {profile=validateProfile(config.driveProfile);}catch{invalid=true;}
  }
  const pin=config?.drivePin as Partial<ChannelLike>|undefined;
  const pinned=pin?available.filter(c=>c.topic===pin.topic&&c.encoding===pin.encoding&&(c.schemaName??"")===pin.schemaName):[];
  const matches=invalid || config?.unbound ? [] : pin ? (pinned.length===1?pinned:[]) : win.bindId!=null
    ? available.filter(c=>c.id===win.bindId) : candidates(available,profile);
  const selectedId=pin ? (pinned.length===1?pinned[0].id:null) : win.bindId;
  const missing=profile?.rules.filter(r=>!matches.some(c=>r.topic===c.topic&&
    (r.schema===undefined||r.schema===(c.schemaName??""))&&(!r.encoding||c.encoding===r.encoding)))??[];
  const overflow=matches.length>16;
  return {profile,invalid,available,maxAge,overflow,selectedId,missing,pool:overflow?[]:matches};
}

export function parseEnum(input:string) {
  const pairs=new Map<string,string>();
  for(const line of input.split("\n")){
    if(!line.trim())continue;
    const separator=line.indexOf("=");
    const key=line.slice(0,separator).trim(),value=line.slice(separator+1).trim();
    if(separator<1||!key||!value||pairs.has(key))throw Error("enum");
    pairs.set(key,value);
  }
  return pairs.size?Object.fromEntries(pairs):undefined;
}
