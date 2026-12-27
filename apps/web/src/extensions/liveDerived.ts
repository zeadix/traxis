import type { DataSource } from "../datasource";
import type { ChannelLike } from "../panels/registry";
import { LiveDataSource, toBase64, type LiveMessage } from "../liveDataSource.ts";
import type { DerivedView } from "./derivedSource";

export interface LiveOutput {
  start(source:DataSource,changed:()=>void):()=>void;
  stats:{published:number; dropped:number; errors:number};
}

const MAX_ITEM=1024*1024;
const MAX_QUEUE=4*MAX_ITEM;
const MAX_PENDING=64;
const encoder=new TextEncoder();

// Live output is workspace-owned. It never writes into the device, the source
// topic list, or the source ring. Selection and render frequency are irrelevant.
export function liveDerived(input:ChannelLike,topic:string,id:number,
  invoke:(payload:Record<string,unknown>)=>Promise<unknown>):DerivedView {
  const channel:ChannelLike={id,topic,encoding:"json",kind:"state",schemaName:"json",trackId:-1,
    paths:[],count:0,recommendedPanel:"plot"};
  const stats={published:0,dropped:0,errors:0};
  let output=new LiveDataSource(topic);
  const live:LiveOutput={stats,start(source,changed) {
    const ds=source as unknown as LiveDataSource;
    const pending:{message:Pick<LiveMessage,"bytes"|"tNs">;sequence:number}[]=[];
    let stopped=false,working=false,queued=0,sequence=0;
    let update:ReturnType<typeof setTimeout>|undefined;
    const refresh=()=>{
      if (update!==undefined || stopped) return;
      update=setTimeout(()=>{
        update=undefined;
        const latest=JSON.parse(output.channels_json())[0];
        channel.count=latest?.count??0;
        channel.paths=latest?.paths??[];
        changed();
      },stats.published===1?0:250);
    };
    async function drain() {
      while (pending.length && !stopped) {
        const {message,sequence}=pending.shift()!;
        queued-=message.bytes.length;
        try {
          const result=await invoke({mode:"live",topic:input.topic,channel:input.id,
            timeNs:message.tNs,t:message.tNs,size:message.bytes.length,encoding:input.encoding,
            schemaName:input.schemaName,sequence,dropped:stats.dropped,base64:toBase64(message.bytes)});
          if (stopped) return;
          const json=JSON.stringify(result);
          if (json===undefined) throw Error("invalid derived result");
          if (json.length>MAX_ITEM || encoder.encode(json).length>MAX_ITEM) stats.dropped++;
          else {
            output.ingest(topic,"json","json","json",undefined,JSON.parse(json),message.tNs);
            stats.published++;
          }
        } catch {
          if (!stopped) stats.errors++;
        }
        refresh();
      }
      working=false;
    }
    function enqueue({tNs,bytes}:LiveMessage) {
      if (stopped) return;
      sequence++;
      if (bytes.length>MAX_ITEM) {
        stats.dropped++;
        refresh();
        return;
      }
      while (pending.length>=MAX_PENDING || queued+bytes.length>MAX_QUEUE) {
        queued-=pending.shift()!.message.bytes.length;
        stats.dropped++;
      }
      pending.push({sequence,message:{tNs,bytes}});
      queued+=bytes.length;
      if (!working) {
        working=true;
        // Never invoke an extension inside the bridge's receive callback.
        queueMicrotask(()=>void drain());
      }
    }
    const unsubscribe=ds.observeSamples(input.id,enqueue);
    for (const message of ds.history(input.id,Infinity,1)) enqueue(message);
    return ()=>{
      stopped=true;
      unsubscribe();
      clearTimeout(update);
      pending.length=0;
      output=new LiveDataSource(topic);
    };
  }};
  return {channel,live,attach(base) {
    const facade=Object.create(base) as DataSource;
    for (const name of ["raw_message","raw_message_bytes","numeric_series","latest_log_time",
      "ros_decode_message","log_messages","history","observe"] as const) {
      Object.defineProperty(facade,name,{value:(channelId:number,...args:unknown[])=>{
        const derived=channelId===id;
        const owner=derived?output:base;
        const fn=(owner as unknown as Record<string,Function>)[name];
        const result=fn.call(owner,derived?1:channelId,...args);
        return derived && name==="raw_message"?JSON.stringify({...JSON.parse(result),channel:id,topic}):result;
      }});
    }
    facade.isDerivedChannel=channelId=>channelId===id || !!base.isDerivedChannel?.(channelId);
    return facade;
  }};
}
