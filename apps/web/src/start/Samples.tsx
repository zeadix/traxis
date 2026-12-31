import {features,galleryIds,featureLabel} from "./gallery";
import copy from "./projectCopy.json";
import {streamBytes,streamUrl,streamLabels,streamChoices,type StreamLevel} from "../showcase/stream";
import {contributions,subscribeExt,extVersion} from "../extensions/manager";
import {lazy,Suspense,useSyncExternalStore,useLayoutEffect,useRef,useState} from "react";
import {isProId} from "../pro/catalog";
import DeviceCover from "./DeviceCover";
import {getLocale,t} from "../i18n";
import {words} from "../showcase/guide";
import labels from "./tabs.json";
import {PreviewSheet} from "../ui/PreviewSheet";
import {SignalIllustration} from "./SignalIllustrations";
import {RecordingIllustration} from "./RecordingIllustrations";
import {Button} from "../ui/Button";
import {Icon} from "../ui/Icon";
import {topicResults} from "../ui/topicSearch";
import type {LaunchProps} from "./types";
import {word,type Sample,type SampleGroup} from "./catalog";

export interface GalleryFilter {
  group:"all"|SampleGroup;
  page:number;
  query:string;
}
type GalleryProps = LaunchProps & {filter:GalleryFilter; setFilter:(next:GalleryFilter)=>void};

const Guide=lazy(()=>import("./Guide"));
const covers=import.meta.glob<string>(["../../../../docs-site/public/learn/*.webp",
  "!../../../../docs-site/public/learn/*-{zh,de,fr,ja}.webp",
  "!../../../../docs-site/public/learn/*-en.webp"],{query:"?url&no-inline",import:"default",eager:true});
function Screenshot({id}:{id:string}) {
  const src=covers["../../../../docs-site/public/learn/"+id+".webp"];
  if(!src || !galleryIds.has(id))return null;
  return <img alt="" loading="lazy" decoding="async" className="xv-project-cover" src={src}
    onError={e=>{e.currentTarget.hidden=true;}}/>;
}
const Practice=lazy(()=>import("./Practice"));
const OfflineCard=lazy(()=>import("./OfflineCard").then(m=>({default:m.OfflineCard})));
const pageSize=60;
function SampleCover({sample}: {sample:Sample}) {
  const [failed,setFailed]=useState<string>();
  const {id,preview,telemetry,group}=sample;
  if(telemetry && isProId(telemetry))return <DeviceCover id={telemetry}/>;
  if(telemetry)return <PreviewSheet sample><SignalIllustration id={telemetry}/></PreviewSheet>;
  if(preview && preview!==failed)return <>
    <PreviewSheet sample/>
    <img loading="lazy" alt="" src={preview} referrerPolicy="no-referrer" onError={()=>setFailed(preview)}/>
  </>;
  if(group==="air" || group==="marine")return <DeviceCover id={group==="air"?"quad-flight":"usv"}/>;
  if(group==="energy")return <PreviewSheet sample><SignalIllustration id="regen"/></PreviewSheet>;
  const scene=group==="vehicle"&&id!=="drive"?"vehicle":group==="robot"?sample.project??"arm":id;
  return <PreviewSheet sample><RecordingIllustration id={scene}/></PreviewSheet>;
}

function sampleBadge({duration,url,group}:Sample) {
  const bundle=url.endsWith(".xvp");
  if(duration==="snapshot")return (bundle?"XVP · ":"")+word("snapshot");
  if(!duration)return bundle?"XVP":group==="ros"?"ROS":t("samples.data");
  const seconds=Math.max(1,Math.round(duration));
  return [Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,"0")).join(":");
}
function search(samples:Sample[],{group,query}:GalleryFilter){
  const choices=samples.filter(s=>group==="all"||s.group===group);
  const key=query.replace(/\s+/g,"").toLowerCase();
  if(!key)return choices;
  const terms=(s:Sample)=>[s.id,s.name,s.desc,s.keywords].join(" ");
  // Prefer a whole signal name when present, e.g. CAN before the suffix of LaserScan.
  const exact=choices.filter(s=>terms(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).includes(key));
  if(exact.length)return exact;
  return topicResults(choices.map(sample=>({
    sample,value:sample.id,label:sample.name,
    alias:terms(sample).replace(/\s+/g,""),
  })),key,true).map(item=>item.sample);
}

