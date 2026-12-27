import {useEffect, useMemo, useState} from "react";
import { localText, getLocale, getLang,STRINGS,t,type StringKey } from "../i18n";
import {isDesktop} from "../tauri-bridge";
import type {Project} from "../layout/layouts";
import {demoId,demoIds,type DemoId} from "../telemetry/projects";
import words from "./galleryWords.json";
import {proProjects, isProId} from "../pro/catalog";
import {projects} from "../layout/projects";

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
  lidar:"vehicle", fusion:"vehicle",
};

// i18n-ignore Search aliases must work independently of the active language.
const cloudAliases="点云 激光雷达 三维点云 3D点云 LiDAR point cloud pointcloud Punktwolke nuage de points 点群 ライダー";
const driveAliases=cloudAliases+" PointCloud2 /sensors/lidar/points";

function syntheticSamples(): Sample[] {
  return demoIds.map(id=>({
    id,group:isProId(id)?proProjects[id].group:groups[id],telemetry:id,url:"/samples/"+id,duration:30,
    name:word(id),desc:word(`${id}Desc`),
    keywords:[...words[id],...words[`${id}Desc`],...words[`${id}Tags`],word(`${id}Tags`),
      id==="lidar"||id==="fusion"?cloudAliases:""].join(" "),
  }));
}
type Local = [string, SampleGroup, StringKey, StringKey, Sample["duration"]?, Project?];
const builtins: Local[] = [
  ["drive","vehicle","samples.drive","samples.driveDesc",30],
  ["arm","robot","samples.arm","start.arm",16,"arm"],
  ["amr","robot","start.amrTitle","start.amr",16,"amr"],
  ["grasp","robot","start.graspTitle","start.grasp",16,"grasp"],
  ["humanoid","robot","start.humanoidTitle","start.humanoid",16,"humanoid"],
  ["misc-ros2","ros","app.sampleRos2","app.sampleRos2Desc","snapshot"],
  ["misc-ros2-bundle","ros","app.sampleBundle","app.sampleBundleDesc","snapshot"],
  ["markers-ros2","ros","app.sampleMarkers","app.sampleMarkersDesc","snapshot"],
  ["images-ros2","ros","samples.images","samples.imagesDesc","snapshot"],
  ["simple-ros1","ros","samples.ros1","samples.poseDesc",.99],
  ["simple-ros2","ros","samples.ros2","samples.simpleDesc",.99],
];

function localUrl(id:string,group:SampleGroup) {
  return (group==="ros"?"/ros-samples/":"/samples/") + (id==="misc-ros2-bundle"?"misc-ros2.xvp":id);
}
export function bundledSample(url:string) {
  return !!demoId(url)||builtins.some(([id,group])=>url===localUrl(id,group));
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
  const seen=new Set<string>(demoIds);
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
      return fallback.map(row=>row.telemetry?row:{...row,url:new URL(row.url,official).href,revision:"0.2.0"});
    }
    return fallback;
  },[remote,lang,status]);
  return {samples,status,retry:()=>retry(n=>n+1)};
}
