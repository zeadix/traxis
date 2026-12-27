import {lazy,Suspense,createContext,useContext,useEffect,useMemo,useState,useSyncExternalStore} from "react";
import type {Annotation} from "./annotations";
import type {TimelineProps} from "./Timeline";
import {Button} from "./ui/Button";
import {t} from "./i18n";

const EventCenter = lazy(() => import("./timeline/EventCenter"));

export interface ReviewEvent {
  at:number;
  from:number;
  to?:number;
  label:string;
  kind:"signals"|"health"|"log"|"annotations";
  original?:number;
  clock?:string;
}

// Preserve protocol clock identifiers in the event model and in exported datasets.
export function clockLabel(clock?:string) {
  return clock==="log" || clock==="publish" || clock==="header" ? t(`health.clock.${clock}`) : clock ?? "";
}

// Keep event lists scoped to one workspace. Only the expanded strip subscribes.
export function createEventStore(){
  const groups=new Map<symbol, ReviewEvent[]>();
  const listeners=new Set<()=>void>();
  const scanId=Symbol();
  let scan: import("./timeline/eventAudit").Audit | undefined;
  let revision=0;
  return {
    update(id:symbol,items?:ReviewEvent[]){
      if(items?.length) groups.set(id,items);
      else if(!groups.delete(id)) return;
      revision++;
      listeners.forEach(fn=>fn());
    },
    setScan(result?: import("./timeline/eventAudit").Audit) {
      scan = result;
      this.update(scanId, result?.events);
    },
    getScan:()=>scan,
    read:()=>Array.from(groups.values()).flat(),
    subscribe(fn:()=>void){ listeners.add(fn);return ()=>{listeners.delete(fn);}; },
    version:()=>revision,
  };
}
export const EventContext=createContext<ReturnType<typeof createEventStore>|null>(null);
export function useReviewEvents(events:ReviewEvent[]){
  const store=useContext(EventContext);
  const id=useMemo(()=>Symbol(),[]);
  useEffect(()=>{store?.update(id,events);},[id,store,events]);
  useEffect(()=>()=>store?.update(id),[id,store]);
}

