import {useState,useMemo,useEffect,useRef} from "react";
import type {DataSource} from "../datasource";
import {ensurePacksForChannels} from "../loader";
import {sampleCursor} from "../robot/robotData";
import {read} from "../pro/read";
import {mapDriving,type DrivingRow} from "./mapping";
import {Reader,type Source} from "./scan";

interface Pending {id:number;bytes:Uint8Array;ns:number}
type Binary={key:string;values:Map<number,{ns:number;value:unknown}>};
type Listener=(result:Binary)=>void;
type Request={key:string;rows:Pending[]};

// A single worker per recording/channel group. Deduplicate identical requests
// from multiple views and keep at most one newer frame while decoding.
function decoder(source:Source) {
  const reader=new Reader();
  const listeners=new Set<Listener>();
  let active=true,running:string|undefined,next:Request|undefined,last:Binary|undefined;
  const init=reader.init(source).then(()=>true,()=>false);
  async function request(key:string,rows:Pending[],listener:Listener) {
    if(last?.key===key){listener(last);return;}
    if(running===key){next=undefined;return;}
    next={key,rows};
    if(running)return;
    try{
      while(next&&active){
        const frame:Request=next;
        running=frame.key;
        next=undefined;
        if(!await init||!active)return;
        const values=await reader.request<unknown[]>({op:"snapshot",rows:frame.rows});
        if(!active)return;
        last={key:frame.key,values:new Map(frame.rows.map(({id,ns},i)=>[id,{ns,value:values[i]}]))};
        for(const notify of listeners)notify(last);
      }
    }catch{ /* Terminated workers cannot publish to a different source. */ }
    finally{running=undefined;}
  }
  return {request,listeners,close(){active=false;reader.close();}};
}
const shared=new WeakMap<object, Map<string,ReturnType<typeof decoder>>>();
function subscribe(source:Source,listener:Listener){
  const identity=source.ds.info;
  let sessions=shared.get(identity);
  if(!sessions){sessions=new Map();shared.set(identity,sessions);}
  const key=source.pool.map(c=>c.id).join(",");
  let session=sessions.get(key);
  if(!session){session=decoder(source);sessions.set(key,session);}
  session.listeners.add(listener);
  return {
    request:(key:string,rows:Pending[])=>session.request(key,rows,listener),
    dispose(){
      session.listeners.delete(listener);
      if(!session.listeners.size){sessions.delete(key);session.close();}
    },
  };
}

export function useCurrent(source:Source|undefined,at:number|undefined,playing:boolean,facade?:DataSource){
  const [binary,update]=useState<{source:Source;report:Binary}>();
  const [epoch,bump]=useState(0);
  useEffect(()=>{
    if(!source||at==null||source.ds.kind==="live"||source.ds.kind==="ext")return;
    let active=true;
    const {ds,pool}=source;
    void ensurePacksForChannels(ds,ds.baseUrl,pool.map(c=>c.id),{timeNs:at}).then(()=>{
      if(active)bump(n=>n+1);
    },()=>{});
    return ()=>{active=false;};
  },[source,at!=null,playing?null:at]);
  const snapshot=useMemo(()=>{
    const pending:Pending[]=[],rows:DrivingRow[]=[];
    if(source&&at!=null){
      const {ds,pool,age}=source;
      for(const c of pool){
        const row=read(ds,c,at);
        if(row){if(at-row.ns<=age)rows.push(row);continue;}
        if(!/^(protobuf|cdr|ros1)$/i.test(c.encoding))continue;
        try{
          const hit=sampleCursor(ds,c.id,at);
          if(!hit||at-hit.ns>age)continue;
          const bytes=ds.raw_message_bytes?.(c.id,hit.cursor);
          if(bytes?.length&&bytes.length<=4*1024*1024)pending.push({id:c.id,bytes,ns:hit.ns});
        }catch{ /* missing block */ }
      }
    }
    return {pending,rows};
  },[source,at,epoch,facade]);
  const client=useRef<ReturnType<typeof subscribe>|undefined>(undefined);
  const key=snapshot.pending.map(p=>p.id+":"+p.ns).join(",");
  const needed=!!key;
  useEffect(()=>{
    if(!source||!needed)return;
    const subscription=subscribe(source,report=>update({source,report}));
    client.current=subscription;
    return ()=>{subscription.dispose();client.current=undefined;};
  },[source,needed]);
  useEffect(()=>{
    if(key&&source)void client.current?.request(key,snapshot.pending);
  },[source,key]);
  const rows=snapshot.rows.slice();
  let delayed=false;
  if(source&&binary?.source===source&&at!=null)for(const {id,ns} of snapshot.pending){
    const hit=binary.report.values.get(id);
    if(hit?.value==null)continue;
    // While playing, bridge one short decoder delay. Never borrow a future
    // reading, keep an expired report, or retain a failed or paused seek.
    if(hit.ns!==ns){
      if(!playing||hit.ns>ns||at-hit.ns>Math.min(source.age,250e6))continue;
      delayed=true;
    }
    rows.push({channel:source.pool.find(c=>c.id===id)!,ns:hit.ns,value:hit.value});
  }
  return {state:mapDriving(rows,source?.profile),delayed};
}