export default function Samples({samples,status,retry,onOpen,filter,setFilter,canDirectory}:GalleryProps) {
  const [mode,selectMode]=useState<keyof typeof labels>("projects");
  const [guide,showGuide]=useState<Sample>();
  const [topic,setTopic]=useState(features[1]);
  const practice=mode==="practice";
  const [level,setLevel]=useState<StreamLevel>("standard");
  const results=useRef<HTMLDivElement>(null);
  const groups={all:t("start.all"),vehicle:t("start.vehicle"),robot:t("start.robot"),air:word("air"),marine:word("marine"),energy:word("energy"),ros:word("bus")};
  useSyncExternalStore(subscribeExt,extVersion);
  const extraSamples=contributions("samples").map(c=>({id:"ext:"+c.uid,group:"ros" as const,name:c.title,desc:c.ext,url:c.url!}));
  const selection=mode==="featured"?features[0]:mode==="topics"?topic:undefined;
  const visible=search(selection?samples.filter(s=>selection.ids.includes(s.id)):[...samples,...extraSamples],filter);
  // Keep the additional ROS examples at the end, within the same page limit.
  const extra=(s:Sample)=>!s.telemetry&&s.id!=="protocols"&&s.group==="ros"&&!s.preview&&s.id!=="misc-ros2";
  const cards=visible.filter(s=>!extra(s)).concat(visible.filter(extra));
  const pages=Math.max(1,Math.ceil(cards.length/pageSize));
  const page=Math.min(filter.page,pages-1);
  const shown=cards.slice(page*pageSize,(page+1)*pageSize);
  useLayoutEffect(()=>{
    results.current?.scrollTo({top:0});
  },[filter.group,filter.query,page,mode,topic]);
  function changePage(next:number){
    setFilter({...filter,page:next});
    results.current?.focus({preventScroll:true});
  }
  return <main>
    <div className="xv-launch-heading">
      <div className="xv-gallery-modes">
        <h1>{word("title")}</h1>
        {(Object.keys(labels) as (keyof typeof labels)[]).map(key=>
          <Button key={key} data-gallery-mode={key} variant={mode===key?"primary":"ghost"}
            aria-pressed={mode===key} onClick={()=>{selectMode(key);setFilter({group:"all",query:"",page:0});}}>
            {words(labels[key],getLocale())}
          </Button>)}
      </div>
      {mode==="topics"&&<div className="xv-launch-filters">{features.slice(1).map(item=>
        <Button key={item.id} data-gallery-feature={item.id} variant="ghost" aria-pressed={topic.id===item.id}
          onClick={()=>{setTopic(item);setFilter({...filter,page:0});}}>{words(item.label,getLocale())}</Button>)}</div>}
      {mode==="projects" && <div className="xv-launch-filters">{(Object.keys(groups) as (keyof typeof groups)[]).map(key=>
        <Button key={key} data-launch-filter={key} variant="ghost" aria-pressed={filter.group===key}
          onClick={()=>setFilter({...filter,group:key,page:0})}>{groups[key]}</Button>)}</div>}
    </div>
    {practice?<Suspense fallback={<p>{t("app.loading")}</p>}><Practice samples={samples} query={filter.query}
      onOpen={onOpen} canDirectory={canDirectory}/></Suspense>:<>
    {status==="offline"&&<div className="xv-launch-notice" role="status">{t("samples.offline")}
      <Button variant="ghost" icon="sync" onClick={retry}>{t("samples.retry")}</Button></div>}
    {status==="loading"&&<div className="xv-launch-notice" role="status">{t("samples.loading")}</div>}
    <div className="xv-launch-results" ref={results} tabIndex={0} role="region" aria-label={word("title")}>
      {!visible.length && <div className="xv-launch-empty">
        <Icon name="search" size={22}/><p role="status">{word("empty")}</p>
        <Button data-launch-clear="" onClick={()=>setFilter({group:"all",query:"",page:0})}>{word("clear")}</Button>
      </div>}
      <div className="xv-launch-cards">
        {shown.map(original=>{
          const s=original.id==="streaming"?{...original,url:streamUrl(level),
            desc:level==="smooth"?"H.264 · 30 FPS · LiDAR 10 Hz":original.desc}:original;
          const known=galleryIds.has(s.id);
          const format=s.id==="sequence"?"MCAP":s.id==="protocols"?"DBC · ULog":s.id==="acoustics"?"WAV":
            s.telemetry||["tracking","regression","gps-recovery","faults"].includes(s.id)?words(copy.generated,getLocale()):"XVP";
          const render=(disabled=false)=><div key={s.id} className="xv-sample-tile"><Button variant="ghost" disabled={disabled} data-launch-sample={s.url} data-sample-id={s.id}
          className="xv-launch-card" onClick={()=>onOpen({kind:"sample",url:s.url})}>
          <span className="xv-sample-art">
            {s.id.startsWith("ext:")?<Icon name="box" size={40}/>:<SampleCover sample={s}/>}
            {known&&!s.preview&&<Screenshot id={s.id}/>}
            <span>{sampleBadge(s)}</span>
          </span>
          <span className="xv-launch-caption"><span><b>{s.name}</b><small>{s.desc}</small></span><Icon name="play" size={28}/></span>
        </Button>
        {known&&<div className="xv-sample-meta">
          {s.id==="streaming"?<select data-stream-level="" className="xv-select" aria-label={s.name} value={level}
              onChange={e=>setLevel(e.target.value as StreamLevel)}>
              {streamChoices().map(key=><option value={key} key={key}>
                {streamLabels[key]} · {(streamBytes[key]/1e6).toFixed(1)} MB
              </option>)}
            </select>:<small>{format} · {featureLabel(s.id,getLocale())}</small>}
          <Button variant="ghost" size="sm" icon="book-open" data-sample-guide={s.id} disabled={disabled}
            onClick={()=>showGuide(s)}>{words(copy.guide,getLocale())}</Button>
        </div>}
        </div>;
          if(s.id==="streaming"||s.id.startsWith("ext:")||!s.url.startsWith("https://traxis.zeadix.com/"))return render();
          return <Suspense key={s.id+s.url+s.revision} fallback={render(status==="offline")}>
            <OfflineCard sample={s} offline={status==="offline"}>{render}</OfflineCard>
          </Suspense>;
        })}
      </div>
    </div>
    {!!cards.length&&<div className="xv-launch-pager">
      <small role="status">{cards.length===1?word("single"):word("count").replace("{count}",String(cards.length))}
        {shown.every(s=>s.telemetry)&&" · "+word("synthetic")}</small>
      {pages>1&&<>
        <Button icon="chevron-right" data-launch-previous="" disabled={!page} onClick={()=>changePage(page-1)}
          aria-label={word("previous")} title={word("previous")}/>
        <span aria-live="polite">{page+1} / {pages}</span>
        <Button icon="chevron-right" data-launch-next="" disabled={page===pages-1} onClick={()=>changePage(page+1)}
          aria-label={word("next")} title={word("next")}/>
      </>}
    </div>}
    </>}
    {guide&&<Suspense fallback={null}><Guide sample={guide} close={()=>showGuide(undefined)}
      go={seconds=>onOpen({kind:"sample",url:guide.url,seconds})}/></Suspense>}
  </main>;
}
