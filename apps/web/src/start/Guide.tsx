import {useLayoutEffect,useRef} from "react";
import {Button} from "../ui/Button";
import {getLocale,t} from "../i18n";
import {isDesktop} from "../tauri-bridge";
import {guideBase,guideLocale} from "../layout/tutorialLinks";
import {demos} from "../telemetry/projects";
import {moments,words} from "../showcase/guide";
import {exercise} from "./exercises.mjs";
import {galleryIds} from "./gallery";
import type {Sample} from "./catalog";
import copy from "./projectCopy.json";
import views from "../showcase/viewCopy.json";
import "./guide.css";

export default function Guide({sample,close,go}:{sample:Sample;close:()=>void;go?:(time:number)=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const el=dialog.current;
    if(!el)return;
    el.showModal();
    return ()=>el.close();
  },[]);
  if(!galleryIds.has(sample.id))return null;
  const locale=guideLocale(getLocale());
  const label=(value:string)=>words(value,locale);
  const row=exercise(sample.id,locale);
  const demo=sample.telemetry && demos[sample.telemetry];
  const events=demo ? demo.moments.map(([at,key])=>({at,label:t(key)})):moments(sample.id,locale);
  const base=guideBase(isDesktop()?undefined:{
    location,configured:import.meta.env.VITE_DOCS_URL,development:import.meta.env.DEV,
  });
  const href=new URL((locale==="en"?"":locale+"/")+"guide/projects.html#case-"+sample.id,base).href;
  const jump=(time:number)=>{close();go?.(time);};
  return <dialog className="xv-sample-guide" ref={dialog} data-guide-for={sample.id} aria-label={sample.name}
    onCancel={e=>{e.preventDefault();e.stopPropagation();close();}} onKeyDown={e=>e.stopPropagation()}>
    <header><strong>{sample.name}</strong><Button variant="ghost" icon="close" aria-label={t("win.closeShort")} onClick={close}/></header>
    <section>
      <small>{label(copy.layout)} · {demo?t(demo.layouts[0].title):sample.desc}</small>
      <p>{row.action}</p>
      <div><b>{label(copy.goal)}</b><p>{row.result}</p></div>
      {row.analysis&&<p><b>{label(views.analysis)}</b> · {row.analysis}</p>}
      {events && <nav aria-label={label(copy.events)}>{events.map(({at,label})=>
        <Button key={at} disabled={!go} size="sm" data-guide-time={at} onClick={()=>jump(at)}>{at} s · {label}</Button>)}</nav>}
    </section>
    <footer>
      {isDesktop()?<Button variant="ghost" size="sm" icon="copy" onClick={async()=>{
        try {await navigator.clipboard.writeText(href);} catch {window.prompt(t("ux.copy"),href);}
      }}>{t("ux.copy")} · {label(copy.tutorial)}</Button>:<a href={href} rel="noopener noreferrer" target="_blank">{label(copy.tutorial)}</a>}
      <Button data-guide-start="" disabled={!go} variant="primary" icon="play" onClick={()=>jump(row.time)}>
        {label(copy.focus)}{sample.duration!=="snapshot"?" · "+row.time+" s":""}
      </Button>
    </footer>
  </dialog>;
}
