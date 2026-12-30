import {memo, useEffect, useState, useSyncExternalStore} from "react";
import {getLocale,subscribeLang} from "../i18n";
import type {FrameSource} from "../frame-source";
import type {RangeStats} from "../rangeLoader";
import {rangeStats} from "../sparsePack";
import type {XvpPackage} from "../wasm";
import labels from "./streamTiming.json" with {type:"json"};
import {words} from "./guide";

const mb=(bytes:number)=>(bytes/1_000_000).toFixed(2)+" MB";

// Poll only while the selected sample is visible. Do not count passages through
// a decoded-frame ring as network reads or persistent-cache hits.
export default memo(function StreamTiming({pkg,source}:{pkg:XvpPackage; source:FrameSource|null}) {
  const lang=useSyncExternalStore(subscribeLang,getLocale);
  const [reading,setReading]=useState<number[]>();
  useEffect(()=>{
    let stopped=false, pending=false;
    async function sample() {
      if(document.hidden || pending)return;
      pending=true;
      try {
        const video=await source?.workerRpc?.("range_stats") as RangeStats | null | undefined;
        if(stopped)return;
        const main=rangeStats(pkg);
        const sum=(key:"bytes"|"cacheBytes"|"requests")=>(main?.[key]??0)+(video?.[key]??0);
        const next=main||video ? [sum("bytes"),sum("cacheBytes"),sum("requests")] : undefined;
        setReading(previous=>previous?.every((n,i)=>n===next?.[i])?previous:next);
      } catch {
        if(!stopped)setReading(undefined);
      } finally { pending=false; }
    }
    void sample();
    const timer=window.setInterval(sample,1000);
    return ()=>{stopped=true;window.clearInterval(timer);};
  },[pkg,source]);

  return <div className="xv-lab-bar" data-stream-ranges="" title={words(labels.note,lang)}>
    <span>{words(labels.network,lang)} <b>{reading?mb(reading[0]):"—"}</b></span>
    <span>{words(labels.cache,lang)} <b>{reading?mb(reading[1]):"—"}</b></span>
    <span>{words(labels.requests,lang)} <b>{reading?.[2]??"—"}</b></span>
  </div>;
});
