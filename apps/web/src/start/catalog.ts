import {scenarioCards,scenarios,scenarioAt} from "../showcase/projects";
import {streamLevels} from "../showcase/stream";
import {useEffect, useMemo, useState} from "react";
import { localText, getLocale, getLang,STRINGS,t } from "../i18n";
import {isDesktop} from "../tauri-bridge";
import type {Project} from "../layout/layouts";
import {demoId,demoIds,type DemoId} from "../telemetry/projects";
import words from "./galleryWords.json";
import {proProjects, isProId} from "../pro/catalog";
import {projects} from "../layout/projects";
import {builtins,localUrl} from "./releaseSamples";

export type SampleGroup = "vehicle" | "energy" | "robot" | "ros" | "air" | "marine";
export type Sample = {
  id:string; name:string; desc:string; url:string; group:SampleGroup;
  duration?:number|"snapshot"; preview?:string; project?:Project; revision?:string;
  telemetry?:DemoId; keywords?:string;
};
export const word = (key:keyof typeof words) => (getLang()==="zh" ? words[key][0] : localText(words[key][1]));

// These are reserved in-memory sources. A remote catalogue must never replace them.
const groups:Record<Exclude<DemoId,keyof typeof proProjects>, SampleGroup> = {
  aeb:"vehicle", regen:"energy", force:"robot", can:"ros", omni:"robot", steering:"vehicle", motorcycle:"vehicle",
  apa:"vehicle", havp:"vehicle", "highway-noa":"vehicle", "urban-noa":"vehicle", takeover:"vehicle",
  lidar:"vehicle", fusion:"vehicle",
};

// i18n-ignore Search aliases must work independently of the active language.
const cloudAliases="点云 激光雷达 三维点云 3D点云 LiDAR point cloud pointcloud Punktwolke nuage de points 点群 ライダー";
const driveAliases=cloudAliases+" PointCloud2 /sensors/lidar/points";

function syntheticSamples(): Sample[] {
  return [...scenarioCards(getLocale()).map(s=>["tracking","regression","streaming","faults"].includes(s.id)?{...s,keywords:s.keywords+" "+cloudAliases}:s),...demoIds.map((id):Sample=>({
    id,group:isProId(id)?proProjects[id].group:groups[id],telemetry:id,url:"/samples/"+id,duration:30,
    name:word(id),desc:word(`${id}Desc`),
    keywords:[...words[id],...words[`${id}Desc`],...words[`${id}Tags`],word(`${id}Tags`),
      id==="lidar"||id==="fusion"?cloudAliases:""].join(" "),
  }))];
}
export function bundledSample(url:string) {
  return !!scenarioAt(url)||!!demoId(url)||builtins.some(([id,group])=>url===localUrl(id,group));
}

const official = "https://traxis.zeadix.com/samples/catalog.json";
const catalog = import.meta.env.VITE_SAMPLE_CATALOG_URL ||
  (location.hostname==="traxis.zeadix.com" || (isDesktop() && import.meta.env.PROD) ? official : "");

function localized(value:unknown) {
  const lang=getLang();
  const s=typeof value==="object" && value ? (value as Record<string,unknown>)[getLocale()] ?? (value as Record<string,unknown>)[lang] : value;
  return typeof s==="string"?s.trim():"";
}

// The catalogue is public metadata. Never let it address native files or other origins.
export function readCatalog(data:unknown,base:URL): Sample[] {
  const doc=data as {schemaVersion:number;samples:Record<string,unknown>[]};
  if(doc?.schemaVersion!==1 || !Array.isArray(doc.samples)) return [];
  const seen=new Set<string>([...demoIds,...scenarios,...streamLevels.map(level=>"stream-"+level)]);
  const link=(raw:unknown)=>{
    if(typeof raw!=="string"||!raw.trim())return;
    try {
      const u=new URL(raw,base);
      if (u.origin===base.origin && !u.username && !u.password && /^https?:$/.test(u.protocol)) return u.href;
    } catch { /* skip invalid entries */ }
  };
  const result:Sample[]=[];
  for(const item of doc.samples) {
    const id=item?.id;
    if(typeof id!=="string"||!/^[a-z0-9_-]+$/i.test(id)||seen.has(id))continue;
    const url=link(item.entryUrl);
    const name=localized(item.title);
    if(!url || !name)continue;
    const builtin=builtins.find(b=>b[0]===id);
    const group=item.group==="robot"||item.group==="vehicle"||item.group==="energy"||item.group==="ros"||item.group==="air"||item.group==="marine"?item.group:builtin?.[1]??"ros";
    const project=Object.keys(projects).find(p=>p===item.layoutId) as Project|undefined;
    result.push({id,url,name,group,project:project??builtin?.[5],desc:localized(item.description),
      preview:link(item.previewUrl),revision:typeof item.revision==="string"?item.revision:undefined,
      duration:item.durationSec==="snapshot"?"snapshot":
        typeof item.durationSec==="number" && item.durationSec>0?item.durationSec:undefined,
      keywords:id==="drive"?driveAliases:undefined});
    seen.add(id);
  }
  return result;
}

