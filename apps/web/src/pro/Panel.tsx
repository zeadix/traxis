import {lazy,Suspense,useEffect,useMemo,useState} from "react";
import {ensurePacksForChannels} from "../loader";
import {comparison,comparedTime} from "./replay";
import {streamControls} from "../showcase/stream";
import {t} from "../i18n";
import type {ChannelLike,PanelInstance} from "../panels/registry";
import type {DataSource} from "../datasource";
import {Button} from "../ui/Button";
import {list,num,obj,str} from "../robot/robotData";
import {channelsFor,devices,scope,memberGroup,motors} from "./signals";
import {label as l,profileName} from "./labels";
import {read,useSeries,noSettings} from "./read";
import {useDevices} from "./context";
import {useSlots} from "./robot/ui";
import type {ProProps} from "./types";
import "./pro.css";

const Robot=lazy(()=>import("./robot/index"));
const Nav=lazy(()=>import("./nav/index"));
const Vehicle=lazy(()=>import("./Vehicle"));
const Model=lazy(()=>import("./Model"));
type Props={ds?:DataSource|null; win:PanelInstance; channels:ChannelLike[]; t0:number; t1:number; timeNs:number;
  en:boolean; onSeek?:(n:number)=>void; set:ProProps["set"]; playing:boolean;pause?:()=>void};
const historyKinds=new Set(["R2","R3","R6","R7","R8","A2","A3","M3","M4","M5","C4","demoTracking","C2"]);

function Devices({ds,channels,timeNs,win,owner}:Props & {owner:string}){
  const groups=devices(channels,c=>read(ds??undefined,c,timeNs)?.value??{});
  const {active,choose}=useDevices();
  const age=Math.max(0,num(win.settings?.maxAge)??2);
  const [pins,pin]=useState<string[]>([]);
  const focus=owner+"focus";
  return <section className="pr-list">
    {groups.slice().sort((a,b)=>Number(pins.includes(b.id))-Number(pins.includes(a.id))).map(group=>{
      let count=0,last=-1;
      for(const c of group.channels){
        let ts;
        try{ts=ds?.latest_log_time?.(c.id,timeNs);}catch{continue;}
        if(ts!=null&&ts>=0&&ts<=timeNs){last=Math.max(last,ts);if(timeNs-ts<=age*1e9)count++;}
      }
      const health=last<0?l("noRecord"):count?l("valid"):ds?.kind==="live"?l("lost"):l("interrupted");
      const pinned=pins.includes(group.id);
      return <article key={group.id} data-pinned={pinned}>
        <Button active={active[focus]===group.id} aria-pressed={active[focus]===group.id}
        onClick={()=>choose(focus,active[focus]===group.id?"":group.id)} title={group.evidence.join("\n")}>
        <b>{group.id}</b><span>{profileName(group.profile)}</span>
        <span>{l("coverage")} {count}/{group.channels.length}</span>
        <small>{l("age")} {last<0?"—":((timeNs-last)/1e9).toFixed(2)+" s"}</small>
      </Button>
      <div><span>{health}</span><Button size="sm" active={pinned} aria-pressed={pinned}
        onClick={()=>pin(pinned?pins.filter(p=>p!==group.id):[...pins,group.id])}>{l("pin")}</Button></div>
      </article>;
    })}
    {!groups.length&&<p>{l("empty")}</p>}
  </section>;
}

function Actuators(props:ProProps){
  const {data,selected,select,history}=props;
  const current=motors(data);
  const rows=useSlots(current.map((r,i)=>({id:String(r.id??i),row:r})),id=>({id,row:{id,absent:true}}))
    .map(entry=>entry.row);
  const leader=rows.find(row=>String(row.id)===selected)??rows[0];
  const speeds=rows.some(row=>num(row.velocity)!=null);
  const series=useMemo(()=>leader?history.slice(-240).map(({data,t})=>{
    const motor=motors(data).find(row=>row.id===leader.id);
    return {t,y:num(motor?.[speeds?"velocity":"rpm"])};
  }):[],[history,leader?.id,speeds]);
  const ys=series.flatMap(({y})=>y==null?[]:[y]);
  const range=Math.max(1,...ys.map(Math.abs));
  const duration=series.length?series.at(-1)!.t-series[0].t:0;
  const model=str(props.settings.bodyType)||str(data.deviceType);
  const hasModel=model!=="off"&&(list(data.feet).length>0||["quad-flight","fixed-wing","usv","harbor-ais"].includes(model));
  return <div className="pr-motor">
    {hasModel&&<Model {...props} data={{...data,deviceType:model,motors:rows}}/>}
    <div className="pr-matrix">
      <table><thead><tr>{[l("joint"),speeds?"rad/s":"rpm","A","°C",l("load"),l("command")+" %",l("health")].map(col=><th key={col}>{col}</th>)}</tr></thead>
        <tbody>{rows.map((r,i)=>{
          const id=String(r.id??i+1);
          return <tr key={i} data-selected={id===selected}>
            <th><Button size="sm" disabled={r.absent===true} active={selected===id} onClick={()=>select(id)}>{id}</Button></th>
            {[speeds?r.velocity:r.rpm,r.current,r.temp,r.effort,r.command].map((v,j)=>
              <td key={j}>{num(v)?.toFixed(j===0&&!speeds?0:1)??"—"}</td>)}
            <td>{typeof r.fault==="boolean"?(r.fault?l("fault"):l("normal")):str(r.fault)||(num(r.fault)??"—")}</td>
          </tr>;
        })}</tbody>
      </table>
      {!rows.length&&<p>{l("unavailable")}</p>}
      {duration>0&&ys.length>1&&<div className="pr-spark">
        <span>{String(leader.id)} · {speeds?"rad/s":"rpm"}</span>
        <svg viewBox="0 0 300 58" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 29H300" stroke="var(--xv-canvas-grid)"/>
          <path d={series.map(({t,y},i)=>y==null?"":(i===0||series[i-1].y==null||t-series[i-1].t>0.5?"M":"L")+
            ((t-series[0].t)*300/duration).toFixed(2)+" "+(29-y/range*26).toFixed(2)).join("")}
            fill="none" stroke="var(--xv-series-1)" strokeWidth={1.7} vectorEffect="non-scaling-stroke"/>
        </svg>
      </div>}
    </div>
  </div>;
}