export function EventTrack({player,annotations,mark}:{player:TimelineProps;annotations:Annotation[];mark:(ns:number,note:string,end?:number)=>void}){
  const store=useContext(EventContext)!;
  const version=useSyncExternalStore(store.subscribe,store.version);
  const [center,openCenter]=useState(false);
  const [filter,setFilter]=useState("all");
  const [saved,remember]=useState<{at:number;loop?:boolean;region:TimelineProps["loopRegion"]}>();
  const [previewing,preview]=useState(false);
  const [selected,select]=useState<ReviewEvent>();
  const {startNs,endNs,playheadNs,view}=player;
  const events=useMemo(()=>{
    const items=store.read();
    for(const a of annotations)items.push({at:a.timeNs,from:a.timeNs,to:a.t1Ns,label:a.note,kind:"annotations"});
    return items.filter(e=>(e.to??e.at)>=(view?.a??startNs)&&e.from<=(view?.b??endNs)&&(filter==="all"||filter===e.kind)).sort((a,b)=>a.at-b.at);
  },[version,store,filter,annotations,startNs,endNs,view?.a,view?.b]);
  const left=view?.a??startNs,right=view?.b??endNs;
  const bins=useMemo(()=>{
    // One mark per horizontal bin, irrespective of log rate.
    const cells=new Map<number,number>();
    const x=(ns:number)=>Math.min(511,Math.max(0,Math.floor((ns-left)*512/Math.max(1,right-left))));
    for(const event of events){
      const start=x(event.from);
      cells.set(start,Math.max(cells.get(start)??0,x(event.to??event.at)-start,1));
    }
    return [...cells].map(([x,width])=><rect key={x} x={x} width={width} y={3} height={8}/>);
  },[events,left,right]);
  const active=selected?events.findIndex(e=>e.at===selected.at&&e.kind===selected.kind&&e.label===selected.label):-1;
  function nearest(ns:number){
    if(!events.length)return -1;
    let l=0,r=events.length-1;
    while(l<r){
      const m=(l+r)>>1;
      if(events[m].at<ns)l=m+1;else r=m;
    }
    return l && ns-events[l-1].at<events[l].at-ns?l-1:l;
  }
  const index=active>=0?active:nearest(playheadNs);
  const current=events[index];
  const time=(ns:number)=>((ns-startNs)/1e9).toFixed(3);
  function go(row:ReviewEvent,loop=false){
    remember(old=>old??{at:playheadNs,region:player.loopRegion,loop:player.loop});
    if(loop&&row.to!=null){
      player.onLoopRegionChange?.({a:row.from,b:row.to});
      if(!player.loop)player.onToggleLoop?.();
      preview(true);
    }else if(previewing){
      restore();
    }
    select(row);
    if(player.playing)player.onTogglePlay?.();
    player.onSeek(row.at);
  }
  function restore(){
    if(!saved)return;
    player.onLoopRegionChange?.(saved.region??null);
    if(!!saved.loop!==!!player.loop)player.onToggleLoop?.();
    preview(false);
  }
  const kind=(e:ReviewEvent["kind"])=>t(e==="annotations"?"view.annotations":e==="log"?"panel.log":e==="signals"?"panel.signals":"panel.health");
  return <>
    {current&&<svg viewBox="0 0 512 14" preserveAspectRatio="none" aria-hidden="true" className="xv-event-strip"
      onClick={e=>{
        const box=e.currentTarget.getBoundingClientRect();
        go(events[nearest(left+(right-left)*(e.clientX-box.left)/box.width)]);
      }}>
      {bins}
      <rect className="xv-event-focus" x={Math.max(0,Math.min(510,(current.at-left)*512/Math.max(1,right-left)-1))} width={2} height={14}/>
    </svg>}
    <div className="xv-event-track" data-event-track="">
    <Button size="sm" icon="search" disabled={!player.source || !player.channels?.length || player.source.kind==="live"}
      data-event-center="" onClick={()=>openCenter(true)}>{t("lab.scan")}</Button>
    {center && player.source && player.channels && <Suspense fallback={null}>
      <EventCenter ds={player.source} channels={player.channels} store={store} close={()=>openCenter(false)}
        jump={row=>{go(row);openCenter(false);}} mark={mark}/>
    </Suspense>}
    <select className="xv-select" aria-label={t("ux.events")} value={filter} onChange={e=>{setFilter(e.target.value);select(undefined);}}>
      <option value="all">{t("ux.fit")}</option>
      {(["signals","health","log","annotations"] as const).map(k=><option key={k} value={k}>{kind(k)}</option>)}
    </select>
    <Button size="sm" icon="skip-back" title={t("ux.previous")} aria-label={t("ux.previous")} disabled={!current} onClick={()=>go(events[(index+events.length-1)%events.length])}/>
    <Button size="sm" icon="skip-forward" title={t("ux.next")} aria-label={t("ux.next")} disabled={!current} onClick={()=>go(events[(index+1)%events.length])}/>
    <span>{current?index+1:0}/{events.length}</span>
    {current ? <>
      <select className="xv-select xv-event-pick" value={index} aria-label={t("ux.details")} title={current.label+(current.original!=null?" · "+t("ux.clockHint")+" "+clockLabel(current.clock)+" "+current.original+" ns":"")}
        onChange={e=>go(events[Number(e.target.value)])}>
        {events.slice(Math.max(0,index-100),index+101).map((e,i)=>{
          const pos=Math.max(0,index-100)+i;
          return <option key={pos} value={pos}>{time(e.from)}{e.to!=null?"–"+time(e.to):""} s · {kind(e.kind)} · {e.label}</option>;
        })}
      </select>
      <Button size="sm" onClick={()=>go(current)}>{time(current.at)} s</Button>
      {current.to!=null&&current.to>current.from&&<Button size="sm" onClick={()=>go(current,true)}>{t("ux.region")}</Button>}
      {current.kind!=="annotations"&&<Button size="sm" onClick={()=>mark(current.from,current.label,current.to)}>{t("lab.mark")}</Button>}
    </>:<span>{t("ux.noEvents")}</span>}
    {saved!=null&&<Button size="sm" onClick={()=>{if(previewing)restore();player.onSeek(saved.at);remember(undefined);select(undefined);}}>{t("ux.back")}</Button>}
  </div></>;
}
