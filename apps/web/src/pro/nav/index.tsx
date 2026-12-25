import { localText } from "../../i18n.ts";
import { useLayoutEffect, useMemo, useState } from "react";
import { subscribeTheme } from "../../theme";
import { useElementSize } from "../../useElementSize";
import { Button } from "../../ui/Button";
import type { ProProps, Signals } from "../types";
import { clamp, list, mission, normalize, object } from "./navigation";
import { fmt, kit, type Draw, type Label } from "./paint";
import { events, flight, gimbal, health, route } from "./flight";
import { ais, depth, drive, fan, fanRadius, helm, shallow, sonar, vessels } from "./marine";
import { controls, wind } from "./shared";
import words from "./words.json";
import "./nav.css";

const draw:Record<string,Draw> = {A1:flight,A2:route,A3:health,A4:gimbal,M1:helm,M2:drive,M3:ais,M4:depth,C3:controls,C4:wind};
function prepare(source:ProProps):ProProps {
  const mapped = Object.keys(object(source.settings.mapping));
  const resolve = (d: Signals) => {
    const result = normalize(d);
    if(result === d || !mapped.length)return result;
    const copy={...result};
    for (const key of mapped) if (!Object.hasOwn(d,key)) delete copy[key];
    return copy;
  };
  return {...source,data: resolve(source.data),history:source.history.map(v=>({t:v.t,data:resolve(v.data)}))};
}

