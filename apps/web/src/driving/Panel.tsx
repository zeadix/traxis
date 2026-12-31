import {useState,useMemo,useEffect} from "react";
import type {ChannelLike,PanelInstance} from "../panels/registry";
import type {DataSource} from "../datasource";
import {Button} from "../ui/Button";
import {useDevices} from "../pro/context";
import {comparison,comparedTime} from "../pro/replay";
import {label as l} from "./labels";
import {atTime,type History} from "./history";
import {resolve} from "./source";
import {acquireHistory,type Source} from "./scan";
import {useCurrent} from "./current";
import type {DriveType} from "./catalog";
import {DrivingView} from "./Views";
import {Analysis} from "./Analysis";
import "./panel.css";

interface Props {
  win:PanelInstance;type:DriveType;ds?:DataSource;channels:ChannelLike[];
  timeNs:number;t0:number;t1:number;onSeek?:(time:number)=>void;toggle?:()=>void;playing:boolean;
  region?:(range:{a:number;b:number})=>void;
}
type Job={source:Source;result?:History;failed?:boolean};
export default function Panel({win,type,channels,ds,timeNs,t0,t1,onSeek,playing,toggle,region}:Props){
  const {versions}=useDevices();
  const {name,version,delta,channels:pool,win:current}=comparison(versions,win,channels);
  const target=name?version?.pkg:ds;
  const at=name&&target?comparedTime(timeNs,delta,target.info.startNs,target.info.endNs):timeNs;
  const resolved=useMemo(()=>resolve(current,pool),[win,pool,current.bindId,current.settings?.unbound]);
  // Lazy XVP replaces its facade on each cache miss. Keep the history job
  // attached to the same recording across page faults, but refresh live reads.
  const membership=useMemo(()=>JSON.stringify([resolved.pool.map(c=>[c.id,c.topic,c.schemaName,c.encoding]),
    resolved.profile,resolved.maxAge]),[resolved]);
  const source=useMemo(()=>target&&resolved.pool.length?{
    ds:target,pool:resolved.pool,age:Math.round(resolved.maxAge*1e9),profile:resolved.profile,
  }:undefined,[target?.info,membership]);
  const analysis=type==="driveEvents"||type==="driveTimeline";
  const {state,delayed}=useCurrent(analysis?undefined:source,at,playing,target);
  const [manual,start]=useState<Source>();
  const [job,setJob]=useState<Job>();
  const live=target?.kind==="live";
  const historyNeeded=analysis||type==="driveMode";
  const run=historyNeeded&&!live&&(manual===source||target?.kind==="ext");
  useEffect(()=>{
    if(!run||!source)return;
    let active=true;
    const task=acquireHistory(source);
    task.promise.then(result=>{if(active)setJob({source,result});},()=>{
      if(active){setJob({source,failed:true});start(undefined);}
    });
    return ()=>{active=false;task.release();};
  },[run,source]);
  const result=source&&job?.source===source?job:undefined;
  const history=result?.result;
  const span=at!=null?atTime(history?.lanes.control_mode,BigInt(Math.trunc(at))):undefined;
  const duration=at!=null&&span&&span.value===state.control_mode?(at-Number(span.start))/1e9:undefined;
  const topics=resolved.pool.map(c=>c.topic).join(" · ");
  const status=resolved.invalid?l("invalid"):resolved.overflow?l("tooMany"):!source?l("missing"):
    analysis&&live?l("live"):result?.failed?l("failed"):run&&!history?l("loading"):
    history?.partial?l("partial"):analysis?history?l("history")+" "+history.count:"":
    delayed?l("delayed"):!Object.keys(state).length?l("stale"):resolved.missing.length?l("unresolved"):"";
  function replay(t:number){
    const a=Math.max(t0,t+delta-5e9);
    const b=Math.min(t1,t+delta+5e9);
    if(a>=b)return;
    region?.({a,b});
    onSeek?.(a);
    if(!playing)toggle?.();
  }
  function seek(t:number){
    if(playing)toggle?.();
    onSeek?.(Math.min(t1,Math.max(t0,t+delta)));
  }
  return <section className="drv-panel" data-drive={type}>
    {analysis?<Analysis events={type==="driveEvents"} history={history} start={t0-delta} end={t1-delta}
      at={timeNs-delta} delta={delta} replay={region&&onSeek&&toggle&&!live?replay:undefined} seek={onSeek&&!live?seek:undefined}/>:
      <DrivingView type={type} state={state} duration={duration}/>}
    <footer>
      <span title={topics}>{topics||"—"}</span>
      {historyNeeded&&!live&&target?.kind!=="ext"&&!history&&<Button size="sm" icon="search" disabled={!source||run}
        onClick={()=>start(source)}>{l("scan")}</Button>}
      <span title={status} role="status">{status}</span>
    </footer>
  </section>;
}
