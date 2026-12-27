import {useEffect,useMemo,useRef,useState} from "react";
import type {DataSource} from "../datasource";
import {message,type Channel} from "../review";
import {obj,num,previousNs,sampleCursor} from "../robot/robotData";
import {memberRows,merge,type ValueAt} from "./signals";
import type {Signals,Point} from "./types";

export const noSettings:Signals=Object.freeze({});
type Readable=DataSource & {decodedAt?:(channel:number,time:number)=>unknown};
const decoded=new WeakMap<DataSource,Map<number,Map<number,Signals>>>();
function decode(ds:Readable,ch:Channel,hit:{ns:number;cursor:number}){
  if(ds.decodedAt)return obj(ds.decodedAt(ch.id,hit.cursor));
  let cache=decoded.get(ds);
  if(!cache){cache=new Map();decoded.set(ds,cache);}
  let records=cache.get(ch.id);
  if(!records){records=new Map();cache.set(ch.id,records);}
  const saved=records.get(hit.ns);
  if(saved)return saved;
  const payload=message(ds,ch,hit.cursor);
  const value=typeof payload==="string"&&ch.topic.endsWith("/robot_description")?{data:payload}:obj(payload);
  if(Object.keys(value).length){
    if(records.size>=256)records.delete(records.keys().next().value!);
    records.set(hit.ns,value);
  }
  return value;
}
export function read(ds:Readable|undefined,ch:Channel,at:number):ValueAt|undefined{
  if(!ds)return;
  try{
    const hit=sampleCursor(ds,ch.id,at);
    if(!hit)return;
    const value=decode(ds,ch,hit);
    if(!Object.keys(value).length)return;
    return {channel:ch,value,ns:hit.ns};
  }catch{return;}
}
export function snapshot(ds:Readable|undefined,channels:Channel[],at:number,maxAge:number){
  const values:ValueAt[]=[];
  for(const ch of channels){
    const row=read(ds,ch,at);
    if(row && at-row.ns<=maxAge)values.push(row);
  }
  return values;
}

type Stamp = Point & {ns:number};
type Series = {identity:object; points:Stamp[]; full:boolean};
// Rewind each channel at its own sample boundaries. Carry only past, unexpired
// values into the union of timestamps, never the next sample from a slow stream.
export function useSeries(ds:Readable|undefined,channels:Channel[],primary:number|null,settings:Signals,
    t0:number,at:number,needHistory:boolean){
  const maxAge=Math.max(0,num(settings.maxAge)??2)*1e9;
  const identity=useMemo(()=>({}),[ds,channels,primary,settings,t0]);
  const [series,publish]=useState<Series>();
  const prev=useRef<Series|undefined>(undefined);
  const current=useMemo(()=>{
    const values=memberRows(snapshot(ds,channels,at,maxAge),settings.deviceMember,primary);
    return {values,data:merge(values,settings,primary)};
  },[identity,at]);
  useEffect(()=>{
    if(!needHistory||!ds?.latest_log_time||!channels.length)return;
    const start=Math.max(t0,at-10e9);
    const keep=prev.current?.identity===identity && prev.current.full ? prev.current.points : [];
    const backwards:Stamp[]=[];
    const active=channels.map(ch=>read(ds,ch,at));
    let timer=0;
    const collect=()=>{
      const until=performance.now()+3;
      let full=true;
      while(backwards.length<1200){
        let ns=-1;
        for(const row of active)if(row && row.ns>ns)ns=row.ns;
        if(ns<start)break;
        if(keep.length && ns===keep.at(-1)!.ns){
          for(let i=keep.length-1;i>=0 && keep[i].ns>=start && backwards.length<1200;i--)backwards.push(keep[i]);
          break;
        }
        const rows=memberRows(active.filter((v):v is ValueAt=>!!v&&ns-v.ns<=maxAge),settings.deviceMember,primary);
        const data=rows.length===1 && !settings.mapping && !settings.partNames && rows[0].channel.schemaName?.startsWith("traxis.pro.")
          ?rows[0].value:merge(rows,settings,primary);
        backwards.push({t:(ns-t0)/1e9,ns,data});
        for(let i=0;i<active.length;i++)if(active[i]?.ns===ns){
          const next=read(ds,channels[i],previousNs(ns));
          active[i]=next && next.ns<ns?next:undefined;
        }
        if(performance.now()>=until){full=false;timer=requestAnimationFrame(collect);break;}
      }
      const item={identity,points:backwards.slice().reverse(),full};
      prev.current=item;
      publish(item);
    };
    collect();
    return ()=>cancelAnimationFrame(timer);
  },[identity,at,needHistory]);
  const history=useMemo(()=>series?.identity===identity
    ?series.points.filter(p=>p.ns<=at&&p.ns>=at-10e9):[],[identity,at,series]);
  return {...current,history};
}