export default function Panel(props:Props){
  const {t0,t1,timeNs,en,onSeek,set}=props;
  const {active,choose,versions,readers}=useDevices();
  const {win,channels,version,name,delta}=useMemo(()=>comparison(versions,props.win,props.channels),[versions,props.win,props.channels]);
  const target=version?.pkg;
  const [status,report]=useState({failed:false,epoch:0});
  const timeOK=target&&comparedTime(timeNs,delta,target.info.startNs,target.info.endNs)!=null;
  const ds=name?timeOK?target:undefined:props.ds;
  const owner=name?JSON.stringify([name])+":":"";
  const focus=active[owner+"focus"];
  const kind=win.type.replace(/^pro/,"");
  const settings=win.settings??noSettings;
  const pool=useMemo(()=>{
    if(kind==="C1")return [];
    if(focus && win.bindId==null && !settings.device && !settings.unbound)
      return channelsFor({...win,settings:{...settings,device:focus}},channels);
    return channelsFor(win,channels);
  },[win,channels,focus,status.epoch]);
  const ids=pool.map(c=>c.id).join(",");
  useEffect(()=>{
    if(!target||!timeOK||!ids)return;
    let disposed=false;
    void ensurePacksForChannels(target,target.baseUrl,ids.split(",").map(Number),{timeNs:timeNs-delta}).then(result=>{
      if(!disposed)report(s=>({failed:!!result.missing.length,epoch:s.epoch+1}));
    },()=>{if(!disposed)report(s=>({...s,failed:true}));});
    return ()=>{disposed=true;};
  },[target,ids,delta,timeOK,props.playing?undefined:timeNs]);
  // Only inspect the original unfiltered message on explicit request. This
  // avoids re-rendering the settings pane on each high-rate sample.
  useEffect(()=>{
    if(!ds||win.bindId==null||kind==="C1")return;
    const channel=pool.find(ch=>ch.id===win.bindId);
    if(!channel)return;
    const preview=()=>read(ds,channel,timeNs-delta);
    readers.set(win.id,preview);
    return ()=>{if(readers.get(win.id)===preview)readers.delete(win.id);};
  },[ds,win.id,win.bindId,kind,pool,timeNs,delta,readers]);
  const group=pool.length?scope(pool[0]):"";
  const member=obj(settings.deviceMember);
  const ownerGroup=owner+memberGroup(group,settings.deviceMember);
  const {data,history,values}=useSeries(ds??undefined,pool,win.bindId,settings,t0-delta,timeNs-delta,historyKinds.has(kind)||settings.contactThresholdN!=null);
  const model=kind==="demoCockpit" && settings.streamModel===true && !settings.mapping && ds && pool.length===1
    ? streamControls(ds.baseUrl,pool[0].topic,data) : undefined;
  const api:ProProps={kind,data:model??data,history,t:(timeNs-t0)/1e9,duration:(t1-t0)/1e9,en,settings,live:ds?.kind==="live",
    selected:active[ownerGroup]??"",select:id=>choose(ownerGroup,id),set,seek:seconds=>{
      if(!Number.isFinite(seconds))return;
      if(props.playing)props.pause?.();
      onSeek?.(Math.max(t0,Math.min(t1,t0+Math.round(seconds*1e9))));
    }};
  const conflicts=list(data.$conflicts).filter(key=>key!=="header"&&key!=="timestamp");
  const sourceLabel=model ? t("scene3d.syntheticWorld") : (kind==="demoCockpit" || kind==="demoChassis") && pool.length===1 ? pool[0].topic : group;
  const issue=name&&(!target||status.failed)?l("noSource"):name&&!timeOK?l("outOfRange"):kind==="C1"?"":!pool.length?l("need"):!values.length?l(settings.deviceMember?"memberMissing":"empty"):conflicts.length?l("collision"):"";
  return <section className="xv-pro" data-pro-kind={kind} data-pro-device={group} data-pro-t={api.t}>
    <div className="pr-scene"><Suspense fallback={null}>
      {kind==="C1"?<Devices {...props} key={owner} ds={ds} channels={channels} timeNs={timeNs-delta} owner={owner}/>:kind==="C2"?<Actuators key={ownerGroup+ids} {...api}/>:kind.startsWith("R")?
        <Robot key={JSON.stringify([ownerGroup,ids])} {...api}/>:kind.startsWith("demo")?<Vehicle {...api}/>:<Nav {...api}/>}
    </Suspense></div>
    {(name||kind!=="C1")&&<footer title={pool.map(c=>c.topic).join("\n")}>
      <span>{name&&name+" · "+delta/1e6+" ms · "}{sourceLabel||"—"}{member.id?" · "+str(member.id):""}</span><span role="status" title={conflicts.join(", ")}>{issue}</span>
      {kind!=="C1"&&<span>{values.length}/{pool.length}</span>}
    </footer>}
  </section>;
}
