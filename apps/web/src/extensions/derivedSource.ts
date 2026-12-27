import type { DataSource } from "../datasource";
import type { ChannelLike } from "../panels/registry";
import {liveDerived, type LiveOutput} from "./liveDerived.ts";
import {ExtDataSource} from "./extDataSource.ts";

// Explicit, cancellable snapshots. No plugin invocation from a paint callback.
// A duplicate PTS cannot be disambiguated by raw_message(id,time); reject the
// whole snapshot instead of silently replacing one sample with its neighbour.
export interface DerivedView {
  channel:ChannelLike;
  live?:LiveOutput;
  attach(source:DataSource):DataSource;
}
export async function materialize(ds:DataSource, channels:ChannelLike[], input:number, topic:string,
  invoke:(payload:Record<string,unknown>)=>Promise<unknown>, signal:AbortSignal):Promise<DerivedView> {
  const source=channels.find(c=>c.id===input);
  signal.throwIfAborted();
  if (!source || channels.some(c=>c.topic===topic)) throw Error("invalid channel");
  const used=new Set(channels.map(c=>c.id));
  let id=65534;
  while(id>0 && used.has(id)) id--;
  if(!id)throw Error("channel limit");
  if (ds.kind==="live") {
    if (ds.isDerivedChannel?.(input) || channels.filter(c=>ds.isDerivedChannel?.(c.id)).length>=4)
      throw Error("invalid live input");
    return liveDerived(source,topic,id,invoke);
  }
  if (!source.count || source.count>10000 || !ds.info) throw Error("invalid channel");
  const {startNs,endNs}=ds.info;
  signal.throwIfAborted();
  const args:[number,number,number,string,string]=[input,startNs,endNs,"__size",""];
  const index=ds.queryReady?await ds.queryReady("numeric_series",args):ds.numeric_series(...args);
  const {times,values}=JSON.parse(String(index)) as {times:number[];values:number[]};
  if(times.length!==source.count || values.length!==times.length ||
      times.some((n,i)=> !Number.isFinite(n) || (i>0&&times[i-1]>=n)) ||
      values.some(size=>!Number.isFinite(size)||size<0||size>1024*1024))throw Error("incomplete channel");
  const output=new ExtDataSource(topic);
  let total=0;
  const encoder=new TextEncoder();
  for(let i=0;i<times.length;i+=4) {
    signal.throwIfAborted();
    const batch=await Promise.all(times.slice(i,i+4).map(async time=>{
      const message=ds.queryReady?await ds.queryReady("raw_message",[input,time]):ds.raw_message(input,time);
      signal.throwIfAborted();
      const parsed=JSON.parse(String(message));
      if(parsed.t!==time||typeof parsed.base64!=="string"||parsed.base64.length>1400000)throw Error("sample mismatch");
      return invoke({...parsed,timeNs:time,mode:"snapshot",encoding:source.encoding,schemaName:source.schemaName});
    }));
    for(const [j,value] of batch.entries()) {
      signal.throwIfAborted();
      const text=JSON.stringify(value);
      if(text===undefined)throw Error("not JSON");
      const length=encoder.encode(text).length;
      total+=length;
      if(total>16*1024*1024||!output.ingestJson(topic,"json",times[i+j],JSON.parse(text),length))
        throw Error("snapshot limit");
    }
  }
  output.finish();
  const channel:ChannelLike={...JSON.parse(output.channels_json())[0],id,trackId:-1};
  return {channel,attach(base) {
    const facade=Object.create(base) as DataSource;
    const custom:Record<string,(...args:unknown[])=>unknown>={};
    // Keep the source's URL, native methods, block caches and video worker.
    for(const name of ["raw_message","raw_message_bytes","numeric_series","decodedAt","image_message","latest_log_time",
      "ros_decode_message","log_messages","query_messages","channel_window_stats_json"] as const){
      const fn=(output as unknown as Record<string,Function>)[name];
      custom[name]=(...args)=>{
        const result=fn.call(output,1,...args.slice(1));
        if((name==="raw_message"||name==="image_message")&&result)
          return JSON.stringify({...JSON.parse(result),channel:id});
        return result;
      };
      Object.defineProperty(facade,name,{value:(...args:unknown[])=>args[0]===id ?
        custom[name](...args):(base as unknown as Record<string,Function>)[name]?.(...args)});
    }
    if(base.queryReady) facade.queryReady=async(name,args)=>args[0]===id && Object.hasOwn(custom,name)
      ?custom[name](...args):base.queryReady!(name,args);
    if(base.pack_paths_for_channels) facade.pack_paths_for_channels=ids=>
      base.pack_paths_for_channels!(ids.filter(c=>c!==id));
    facade.isDerivedChannel=(channelId)=>channelId===id||!!base.isDerivedChannel?.(channelId);
    return facade;
  }};
}