export function localSamples(): Sample[] {
  const all=syntheticSamples();
  return [...all.filter(s=>!isProId(s.id)),...builtins.map(([id,group,title,desc,duration,project])=>({
    id,group,name:t(title),desc:t(desc),duration,project,url:localUrl(id,group),
    keywords:[STRINGS.zh[title],STRINGS.zh[desc],STRINGS.en[title],STRINGS.en[desc],id==="drive"?driveAliases:""].join(" "),
  })),...all.filter(s=>isProId(s.id))];
}

export function useSamples(requested:boolean){
  const [remote,setRemote]=useState<unknown>();
  const [attempt,retry]=useState(0);
  const [status,setStatus]=useState<"local"|"loading"|"online"|"offline">(catalog?"loading":"local");
  useEffect(()=>{
    if(!catalog || !requested)return;
    const ctl=new AbortController();
    let disposed=false;
    const timer=window.setTimeout(()=>ctl.abort(),6500);
    const cacheKey="traxis.samples:"+catalog;
    setStatus("loading");
    void (async()=>{
      try {
        const base=new URL(catalog,location.href);
        if(base.protocol!=="https:" && base.origin!==location.origin)throw Error();
        const r=await fetch(base,{credentials:"omit",redirect:"error",cache:"no-cache",signal:ctl.signal});
        if(!r.ok)throw Error();
        const json=await r.json();
        // Pin only official sample paths. Cache these same URLs so a reload
        // cannot combine an old catalog with a newly promoted recording.
        const version=r.headers.get("X-Traxis-Sample-Version");
        if (catalog===official && version && /^[a-f0-9]{64}$/.test(version) && Array.isArray(json?.samples)) {
          for(const item of json.samples) {
            if(typeof item?.entryUrl!=="string")continue;
            const u=new URL(item.entryUrl,base);
            if(u.origin===base.origin && !u.search && !u.hash && !u.username && !u.password &&
               /^\/(samples|ros-samples)\/[\w.-]+$/.test(u.pathname))
              item.entryUrl="/samples/v/"+version+u.pathname;
          }
        }
        if(disposed)return;
        if(!readCatalog(json,base).length)throw Error();
        setRemote(json);setStatus("online");
        try {localStorage.setItem(cacheKey,JSON.stringify(json));}catch { /* optional cache */ }
      }catch{
        if(disposed)return;
        setStatus("offline");
        try {setRemote(JSON.parse(localStorage.getItem(cacheKey)??"null"));}catch { /* use packaged examples */ }
      }finally{clearTimeout(timer);}
    })();
    return ()=>{disposed=true;clearTimeout(timer);ctl.abort();};
  },[attempt,requested]);
  const lang=getLocale();
  const samples=useMemo<Sample[]>(()=>{
    if(remote){
      try {
        const online=readCatalog(remote,new URL(catalog,location.href));
        if(online.length){
          const all=syntheticSamples();
          return [...all.filter(s=>!isProId(s.id)),...online,...all.filter(s=>isProId(s.id))];
        }
      } catch { /* malformed cached metadata */ }
    }
    const fallback=localSamples();
    if(status==="offline" && catalog===official){
      // Offline copies survive clearing the metadata cache independently.
      return fallback.map(row=>row.telemetry||scenarioAt(row.url)?row:{...row,url:new URL(row.url,official).href,revision:"0.2.0"});
    }
    return fallback;
  },[remote,lang,status]);
  return {samples,status,retry:()=>retry(n=>n+1)};
}
