import { useMemo, useRef, type PointerEvent } from "react";
import type { ProProps, Signals } from "../types";
import { list, maxGap, number, obj, readArms } from "./analysis";
import { fmt, labels } from "./ui";

function fingerLoad(data:Signals, digit:string) {
  const hits=list(data.fingers).filter(f=>obj(f).id===digit);
  if (hits.length===1) return number(obj(hits[0]).forceN);
}

export function Trend({history,seek,live,digit,en}:Pick<ProProps,"history"|"seek"|"live"|"en">&{digit?:string}) {
  const l=labels(en);
  const series=useMemo(()=>{
    const values=history.map(({t,data})=>{
      const pair=digit==null?readArms(data):[];
      const v=digit==null?pair.map(arm=>number(arm.widthM)):[fingerLoad(data,digit)];
      return {t,v,grips:pair.map(arm=>typeof arm.grip==="boolean"?Number(arm.grip):undefined)};
    });
    const start=values[0]?.t??0, end=values.at(-1)?.t??0;
    const discrete=digit==null && !values.some(row=>row.v.some(v=>v!=null));
    const rows=values.map(row=>discrete?row.grips:row.v);
    const available=rows.flat().filter((v):v is number=>v!=null);
    const min=Math.min(0,...available), max=Math.max(.0001,...available);
    const paths=Array.from({length:digit==null?2:1},(_,i)=>{
      let d="",prev=-Infinity;
      for (const [n,{t}] of values.entries()) {
        const value=rows[n][i];
        if (value==null) {prev=-Infinity;continue;}
        const x=((t-start)*400/Math.max(.001,end-start)).toFixed(2);
        const y=(27-24*(value-min)/(max-min)).toFixed(2);
        d+=t-prev>maxGap?"M"+x+","+y:discrete?"H"+x+"V"+y:"L"+x+","+y;
        prev=t;
      }
      return d;
    });
    return {start,end,paths,discrete,hasData:available.length>0};
  },[history,digit]);
  const {start,end,paths,discrete,hasData}=series;
  const enabled=!live && hasData && end>start;
  const drag=useRef<{pointer:number;from:number;to:number}|null>(null);
  const move=(event:PointerEvent<SVGSVGElement>)=>{
    const lock=drag.current;
    if (!lock || lock.pointer!==event.pointerId) return;
    const box=event.currentTarget.getBoundingClientRect();
    if (box.width) seek(lock.from+(lock.to-lock.from)*Math.max(0,Math.min(1,(event.clientX-box.left)/box.width)));
  };
  const label=digit==null?l(discrete?"grip":"width"):digit+" · N";
  return <div className="pr-trend">
    <span>{label}{digit==null && <small>L ─　R ┄</small>}</span>
    <svg viewBox="0 0 400 30" width="100%" height="30" preserveAspectRatio="none"
      role="slider" tabIndex={enabled?0:-1} aria-disabled={!enabled}
      aria-valuenow={end} aria-valuemin={start} aria-valuemax={end} aria-label={label}
      onPointerDown={event=>{
        if (!enabled || event.button!==0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current={pointer:event.pointerId,from:start,to:end};
        move(event);
      }}
      onPointerMove={move} onLostPointerCapture={()=>{drag.current=null;}}
      onKeyDown={event=>{
        if (!enabled || !["ArrowLeft","ArrowRight","Home"].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        seek(event.key==="Home"?start:Math.max(0,end+(event.key==="ArrowLeft"?-.1:.1)));
      }}>
      <path d="M0 27H400 M0 3H400" stroke="var(--xv-canvas-grid)"/>
      {paths.map((path,i)=><path key={i} d={path} stroke={i?"var(--xv-series-3)":"var(--xv-series-1)"}
        fill="none" strokeWidth="1.8" strokeDasharray={i?"5 3":undefined} vectorEffect="non-scaling-stroke"/>)}
    </svg>
    <span>{hasData?fmt(end,2," s"):"—"}</span>
  </div>;
}
