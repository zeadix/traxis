import { useEffect, useRef, useState } from "react";
import type { DataSource } from "../datasource";
import { getLang, localWords, t } from "../i18n";
import { downloadCsv, type Channel } from "../review";
import { Button } from "../ui/Button";
import { TopicSelect } from "../ui/TopicSelect";
import type { ObjectRef } from "./parse";
import type { LifecycleMode } from "./targetLifecycle";
import { lifecycleEncoding } from "./lifecycleEncoding";
import { scanTargetLifecycle } from "./targetLifecycleScan";
import words from "./targetLifecycleWords.json";
import "./targetLifecycle.css";

interface Props {
  object: ObjectRef;
  ds: DataSource;
  channels: Channel[];
  seek?: (ns:number)=>void;
}
type Report = Awaited<ReturnType<typeof scanTargetLifecycle>>;

const pageSize = 24;


export default function TargetLifecyclePanel({object,ds,channels,seek}: Props) {
  const w = localWords(words[getLang()]);
  const defaultMode = (channel?: Channel): LifecycleMode =>
    channel && !ds.snapshotTopics?.includes(channel.topic) && /SceneUpdate$/i.test(channel.schemaName ?? "") ? "scene" : "snapshot";
  const eligible = channels.filter(lifecycleEncoding);
  const bound = eligible.find(item=>item.id === object.channel);
  const [opened,setOpened] = useState(false);
  const [topic,setTopic] = useState(bound?.topic ?? "");
  const [id,setId] = useState(object.id);
  const [mode,setMode] = useState(defaultMode(bound));
  const [list,setList] = useState("entities");
  const [key,setKey] = useState("id");
  const [gap,setGap] = useState(1000);
  const [shared,setShared] = useState(false);
  const [report,setReport] = useState<Report>();
  const [error,setError] = useState(false);
  const [pending,setPending] = useState<number>();
  const [page,setPage] = useState(0);
  const job = useRef<AbortController | null>(null);
  const source = ds.recordingIdentity ?? ds.info;
  const channel = eligible.find(item=>item.topic === topic);
  const currentReport = report?.target;
  const spans = currentReport?.spans ?? [];
  const ready = channel && id.trim() && (mode === "scene" || key.trim()) && !(mode === "snapshot" && !Number.isFinite(gap));
  const cancel = () => {
    job.current?.abort();
    job.current = null;
  };
  useEffect(() => {
    cancel();
    setReport(undefined);
    setPending(undefined);
    setError(false);
    return cancel;
  }, [source]);

  function clear() {
    cancel();
    setReport(undefined);
    setError(false);
    setPending(undefined);
    setPage(0);
  }
  async function scan() {
    if (!ready || !channel) return;
    clear();
    const controller = new AbortController();
    job.current = controller;
    setPending(0);
    let lastDraw = performance.now();
    try {
      const result = await scanTargetLifecycle(ds, channels, channel, {
        mode,id:mode==="scene" ? id : id.trim(),list:list.trim(),key:key.trim(),
        gapNs:BigInt(Math.round(gap * 1e6)),trustHeaderClock:shared,
      }, controller.signal, count=>{
        const now = performance.now();
        if (now-lastDraw >= 80) {
          lastDraw = now;
          setPending(count);
        }
      });
      if (job.current===controller) setReport(result);
    } catch {
      if (job.current===controller) setError(true);
    } finally {
      if (job.current===controller) {
        job.current = null;
        setPending(undefined);
      }
    }
  }
  const displayTime = (ns:string) => (Number(BigInt(ns)-BigInt(Math.trunc(ds.info.startNs)))/1e9).toFixed(3) + " s";
  function save() {
    if (!report) return;
    const head = ["topic","object_id","mode","complete_read","from_log_ns","last_seen_log_ns","until_log_ns","end_reason",
      "observations","last_frame_id","last_header_ns","deadline_ns","deadline_clock"];
    downloadCsv("traxis-target-lifecycle", [head, ...spans.map(row=>[topic,id,mode,report.complete,row.fromNs,row.lastSeenNs,row.untilNs,
      row.reason,row.observations,row.frameId,row.headerNs,row.deadlineNs,row.deadlineClock])]);
  }

  return <section className="xv-target-life">
    <Button size="sm" aria-expanded={opened} data-target-lifecycle="" onClick={()=>{
      if (opened) { cancel(); setPending(undefined); }
      setOpened(!opened);
    }}>{w.title}</Button>
    {opened && <>
      <label>{w.topic}
        <TopicSelect className="xv-select" aria-label={w.topic} value={topic} onChange={e=>{
          clear();
          const next = e.currentTarget.value;
          setTopic(next);
          setMode(defaultMode(eligible.find(item=>item.topic===next)));
        }}>
          <option value="">{t("compare.pickChannel")}</option>
          {eligible.map(item=><option key={item.id} value={item.topic} data-topic={item.topic}>{item.topic}</option>)}
        </TopicSelect>
      </label>
      <label>{w.id}<input className="xv-input" value={id} maxLength={256} onChange={e=>{clear();setId(e.target.value);}}/></label>
      <label>{w.mode}
        <select className="xv-select" value={mode} onChange={e=>{clear();setMode(e.target.value as LifecycleMode);}}>
          <option value="scene">{w.scene}</option>
          <option value="snapshot">{w.snapshot}</option>
        </select>
      </label>
      {mode === "scene" ? <label className="xv-target-life__check">
        <input type="checkbox" checked={shared} onChange={e=>{clear();setShared(e.target.checked);}}/>{w.sharedClock}
      </label> : <>
        <label>{w.array}<input className="xv-input" value={list} maxLength={128} onChange={e=>{clear();setList(e.target.value);}}/></label>
        <label>{w.key}<input className="xv-input" value={key} maxLength={128} onChange={e=>{clear();setKey(e.target.value);}}/></label>
        <label>{w.gap}<input className="xv-input" type="number" min="0" max="3600000" value={gap}
          onChange={e=>{clear();setGap(Math.max(0,Math.min(3_600_000,e.target.valueAsNumber || 0)));}}/></label>
      </>}
      <div className="xv-target-life__actions">
        <Button size="sm" disabled={!ready || pending!==undefined} onClick={()=>void scan()}>{w.scan}</Button>
        {pending!==undefined && <Button size="sm" onClick={()=>{cancel();setPending(undefined);}}>{t("settings.cancel")}</Button>}
        <Button size="sm" disabled={!spans.length} onClick={save}>CSV</Button>
      </div>
      <span role="status" className="xv-note" data-target-summary="">
        {pending!==undefined ? w.scanning + " " + pending :
          error ? w.error : report && currentReport ? [
            report.complete ? w.complete : w.partial,
            report.limited ? w.limit : "",
            w.messages + " " + report.messages,
            w.intervals + " " + spans.length,
            w.gaps + " " + currentReport.gaps,
            w.invalid + " " + currentReport.invalid,
          ].filter(Boolean).join(" · ") : w.hint}
      </span>
      {report && !spans.length && !error && <p className="xv-note">{report.matchingParts ? w.empty : w.unsupported}</p>}
      {report && !!spans.length && <div>
        <div className="xv-target-life__scroll">
          <table>
            <thead><tr><th>{w.first}</th><th>{w.last}</th><th>{w.until}</th><th>{w.observations}</th></tr></thead>
            <tbody>{spans.slice(page*pageSize,(page+1)*pageSize).map((row,index)=>
              <tr key={row.fromNs+"-"+index} data-target-run="">
                <td title={row.fromNs}><Button size="sm" disabled={!seek} onClick={()=>seek?.(Number(row.fromNs))}>{displayTime(row.fromNs)}</Button></td>
                <td title={row.lastSeenNs}>{displayTime(row.lastSeenNs)}</td>
                <td title={row.untilNs}>{w[row.reason]} {displayTime(row.untilNs)}</td>
                <td>{row.observations}</td>
              </tr>)}</tbody>
          </table>
        </div>
        {spans.length>pageSize && <div className="xv-target-life__actions">
          <Button size="sm" disabled={page===0} onClick={()=>setPage(page-1)}>{w.previous}</Button>
          <span>{page+1} / {Math.ceil(spans.length/pageSize)}</span>
          <Button size="sm" disabled={(page+1)*pageSize>=spans.length} onClick={()=>setPage(page+1)}>{w.next}</Button>
        </div>}
      </div>}
    </>}
  </section>;
}
