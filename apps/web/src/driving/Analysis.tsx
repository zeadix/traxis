import {useMemo,useState} from "react";
import {Button} from "../ui/Button";
import {download} from "../review";
import {getLocale} from "../i18n";
import {label as l,fieldName,flagLabel} from "./labels";
import {displayValue} from "./Views";
import {eventExport,type History} from "./history";

interface Props{
  events:boolean;history?:History;start:number;end:number;at:number;delta:number;
  seek?:(ns:number)=>void;replay?:(ns:number)=>void;
}
function stamp(t:number){
  const ms=Math.round(Math.abs(t)/1e6);
  return (t<0?"−":"")+[Math.floor(ms/60000),Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,"0")).join(":")+"."+String(ms%1000).padStart(3,"0");
}
function tone(field:string,v:string){
  if(["EMERGENCY","FAULT","TAKEOVER","FAILED","ABORTED","BRAKE_OVERRIDE","STEERING_OVERRIDE"].includes(v)||field==="takeover_request"&&v==="true")return 4;
  if(["LIMITED","PAUSED","DISENGAGED","REPLANNING"].includes(v))return 3;
  if(["OFF","STANDBY","NOT_READY","false","MANUAL"].includes(v))return 0;
  if(["READY","SYSTEM","ACTIVE","AUTONOMOUS","CRUISING","COMPLETED"].includes(v))return 2;
  return 1;
}
const valueLabel=(key:string,v:string)=>key==="takeover_request"?
  v==="true"?l("requested"):l("clear"):flagLabel(key,v)??displayValue(v);
function priority([name,spans]:[string,unknown[]]){
  if(name==="control_mode")return 0;
  if(name==="phase")return 1;
  if(name==="event"||name==="fault_code"||name==="takeover_request"&&spans.length>1)return 2;
  if(spans.length>1 && ["functions.FCW","functions.AEB","functions.APA","functions.HAVP"].includes(name))return 3;
  if(name==="active_function")return 4;
  return spans.length>1?5:6;
}
function Timeline({history,start,end,at,seek}:Props) {
  const width=Math.max(1,end-start);
  const pct=(n:number)=>100*Math.max(0,Math.min(1,(n-start)/width));
  const locale=getLocale();
  const lanes=useMemo(()=>Object.entries(history?.lanes??{}).sort((a,b)=>priority(a)-priority(b)).map(([name,spans])=>{
    return <div className="drv-lane" key={name} data-lane={name}>
      <b title={fieldName(name)}>{fieldName(name)}</b>
      <div>{spans.map(({start:from,end:to,value},index)=>{
        const a=Number(from),b=Number(to);
        if(b<start||a>end)return null;
        const title=fieldName(name)+" · "+valueLabel(name,value)+" · "+stamp(a-start)+" – "+stamp(b-start);
        return <button key={index} data-value={value} data-color={tone(name,value)} type="button"
          style={{left:pct(a)+"%",width:(pct(b)-pct(a))+"%"}}
          title={title} aria-label={title} disabled={!seek||a<start||a>end} data-time={a}>
          {valueLabel(name,value)}
        </button>;
      })}</div>
    </div>;
  }),[history,start,end,!!seek,locale]);
  return <div className="drv-scroll">
    <div className="drv-axis"><b>{stamp(at-start)}</b><div>{[0,.25,.5,.75,1].map(n=><span key={n}>{stamp(n*width)}</span>)}</div></div>
    <div className="drv-tracks" onClick={e=>{
      const ns=(e.target as HTMLElement).closest<HTMLButtonElement>("button[data-time]")?.dataset.time;
      if(ns)seek?.(Number(ns));
    }}>
      {lanes}
      <div className="drv-indicator"><i style={{left:pct(at)+"%"}}/></div>
    </div>
    <small>{lanes.length?l("gap"):history?l("noHistory"):""}</small>
  </div>;
}
function Incidents({history,start,end,at,delta,seek,replay}:Props){
  const [filter,choose]=useState("");
  const [limit,more]=useState(75);
  const counts=useMemo(()=>{
    const counts=new Map<string,number>();
    for(const row of history?.events??[])counts.set(row.field,(counts.get(row.field)??0)+1);
    return counts;
  },[history]);
  const key=counts.has(filter)?filter:"";
  const events=useMemo(()=>history?.events.filter(e=>!key||e.field===key)??[],[history,key]);
  return <>
    <div className="drv-actions">
      <select className="xv-select" value={key} aria-label={l("all")} onChange={e=>{choose(e.target.value);more(75);}}>
        <option value="">{l("all")} · {history?.events.length??0}</option>
        {[...counts].map(([field,count])=><option key={field} value={field}>{fieldName(field)} · {count}</option>)}
      </select>
      <Button size="sm" icon="download" disabled={!events.length} onClick={()=>download("traxis-events.json",eventExport(events,delta),"application/json")}>{l("export")}</Button>
    </div>
    <div className="drv-scroll">
      {events.slice(0,limit).map(({ns,field,value,prior,active,reason},i)=>{
        const time=Number(ns),disabled=!seek||time<start||time>end;
        const title=[prior?displayValue(prior)+" → "+valueLabel(field,value):valueLabel(field,value),active,reason&&displayValue(reason)].filter(Boolean).join(" · ");
        return <div className="drv-incident" data-event={field} data-current={at>=time&&(at-time)<500e6} key={i}>
          <button type="button" disabled={disabled} title={title} onClick={()=>seek?.(time)}>
            <time>{stamp(time-start)}</time><span><b>{fieldName(field)}</b>{title}</span>
          </button>
          <Button size="sm" variant="ghost" title={l("before")} disabled={disabled||time<=start} onClick={()=>seek?.(time-5e9)}>−5 s</Button>
          <Button size="sm" variant="ghost" title={l("after")} disabled={disabled||time>=end} onClick={()=>seek?.(time+5e9)}>+5 s</Button>
          <Button size="sm" variant="ghost" icon="replay" title={l("replay")} aria-label={l("replay")}
            disabled={disabled||!replay||start>=end} onClick={()=>replay?.(time)}/>
        </div>;
      })}
      {limit<events.length&&<Button onClick={()=>more(limit+75)}>{l("more")}</Button>}
      {history&&!events.length&&<small>{l("noEvents")}</small>}
    </div>
  </>;
}
export function Analysis(props:Props){return props.events?<Incidents {...props}/>:<Timeline {...props}/>;}
