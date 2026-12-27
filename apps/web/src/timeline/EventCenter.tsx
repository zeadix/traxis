import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DataSource } from "../datasource";
import type { ReviewEvent, createEventStore } from "../EventTrack";
import { getLang, localWords, t } from "../i18n";
import { downloadCsv, htmlReport, type Channel } from "../review";
import { Button } from "../ui/Button";
import { TopicSelect } from "../ui/TopicSelect";
import { filterEvents, ruleOf, type RuleInput, type ScanRequest } from "./eventAudit";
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
  const [rules,update]=useState<RuleInput[]>([0,1].map(i=>previous?.rules[i]??{id:-1,text:""}));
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
  const valid=selected.every(r=>eligible.some(ch=>ch.id===r.id) && ruleOf(r.text));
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
      const next=await scanEvents(ds,channels,{rules:selected,combine},controller.signal,setProgress);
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
        {/(?:pointcloud|laserscan|posearray)/i.test(catalog) && !/(?:transform|\/tf(?:_static)?\s|tfmessage)/i.test(catalog) && <p>{w.missingTF}</p>}
        {channels.some(c=>c.kind==="video"||c.kind==="image") && !/camera_?info/i.test(catalog) && <p>{w.missingCamera}</p>}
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
        {i===1 && <select className="xv-select" value={combine} aria-label={t("lab.expr")} disabled={running}
          onChange={e=>mode(e.target.value==="and"?"and":"or")}>
          <option value="and">{w.and}</option>
          <option value="or">{w.or}</option>
        </select>}
      </div>)}
      {running && <progress max={1} value={progress||undefined} aria-label={t("lab.scan")}/>}
      {error && <p role="alert">{error}</p>}
    </form>
    {scan && !running && <>
      <div className="xv-audit-summary" role="status">
        <span>{w.samples} · {scan.inspected}</span>
        <span>{t("ux.events")} · {rows.length}/{scan.total}</span>
        <span>{scan.request.rules.length ? scan.request.rules.map(r=>r.text).join(scan.request.combine==="and"?" ∩ ":" ∪ ") : w.health}</span>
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
          <span>{r.label}</span>
          <Button size="sm" onClick={()=>mark(r.from,r.label,r.to)}>{t("lab.mark")}</Button>
        </div>)}
        {!rows.length && <p>{t("lab.empty")}</p>}
        {rows.length>count && <Button size="sm" onClick={()=>show(n=>n+100)}>{t("desk.showMore")}</Button>}
      </div>
    </>}
  </dialog>,document.body);
}
