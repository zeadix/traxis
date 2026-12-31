import type {DrivingState} from "./types";
import {mapDriving, type Profile} from "./mapping.ts";
import type {ChannelLike} from "../panels/registry";

export type Observation = {channel:ChannelLike; value:unknown; ns:bigint};
export type Span = {start:bigint; end:bigint; value:string};
export type Incident = {ns:bigint; field:string; value:string; prior?:string; reason?:string; active?:string};
export interface History {
  lanes:Record<string,Span[]>;
  events:Incident[];
  partial:boolean;
  count:number;
}

const lanes = ["control_mode","operation_mode","control_enabled","in_transition","active_function","phase","takeover_request","event","fault_code"] as const;
export function emptyHistory():History {
  return {lanes:{},events:[],count:0,partial:false};
}

// Retain state transitions, never retain the per-frame parking geometry in the index.
export function historyBuilder(age:bigint, profile?:Profile) {
  const result=emptyHistory();
  const samples=new Map<number,Observation>();
  const open=new Map<string,Span>();
  let last:bigint|undefined, spans=0;
  function update(ns:bigint, report:boolean) {
    const state:DrivingState=mapDriving([...samples.values()],profile);
    const values=new Map<string,string>();
    for(const field of lanes) {
      const v=state[field];
      if(v!==undefined && v!=="") values.set(field,String(v));
    }
    for(const [name,v] of Object.entries(state.functions??{}))values.set("functions."+name,v);
    const previous=open.get("control_mode")?.value;
    for (const [key,span] of open) {
      span.end=ns;
      if(values.get(key)!==span.value)open.delete(key);
    }
    for (const [field,value] of values) {
      if(open.has(field))continue;
      if(++spans>24000){result.partial=true;return false;}
      const span={start:ns,end:ns,value};
      (result.lanes[field]??=[]).push(span);
      open.set(field,span);
      // Unknown intervals are not evidence of an exit or takeover. Only
      // explicit requests, overrides, faults and matching transitions qualify.
      const relevant=field==="control_mode" && (previous!==undefined||value==="EMERGENCY") ||
        field==="phase" && ["TAKEOVER","ABORTED","FAILED","PAUSED","COMPLETED"].includes(value) ||
        field==="event" && !["NONE","OFF","0"].includes(value) ||
        field==="fault_code" && !["NONE","NO_ERROR","0","OK"].includes(value) ||
        field==="takeover_request" && value==="true" ||
        field.startsWith("functions.") && (["LIMITED","FAULT","FAILED"].includes(value)
          || field==="functions.AEB" && ["ACTIVE","BRAKING"].includes(value.toUpperCase()));
      if(report && relevant)result.events.push({ns,field,value,prior:field==="control_mode"?previous:undefined,
        reason:state.reason,active:state.active_function});
    }
    return true;
  }
  function expire(until:bigint) {
    while(samples.size) {
      let expiry=until;
      for(const row of samples.values())if(row.ns+age<expiry)expiry=row.ns+age;
      if(expiry>=until)break;
      for(const [id,row] of samples)if(row.ns+age<=expiry)samples.delete(id);
      if(!update(expiry,false))return false;
    }
    return true;
  }
  // Commit all channels on one log tick together, including across batch
  // boundaries. A second record on the same channel starts a new observation.
  const tick=new Set<number>();
  function flush(){
    if(!tick.size||last===undefined)return true;
    tick.clear();
    return update(last,true);
  }
  return {
    result,
    append(row:Observation) {
      if(last!==undefined && row.ns<last){result.partial=true;return false;}
      if(row.ns!==last||tick.has(row.channel.id)){
        if(!flush()||!expire(row.ns))return false;
      }
      tick.add(row.channel.id);
      last=row.ns;
      result.count++;
      if(row.value==null){samples.delete(row.channel.id);result.partial=true;}
      else samples.set(row.channel.id,row);
      return true;
    },
    finish(end:bigint) {
      if(flush() && spans<=24000 && last!==undefined && end>last && expire(end)) for(const span of open.values())span.end=end;
      return result;
    },
  };
}

export function atTime(spans:Span[]|undefined, time:bigint) {
  if(!spans)return;
  let lo=0,hi=spans.length;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(spans[mid].start<=time)lo=mid+1;else hi=mid;
  }
  if(lo && spans[lo-1].end>=time)return spans[lo-1];
}

export function eventExport(events:Incident[],delta:number) {
  return JSON.stringify(events.map(({ns,...fields})=>({
    log_time_ns:ns.toString(),workspace_time_ns:String(ns+BigInt(delta)),...fields,
  })),null,2);
}
