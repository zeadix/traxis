import { useEffect, useRef, useState } from "react";
import type { DataSource } from "./datasource";
import { getLang, localWords, t } from "./i18n";
import type { Channel } from "./review";
import type { ObjectRef } from "./scene/parse";
import { scanTargetLinks, targetSource } from "./scene/trackLinkScan";
import type { GeoBinding, SignalBinding, TargetTrack } from "./scene/trackLinks";
import { Button } from "./ui/Button";
import { TopicSelect } from "./ui/TopicSelect";
import words from "./trackLinkWords.json";
import { reviewRole, trackField, trackGeo } from "./telemetry/reviewBindings";
import "./trackLinkControls.css";

const initialGeo:GeoBinding={topic:"",array:"",id:"id",matchId:"",lat:"latitude",lon:"longitude"};
const initialSignal:SignalBinding={topic:"",array:"",id:"id",matchId:"",value:""};
export function TrackLinkControls({ ds, channels, object, onReport, playing }: {
  ds:DataSource|null|undefined; channels:Channel[]; object:ObjectRef|null;
  onReport:(report:TargetTrack)=>void; playing?:boolean;
}) {
  const tracking=reviewRole(ds)==="tracking";
  const [geo,setGeo]=useState(tracking ? trackGeo : initialGeo);
  const [field,setField]=useState(tracking ? trackField : initialSignal);
  const [gap,setGap]=useState(5);
  const [busy,setBusy]=useState(false);
  const [note,setNote]=useState("");
  const task=useRef<AbortController|null>(null);
  const wordsNow=localWords(words[getLang()]);
  const source=ds && targetSource(ds);
  useEffect(()=>{
    setBusy(false);
    setNote("");
    return ()=>{task.current?.abort();task.current=null;};
  },[source,object?.channel,object?.id]);
  const validGeo=geo.topic && geo.id.trim() && geo.lat.trim() && geo.lon.trim();
  const validField=field.topic && field.id.trim() && field.value.trim();
  const allowed=!!(validGeo||validField)&&(!geo.topic||!!validGeo)&&(!field.topic||!!validField);
  function reset(){
    task.current?.abort();task.current=null;setBusy(false);setNote("");
  }
  async function scan() {
    if(!object || !ds || ds.kind==="live" || task.current || playing || !allowed) return;
    const controller=new AbortController();
    task.current=controller;
    setBusy(true);
    setNote("");
    const trim=<V extends GeoBinding|SignalBinding>(binding:V):V=>Object.fromEntries(
      Object.entries(binding).map(([key,value])=>[key,key==="topic"?value:value.trim()])) as V;
    try {
      const report=await scanTargetLinks(ds,channels,object,validGeo?trim(geo):undefined,
        validField?trim(field):undefined,gap*1e9,controller.signal);
      if(controller.signal.aborted)return;
      onReport(report);
      const summary=wordsNow.result.replace("{route}",String(report.route.length))
        .replace("{plot}",String(report.curve?.data.count??0)).replace("{ambiguous}",String(report.ambiguous));
      setNote(summary+(report.incomplete?" · "+wordsNow.incomplete:""));
    } catch {
      if(!controller.signal.aborted)setNote(wordsNow.failed);
    } finally {
      if(task.current===controller){task.current=null;setBusy(false);}
    }
  }
  function sourceField(label:string, value:string, change:(value:string)=>void){
    return <TopicSelect className="xv-select" aria-label={label} value={value} onChange={e=>change(e.target.value)}>
      <option value="">{t("panel.selectChannel")}</option>
      {channels.filter(c=>ds?.kind==="ext" || ["json","ros1","cdr"].includes(c.encoding.toLowerCase()))
        .map(c=><option key={c.id} value={c.topic} data-topic={c.topic}>{c.topic}</option>)}
    </TopicSelect>;
  }
  function textField(label:string,value:string,change:(value:string)=>void){
    return <label>{label}<input className="xv-input" value={value} maxLength={128} onChange={e=>change(e.target.value)}/></label>;
  }
  return <details className="xv-track-link-controls">
    <summary>{wordsNow.title}</summary>
    <p>{wordsNow.hint}</p>
    <fieldset>
      <legend>{wordsNow.mapTopic}</legend>
      {sourceField(wordsNow.mapTopic,geo.topic,topic=>{reset();setGeo({...geo,topic});})}
      {geo.topic && (["array","id","matchId","lat","lon"] as const).map(key=><div key={key}>
        {textField(wordsNow[key],geo[key],value=>{reset();setGeo({...geo,[key]:value});})}
      </div>)}
    </fieldset>
    <fieldset>
      <legend>{wordsNow.signalTopic}</legend>
      {sourceField(wordsNow.signalTopic,field.topic,topic=>{reset();setField({...field,topic});})}
      {field.topic && (["array","id","matchId","value"] as const).map(key=><div key={key}>
        {textField(wordsNow[key],field[key],value=>{reset();setField({...field,[key]:value});})}
      </div>)}
    </fieldset>
    <label>{wordsNow.gap}<input className="xv-input" type="number" min=".1" max="300" step=".1" value={gap}
      onChange={e=>{reset();setGap(Math.max(.1,Math.min(300,Number(e.target.value)||.1)));}}/></label>
    <Button size="sm" disabled={!object||!ds||ds.kind==="live"||!allowed||playing||busy}
      onClick={()=>void scan()}>{wordsNow.scan}</Button>
    {busy&&<Button size="sm" onClick={reset}>{t("settings.cancel")}</Button>}
    <p data-target-link-status="" role="status">{busy?t("app.loading"):note||(!object?wordsNow.choose:"")}</p>
  </details>;
}
