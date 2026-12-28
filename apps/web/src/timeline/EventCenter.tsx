import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DataSource } from "../datasource";
import type { ReviewEvent, createEventStore } from "../EventTrack";
import { getLang, localWords, t } from "../i18n";
import { downloadCsv, htmlReport, type Channel } from "../review";
import { Button } from "../ui/Button";
import { TopicSelect } from "../ui/TopicSelect";
import { filterEvents, ruleGroups, ruleOf, type RuleInput, type ScanRequest } from "./eventAudit";
import { scanEvents } from "./scanEvents";
import words from "./eventWords.json";
import "./events.css";

interface Props {
  ds: DataSource;
  channels: Channel[];
  store: ReturnType<typeof createEventStore>;
  jump: (event:ReviewEvent)=>void;
  close: ()=>void;
  mark: (ns:number,note:string,end?:number)=>void;
}

export default function EventCenter({ds,channels,store,jump,close,mark}:Props) {
  const w=localWords(words[getLang()]);
  const box=useRef<HTMLDialogElement>(null);
  const job=useRef<AbortController | null>(null);
  const previous=store.getScan()?.request;
  const [custom,query]=useState(!!previous?.rules.length);
  const [rules,update]=useState<RuleInput[]>(()=>Array.from({length:Math.max(2,previous?.rules.length??0)},
    (_,i)=>previous?.rules[i]??{id:-1,text:""}));
  const [health,configure]=useState(previous?.health??{fixed:"",target:"",ageMs:1000});
  const [combine,mode]=useState<ScanRequest["combine"]>(previous?.combine??"and");
  const [running,busy]=useState(false);
  const [progress,setProgress]=useState(0);
  const [error,fail]=useState("");
  const [phrase,search]=useState("");
  const [count,show]=useState(100);
  const [scan,display]=useState(()=>store.getScan());
  const rows=filterEvents(scan?.events??[],phrase);
  const eligible=channels.filter(ch=>ch.kind!=="video" && ch.kind!=="image");
  const selected=custom ? rules.filter((r,i)=>!i || r.id>=0 || r.text.trim()) : [];
  const {fixed,target}=health;
  const balanced=!custom || !!ruleGroups(selected,combine);
  const valid=custom?balanced && selected.every(r=>eligible.some(ch=>ch.id===r.id) && ruleOf(r.text)):
    (!!fixed.trim()===!!target.trim() && (!fixed.trim() || fixed.trim()!==target.trim()) &&
      Number.isFinite(health.ageMs) && health.ageMs>=1 && health.ageMs<=3600000);
  const catalog=channels.map(c=>c.topic+" "+(c.schemaName??"")).join("\n");
  useEffect(()=>{
    const el=box.current!;
    el.showModal();
    return ()=>{ job.current?.abort(); el.close(); };
  },[store]);
  function edit(i:number,patch:Partial<RuleInput>) {
    update(old=>old.map((r,j)=>i===j?{...r,...patch}:r));
  }
  async function run() {
    if (job.current) {
      job.current.abort();
      job.current=null;
      busy(false);
      return;
    }
    if (!valid) return;
    const controller=new AbortController();
    job.current=controller;
    busy(true);
    setProgress(0);
    fail("");
    try {
      const next=await scanEvents(ds,channels,{rules:selected,combine,health:{...health,fixed:fixed.trim(),target:target.trim()}},controller.signal,setProgress);
      controller.signal.throwIfAborted();
      store.setScan(next);
      display(next);
      search("");
      show(100);
    } catch (e) {
      if (!controller.signal.aborted) fail(String(e));
    } finally {
      if (job.current===controller) {
        job.current=null;
        busy(false);
      }
    }
  }
  const labels=["from_ns","to_ns","at_ns","clock","kind","label"];
  const exportRows=()=>rows.map(r=>[r.from,r.to??r.at,r.at,r.clock,r.kind,r.label]);
  return createPortal(<dialog ref={box} className="xv-audit" aria-labelledby="xv-audit-title" onCancel={close}
    onKeyDown={e=>e.stopPropagation()}>
    <header>
      <strong id="xv-audit-title">{w.title}</strong>
      <Button size="sm" icon="close" variant="ghost" aria-label={t("win.closeShort")} onClick={close}/>
    </header>
    <form onSubmit={e=>{e.preventDefault();void run();}}>
      <p>{w.explain}</p>
      <div className="xv-audit-tools">
        <Button size="sm" disabled={running} active={!custom} aria-pressed={!custom} onClick={()=>query(false)}>{w.health}</Button>
        <Button size="sm" disabled={running || !eligible.length} active={custom} aria-pressed={custom} onClick={()=>query(true)}>{t("panel.signals")}</Button>
        <Button variant="primary" size="sm" type="submit" disabled={!running && !valid} data-audit-run="">
          {running?t("lab.stop"):t("lab.scan")+" · "+t("lab.entire")}
        </Button>
      </div>
      {!custom && <>
        <p>{t("lab.healthHint")}</p>
        <p>{w.spatial}</p>
        <div className="xv-audit-rule">
          <input className="xv-input" value={fixed} disabled={running} aria-label={w.fixed} placeholder={w.fixed}
            onChange={e=>configure({...health,fixed:e.target.value})}/>
          <input className="xv-input" value={target} disabled={running} aria-label={w.target} placeholder={w.target}
            onChange={e=>configure({...health,target:e.target.value})}/>
          <label>{w.ttl} <input className="xv-input" type="number" value={health.ageMs||""} min={1} max={3600000}
            disabled={running} onChange={e=>configure({...health,ageMs:Number(e.target.value)})}/></label>
        </div>
        {/(?:pointcloud|laserscan|posearray)/i.test(catalog) && !/(?:transform|\/tf(?:_static)?\s|tfmessage)/i.test(catalog) && <p>{w.missingTF}</p>}
        {channels.some(c=>c.kind==="video"||c.kind==="image") && !/camera_?(?:info|calibration|paramsbev)/i.test(catalog) && <p>{w.missingCamera}</p>}
      </>}
      {custom && rules.map((r,i)=><div className="xv-audit-rule" key={i}>
        <TopicSelect className="xv-select" disabled={running} value={r.id} aria-label={t("graph.topic")+" "+(i+1)}
          onChange={e=>edit(i,{id:Number(e.target.value)})}>
          <option value={-1}>{t("panel.selectChannel")}</option>
          {eligible.map(ch=><option key={ch.id} value={ch.id} data-schema={ch.schemaName}>{ch.topic}</option>)}
        </TopicSelect>
        <input className="xv-input" value={r.text} disabled={running} aria-label={w.expression+" "+(i+1)}
          placeholder={w.expression} list={"xv-audit-fields-"+i} onChange={e=>edit(i,{text:e.target.value})}/>
        <datalist id={"xv-audit-fields-"+i}>
          {eligible.find(c=>c.id===r.id)?.paths?.slice(0,300).map(path=><option key={path} value={path+" > "}/>)}
        </datalist>
        {i>0 && <select className="xv-select" value={r.join??combine} aria-label={t("lab.expr")+" "+(i+1)} disabled={running}
          onChange={e=>{
            const join=e.target.value==="and"?"and":"or";
            if (i===1) mode(join);
            edit(i,{join});
          }}>
          <option value="and">{w.and}</option>
          <option value="or">{w.or}</option>
        </select>}
        {rules.length>1 && <Button size="sm" icon="close" variant="ghost" disabled={running}
          aria-label={w.remove+" "+(i+1)} onClick={()=>update(old=>old.filter((_,j)=>i!==j))}/>}
      </div>)}
      {custom && <div className="xv-audit-tools">
        <Button size="sm" disabled={running || rules.length>=8}
          onClick={()=>update(old=>[...old,{id:-1,text:"",join:combine}])}>{w.add}</Button>
        <span>{w.order}</span>
        {!balanced && <span role="alert">{w.unbalanced}</span>}
      </div>}
      {running && <progress max={1} value={progress||undefined} aria-label={t("lab.scan")}/>}
      {error && <p role="alert">{error}</p>}
    </form>
    {scan && !running && <>
      <div className="xv-audit-summary" role="status">
        <span>{w.samples} · {scan.inspected}</span>
        <span>{t("ux.events")} · {rows.length}/{scan.total}</span>
        <span>{scan.request.rules.length ? scan.request.rules.map((r,i)=>(!i?"":(r.join??scan.request.combine)==="and"?" ∩ ":" ∪ ")+r.text).join("") : w.health}</span>
        {scan.total>scan.events.length && <b>{w.cap}</b>}
        {!!scan.incomplete.length && <b>{w.incomplete} · {scan.incomplete.join(", ")}</b>}
      </div>
      <div className="xv-audit-tools">
        <input className="xv-input" type="search" value={phrase} onChange={e=>{search(e.target.value);show(100);}}
          aria-label={w.filter} placeholder={w.filter}/>
        <Button size="sm" disabled={!rows.length} onClick={()=>downloadCsv("events",[labels,...exportRows()])}>CSV</Button>
        <Button size="sm" disabled={!rows.length} onClick={()=>htmlReport(t("ux.report"),labels,exportRows())}>HTML</Button>
        <Button size="sm" onClick={()=>{store.setScan();display(undefined);}}>{t("image.clear")}</Button>
      </div>
      <div className="xv-audit-results" tabIndex={0}>
        {rows.slice(0,count).map((r,i)=><div key={i} data-audit-result="">
          <Button size="sm" onClick={()=>jump(r)}>{((r.at-ds.info.startNs)/1e9).toFixed(3)} s</Button>
          <span>{r.label}{r.to!==undefined && r.to>r.from &&
            <small> · {((r.from-ds.info.startNs)/1e9).toFixed(3)}–{((r.to-ds.info.startNs)/1e9).toFixed(3)} s</small>}</span>
          <Button size="sm" onClick={()=>mark(r.from,r.label,r.to)}>{t("lab.mark")}</Button>
        </div>)}
        {!rows.length && <p>{t("lab.empty")}</p>}
        {rows.length>count && <Button size="sm" onClick={()=>show(n=>n+100)}>{t("desk.showMore")}</Button>}
      </div>
    </>}
  </dialog>,document.body);
}