export default function Nav(source:ProProps) {
  const props = useMemo(()=>prepare(source),[source]);
  const {kind,data,history,settings,t,seek,set,en,selected,select} = props;
  const word=(key:Label)=>(en ? localText(words[key][1]) : words[key][0]);
  const {ref,width,height}=useElementSize<HTMLCanvasElement>();
  const [cursor,setCursor]=useState(.5);
  const ships=kind==="M3"?vessels(props):[];
  const route=kind==="A2"?mission(data):undefined;
  const stops=route?route.points.flatMap((p,i)=>p?[i+1]:[]):[];
  const changes=kind==="A3"?events(history,word):[];
  const nearest=kind==="M4"?shallow(props).t:undefined;
  const knots=settings.speedUnit!=="m/s";
  const rcCount=kind==="C3"?Math.max(list(data.rc).length,list(data.rc_raw).length):0;
  const sector=kind==="M5"&&settings.sonarView==="beams";
  const isChart=kind==="A2"||kind==="M4"||kind==="M5"&&!sector||kind==="C4";
  const sel=ships.some(s=>s.id===selected)?selected:ships[0]?.id??"";
  const canSeek=isChart && !props.live && !!history.length;
  useLayoutEffect(()=>{
    const canvas=ref.current;
    if(!canvas || !width || !height)return;
    const p=canvas.getContext("2d");
    if(!p)return;
    const paint=()=>{
      const scale=window.devicePixelRatio||1;
      const px=Math.round(width*scale),py=Math.round(height*scale);
      if(canvas.width!==px)canvas.width=px;
      if(canvas.height!==py)canvas.height=py;
      p.setTransform(scale,0,0,scale,0,0);
      p.clearRect(0,0,width,height);
      const z=kit(p,width,height,en);
      p.save();
      try {
        if(kind==="M5") (sector?fan:sonar)(z,props,cursor);
        else draw[kind]?.(z,props);
        canvas.setAttribute("aria-label",z.speech.join(" · "));
      } finally { p.restore(); }
    };
    paint();
    return subscribeTheme(paint);
  },[ref,width,height,kind,props,cursor,en,sector]);

  return <div className="pr-nav-scroller">
    <div className="pr-nav" data-nav-kind={kind}>
      {route&&<div className="pr-nav-tools">
        <select className="xv-select" aria-label={word("route")} disabled={!stops.length&&!route.origin}
          value={route.origin&&selected==="home"||stops.some(i=>selected==="wp:"+i)?selected:""}
          onChange={e=>select(e.currentTarget.value)}>
          <option value="">{word("route")} · {stops.length}</option>
          {route.origin&&<option value="home">{word("home")}</option>}
          {stops.map(i=><option key={i} value={"wp:"+i}>{word("waypoint")} {i}</option>)}
        </select>
      </div>}
      {kind==="M1"&&<div className="pr-nav-tools">
        {["kn","m/s"].map(unit=><Button key={unit} size="sm" variant="ghost" active={unit==="kn"?knots:!knots}
          aria-pressed={unit==="kn"?knots:!knots} onClick={()=>set("speedUnit",unit)}>{unit}</Button>)}
      </div>}
      {kind==="M2"&&<div className="pr-nav-tools">
        <span>{word("driveType")}</span>
        <select className="xv-select" aria-label={word("driveType")} value={String(settings.driveType??"automatic")}
          onChange={e=>set("driveType",e.currentTarget.value)}>
          {(["automatic","single","twin","differential"] as const).map(v=><option key={v} value={v}>{word(v)}</option>)}
        </select>
      </div>}
      {kind==="C4"&&<div className="pr-nav-tools">
        {(["speed","components"] as const).map(v=><Button key={v} size="sm" variant="ghost"
          active={settings.windPlot==="components"?v==="components":v==="speed"}
          aria-pressed={settings.windPlot==="components"?v==="components":v==="speed"}
          onClick={()=>set("windPlot",v)}>{word(v)}</Button>)}
      </div>}
      {kind==="M3"&&<div className="pr-nav-tools">
        <span>{word("targets")} · {ships.length}</span>
        <select className="xv-select" aria-label={word("select")} disabled={!ships.length} value={sel}
          onChange={e=>select(e.currentTarget.value)}>
          {!ships.length&&<option value="">{word("noTarget")}</option>}
          {ships.map(s=><option key={s.id} value={s.id}>{s.id}{typeof s.row.name==="string"?" · "+s.row.name:""}{s.stale?" · "+word("expire"):""}</option>)}
        </select>
      </div>}
      {kind==="A3"&&<div className="pr-nav-tools">
        <select className="xv-select" value="" aria-label={word("event")} disabled={!changes.length||props.live}
          onChange={e=>seek(Number(e.currentTarget.value))}>
          <option disabled value="">{word("event")}</option>
          {changes.map((c,i)=><option key={i} value={c.t}>{fmt(c.t,"s",2)} · {c.text}</option>)}
        </select>
      </div>}
      {kind==="M4"&&<div className="pr-nav-tools">
        <Button size="sm" variant="ghost" icon="target" disabled={nearest==null||props.live}
          onClick={()=>nearest!=null&&seek(nearest)}>{word("shallow")} · {fmt(nearest," s",2)}</Button>
      </div>}
      {kind==="M5"&&<div className="pr-nav-tools">
        {(["waterfall","fan"] as const).map(v=><Button key={v} size="sm" variant="ghost" data-sonar={v}
          active={sector===(v==="fan")} aria-pressed={sector===(v==="fan")}
          onClick={()=>set("sonarView",v==="fan"?"beams":"waterfall")}>{word(v)}</Button>)}
        <input type="range" min="0" max="1" step="0.001" value={cursor} aria-label={word("cursor")}
          disabled={!list(sector?data.beams:data.sonar).length}
          onChange={e=>setCursor(e.currentTarget.valueAsNumber)}/>
      </div>}
      <div className="pr-nav-surface" style={rcCount?{minHeight:Math.max(175,Math.ceil(Math.min(rcCount,64)/2)*18+134)}:undefined}>
        <canvas ref={ref} role="img" tabIndex={canSeek?0:undefined} title={isChart?word("seek"):undefined}
          onKeyDown={e=>{
            if(!canSeek || (e.key!=="ArrowLeft"&&e.key!=="ArrowRight"))return;
            e.preventDefault();
            e.stopPropagation();
            seek(clamp(t+(e.key==="ArrowRight" ? .1 : -.1),0,props.duration));
          }}
          onClick={e=>{
            if(sector){
              const radius=Math.hypot(e.nativeEvent.offsetX-width/2,e.nativeEvent.offsetY-30);
              setCursor(clamp(radius/fanRadius(width,height),0,1));
              return;
            }
            if(!canSeek || kind==="A2"&&e.nativeEvent.offsetY<height*.46)return;
            const x0=kind==="C4"?width*.49+40:43;
            if(e.nativeEvent.offsetX<x0)return;
            if(kind==="M5") setCursor(clamp((e.nativeEvent.offsetY-28)/(height-48),0,1));
            const f=clamp((e.nativeEvent.offsetX-x0)/(width-x0-10),0,1);
            seek(history[0].t+(t-history[0].t)*f);
          }}/>
      </div>
    </div>
  </div>;
}
