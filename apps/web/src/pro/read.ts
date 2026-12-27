import {useEffect,useMemo,useRef,useState} from "react";
import type {DataSource} from "../datasource";
import {message,type Channel} from "../review";
import {obj,num,sampleCursor} from "../robot/robotData";
import {memberRows,merge,type ValueAt} from "./signals";
import type {Signals} from "./types";
import type {Packet,Stamp} from "./historyBatch";
import {createHistoryReader} from "./historyReader";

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

// WASM and live sources own their cursors. Only byte retrieval stays here;
// history JSON parsing, reassembly, expiry and mapping run in bounded batches.
function historyPacket(ds:Readable,ch:Channel,at:number):Packet|undefined {
  try {
    const hit=sampleCursor(ds,ch.id,at);
    if(!hit)return;
    const {ns,cursor}=hit;
    const saved=decoded.get(ds)?.get(ch.id)?.get(ns);
    if(saved||ds.decodedAt)return {channel:ch,ns,type:"decoded",value:saved??obj(ds.decodedAt!(ch.id,cursor))};
    if(ch.encoding.toLowerCase()==="json"){
      const bytes=ds.raw_message_bytes?.(ch.id,cursor);
      if(bytes)return {channel:ch,ns,type:"json",bytes:bytes.byteLength===bytes.buffer.byteLength?bytes:new Uint8Array(bytes)};
      return {channel:ch,ns,type:"base64",text:ds.raw_message(ch.id,cursor)};
    }
    if(ds.ros_decode_message)return {channel:ch,ns,type:"ros",text:ds.ros_decode_message(ch.id,cursor)};
  }catch{return;}
}

type Series = {identity:object; points:Stamp[]; full:boolean};
// Rewind each channel at its own sample boundaries. Carry only past, unexpired
// values into the union of timestamps, never the next sample from a slow stream.
export function useSeries(ds:Readable|undefined,channels:Channel[],primary:number|null,settings:Signals,
    t0:number,at:number,needHistory:boolean){
  const maxAge=Math.max(0,num(settings.maxAge)??2)*1e9;
  const identity=useMemo(()=>({}),[ds,channels,primary,settings,t0]);
  const [series,publish]=useState<Series>();
  const reader=useRef<ReturnType<typeof createHistoryReader>|undefined>(undefined);
  const current=useMemo(()=>{
    const values=memberRows(snapshot(ds,channels,at,maxAge),settings.deviceMember,primary);
    return {values,data:merge(values,settings,primary)};
  },[identity,at]);
  useEffect(()=>{
    if(!needHistory||!ds?.latest_log_time||!channels.length)return;
    const currentReader=createHistoryReader({
      t0, maxAge, primary,
      channels:channels.map(({id,topic,encoding,schemaName})=>({id,topic,encoding,schemaName})),
      settings:{mapping:settings.mapping,partNames:settings.partNames,deviceMember:settings.deviceMember},
      read:(ch,ns)=>historyPacket(ds,ch,ns),
      publish:(points,full)=>publish({identity,points,full}),
    });
    reader.current=currentReader;
    return ()=>{
      currentReader.dispose();
      reader.current=undefined;
    };
  },[identity,needHistory]);
  useEffect(()=>{reader.current?.seek(at);},[identity,at,needHistory]);
  const history=useMemo(()=>series?.identity===identity
    ?series.points.filter(p=>p.ns<=at&&p.ns>=at-10e9):[],[identity,at,series]);
  return {...current,history,complete:series?.identity===identity&&series.full};
}
