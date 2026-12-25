import { useMemo } from "react";
import { Button } from "../../ui/Button";
import type { ProProps } from "../types";
import {
  frame, maxGap, number, phases, readFeet, supportHull, text, thresholdFoot, vec,
  type Foot, type Phase, type Segment, type Vec,
} from "./analysis";
import { FootRig } from "./figure";
import { Chips, Hint, Meter, PlotGrid, Values, contactText, fmt, labels, percent, signed, title, useSlots, type Labels } from "./ui";

type Props = ProProps & { feet: Foot[]; l: Labels; active: string };
const secondarySeries = "var(--xv-series-3)", primarySeries = "var(--xv-series-1)", alternateSeries = "var(--xv-series-2)";
const ink = "var(--xv-text)", paper = "var(--xv-canvas-bg)";

function load(feet: Foot[]) {
  if (feet.length && feet.every(f=>f.force!=null)) return feet.reduce((a, f)=>a+f.force!, 0);
}
const missing=(f:Foot)=>f.force==null && f.raw==null && f.position==null && f.contact==null && f.rpm==null;

function Rig({feet,data,active,select,l}:Props) {
  const reason=!feet.some(f=>f.position) ? l("noPosition") : !frame(data) ? l("noFrame") : "";
  return <div className="pr-rig">
    <FootRig feet={reason?[]:feet} data={reason?{}:data} {...{selected:active,select,l}}/>
    {reason && <Hint>{reason}</Hint>}
  </div>;
}

function Contacts(props: Props) {
  const {feet, active, select, l, settings}=props;
  const total = load(feet), left=load(feet.filter(f=>/^(F|M|R)?L$/.test(f.id)));
  const right=load(feet.filter(f=>/^(F|M|R)?R$/.test(f.id)));
  const threshold=number(settings.contactThresholdN);
  const complete=feet.length && feet.every(f=>f.contact!=null);
  return <>
    <div className="pr-side">
      <Rig {...props}/>
      <div className="pr-contacts">
        {feet.map(f=>{
          const pressure = f.force!=null && total!=null && total>0 ? f.force/total : undefined;
          return <Button key={f.id} variant="ghost" className="pr-contact" disabled={missing(f)}
            title={title(l,f.id)} aria-pressed={active===f.id} data-leg={f.id} data-contact={String(f.contact)}
            onClick={()=>select(f.id)}>
            <b>{f.id}</b><span>{contactText(l,f)}</span>
            <strong>{f.raw!=null ? fmt(f.raw,0)+" "+l("raw") : fmt(f.force,1," N")}</strong>
            <Meter ratio={pressure}/>
          </Button>;
        })}
      </div>
    </div>
    <Values items={[
      [l("hold"), (complete ? feet.filter(f=>f.contact).length : "—")+" / "+feet.length],
      [l("load"),fmt(total,1," N")],
      [l("delta"),left!=null && right!=null ? signed(left-right," N",1) : "—"],
    ]}/>
    {threshold!=null && threshold>0 && <div className="pr-caption">
      {l("derivedNotice")} · {fmt(threshold,1," N")} · {l("hysteresis")} {fmt(Math.max(0,number(settings.contactHysteresisN)??0),1," N")}
    </div>}
  </>;
}

function marks(parts: Segment[], x:(t:number)=>number, height: number) {
  return parts.map(s=>"M"+x(s.start)+" "+height+" H"+x(s.end)).join(" ");
}

function Gait({t, history, l, active, select, seek, live, tracks}: Props & {tracks: Phase[]}) {
  const from=history[0]?.t ?? t;
  const span=Math.max(.01,t-from);
  const x=(time:number)=>Math.max(0,Math.min(1000,(time-from)*1000/span));
  const current=tracks.find(row=>row.id===active);
  const last=current?.landings.at(-1);
  return <div className="pr-gait">
    <div className="pr-phase pr-header">
      <span>{l("hold")}</span>
      <div className="pr-flex"><span>{fmt(from,2," s")}</span><span>{fmt(t,2," s")}</span></div>
      <span>{l("duty")}</span><span>{l("lag")}</span>
    </div>
    {tracks.map(row=>{
      const selected=row.id===active;
      const event=row.landings.at(-1);
      const jump=(time:number)=>{select(row.id); if (!live) seek(time);};
      return <div key={row.id} className="pr-phase" data-leg={row.id} data-active={selected}>
        <Button variant="ghost" active={selected} size="sm" disabled={!row.actual.length && !row.plan.length}
          aria-pressed={selected} onClick={()=>select(row.id)}
          title={title(l,row.id)}>{row.id}{row.latest?.derived?"*":""}</Button>
        <svg viewBox="0 0 1000 32" width="100%" height="100%" preserveAspectRatio="none"
          className="pr-action" aria-label={row.id+" · "+l("legends")} role="img"
          onClick={e=>{
            select(row.id);
            const rect=e.currentTarget.getBoundingClientRect();
            const time=from+(e.clientX-rect.left)*span/rect.width;
            const event=row.landings.reduce((near,entry) => Math.abs(entry.t-time)<Math.abs(near-time)?entry.t:near,Infinity);
            if (!live) seek(Math.abs(event-time)*rect.width/span<8 ? event : time);
          }}>
          <path d={marks(row.actual,x,18)} stroke="var(--xv-canvas-grid)" opacity=".55" strokeWidth="12"/>
          <path d={marks(row.plan.filter(i=>i.on),x,6)} stroke="var(--xv-canvas-label)" strokeWidth="3" strokeDasharray="9 4"/>
          <path d={marks(row.actual.filter(i=>i.on),x,18)} stroke={selected?secondarySeries:primarySeries} strokeWidth="12"/>
          {row.landings.map(e=><line key={e.t} x1={x(e.t)} x2={x(e.t)} y1={e.delay?1:10} y2="28"
            stroke={e.delay?alternateSeries:ink} strokeWidth={e.delay?9:2.5}/>)}
          <line x1="998" y1="1" x2="998" y2="31" stroke={ink} strokeWidth="5"/>
        </svg>
        <span>{percent(row.duty)}</span>
        <Button variant="ghost" size="sm" data-landing={event?.t} data-delay={event?.delay}
          disabled={!event || live} title={l("seek")+" · "+fmt(event?.t,2," s")}
          onClick={()=>event && jump(event.t)}>{signed(event?.delay," ms")}</Button>
      </div>;
    })}
    <footer className="pr-flex">
      <span className="pr-key">{l("plan")} {fmt(last?.plan,2," s")}</span>
      <span className="pr-key">{l("last")} {fmt(last?.t,2," s")}</span>
      <b>{active} {signed(last?.delay," ms")}</b>
    </footer>
  </div>;
}

type PlotPoint = {t:number; p?:Vec; height?:number};
function Trail({trace, seek, live, l}: {trace: PlotPoint[]; seek:ProProps["seek"]; live?:boolean; l:Labels}) {
  const start=trace[0]?.t ?? 0;
  const end=trace.at(-1)?.t ?? start;
  const heights=trace.flatMap(s=>s.height==null?[]:[s.height]);
  const min=Math.min(0,...heights), max=Math.max(.001,...heights);
  const x=(v:number)=>500*(v-start)/Math.max(.01,end-start);
  const y=(v:number)=>40-36*(v-min)/(max-min);
  let path="", prev=-Infinity;
  for (const {t,height} of trace) {
    if (height==null) { prev=-Infinity; continue; }
    path+=(t-prev>maxGap?"M":"L")+x(t).toFixed(1)+" "+y(height).toFixed(1);
    prev=t;
  }
  return <div className="pr-trace">
    <div className="pr-flex"><span>{l("height")}</span><b>{fmt(trace.at(-1)?.height,0," mm")}</b></div>
    <svg viewBox="0 0 500 44" width="100%" height="40" preserveAspectRatio="none" role="img" aria-label={l("height")}>
      <line x1="0" x2="500" y1={y(0)} y2={y(0)} stroke="var(--xv-canvas-grid)"/>
      <path d={path} strokeWidth="2" stroke={primarySeries} fill="none" vectorEffect="non-scaling-stroke"/>
    </svg>
    <input type="range" aria-label={l("height")} min={start} max={Math.max(start,end)} value={end} step=".01"
      disabled={live || !heights.length} onChange={e=>seek(e.currentTarget.valueAsNumber)}/>
  </div>;
}

function mapToScreen(points: Vec[]) {
  const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
  const xmin=Math.min(...xs), xmax=Math.max(...xs), ymin=Math.min(...ys), ymax=Math.max(...ys);
  const scale=Math.min(248/Math.max(.18,xmax-xmin),168/Math.max(.18,ymax-ymin));
  return (p:Vec)=>[160+(p[0]-(xmin+xmax)*.5)*scale,110-(p[1]-(ymin+ymax)*.5)*scale];
}

function Footsteps({data,history,active,tracks,select,l,seek,live}: Props & {tracks: Phase[]}) {
  const coordinate=frame(data);
  const trace:PlotPoint[] = history.map(({t,data})=>{
    const foot=readFeet(data).find(f=>f.id===active);
    const p=coordinate && frame(data)===coordinate ? foot?.position : undefined;
    const level=number(data.groundZ);
    return {t,p,height:p && level!=null ? 1000*(p[2]-level) : undefined};
  });
  const contacts=tracks.find(row=>row.id===active)?.landings ?? [];
  const events=contacts.filter(e=>coordinate && e.frame===coordinate && e.position);
  const points=trace.flatMap(v=>v.p?[v.p]:[]);
  const minT=history[0]?.t;
  const pos=mapToScreen([...points,...events.flatMap(e=>e.target?[e.target]:[])]);
  let path="",last=-Infinity;
  for (const {t,p} of trace) {
    if (!p) {last=-Infinity; continue;}
    path+=(t-last>maxGap?"M":"L")+pos(p).map(c=>c.toFixed(2)).join(",");
    last=t;
  }
  return <>
    <div className="pr-flex pr-heading">
      <Chips l={l} ids={tracks.map(row=>row.id)} disabled={id=>!tracks.some(r=>r.id===id && (r.latest || r.landings.length))}
        {...{active,select}}/>
      <span>{coordinate??l("noFrame")} · m</span>
    </div>
    <div className="pr-side">
      {!coordinate || !points.length ? <Hint>{!coordinate?l("noFrame"):l("noPosition")}</Hint> :
        <svg className="pr-figure" viewBox="0 0 320 220" role="img" aria-label={active+" · "+coordinate}>
          <PlotGrid/>
          <path d={path} stroke={secondarySeries} strokeWidth="1.8" fill="none"/>
          {events.map(e=>{
            const [x,y]=pos(e.position!);
            const q=e.target && pos(e.target);
            return <g key={e.t} className="pr-action" onClick={()=>!live && seek(e.t)}>
              <title>{fmt(e.t,2," s")} · {fmt(e.error!=null?e.error*1000:undefined,1," mm")}</title>
              {q && <g fill="none" stroke={alternateSeries} strokeWidth="2">
                <rect x={q[0]-6} y={q[1]-6} width="12" height="12"/>
                <line x1={x} y1={y} x2={q[0]} y2={q[1]}/>
              </g>}
              <circle cx={x} cy={y} r="4" fill={primarySeries}/>
              <circle cx={x} cy={y} r="8" fill="currentColor" fillOpacity="0"/>
            </g>;
          })}
          <text x="8" y="13" className="pr-marker">+Y ↑</text>
          <text x="272" y="214" className="pr-marker">+X →</text>
        </svg>}
      <div className="pr-landings">
        <div className="pr-flex"><span>{l("last")}</span><span>{l("error")}</span></div>
        {contacts.slice(-12).reverse().map(e=>
          <Button variant="ghost" key={e.t} disabled={live} data-landing={e.t} title={l("seek")}
            onClick={()=>seek(e.t)}><span>{fmt(e.t,2," s")}</span>
            <strong>{fmt(e.error!=null?1000*e.error:undefined,1," mm")}</strong></Button>)}
        {!contacts.length && <Hint>—</Hint>}
      </div>
    </div>
    <div className="pr-flex pr-caption">
      <span>{fmt(minT,2," s")}</span><span>□ {l("target")}　● {l("actual")}</span><span>{fmt(history.at(-1)?.t,2," s")}</span>
    </div>
    <Trail {...{trace,seek,live,l}}/>
  </>;
}

function Support({feet,data,l,active,select}: Props) {
  const com=vec(data.center_of_mass), cop=vec(data.center_of_pressure);
  const contacts=feet.filter(f=>f.contact);
  const hull=frame(data)?supportHull(feet):[];
  const points=frame(data)?[...feet.map(f=>f.position),com,cop].filter((v):v is Vec=>!!v):[];
  const pos=mapToScreen(points);
  const left=feet.find(f=>f.id==="L"), right=feet.find(f=>f.id==="R");
  const paired=feet.length===2 && left && right;
  const total=load(feet);
  const fraction=total && total>0 && left?.force!=null ? left.force/total : undefined;
  const mode=!feet.length || feet.some(f=>f.contact==null) ? "missing" : contacts.length===0 ? "flight"
    : paired ? left.contact && right.contact ? "bothStance" : left.contact ? "leftStance" : "rightStance"
    : hull.length===1 ? "point":hull.length===2 && contacts.length===2 ? "line":hull.length<3 ? "noArea":"balance";
  const xy=(v?: Vec)=>v?fmt(v[0],3)+", "+fmt(v[1],3):"—";
  return <>
    <div className="pr-flex pr-heading">
      <Chips l={l} ids={feet.map(f=>f.id)} disabled={id=>feet.some(f=>f.id===id && missing(f))} {...{active,select}}/>
      <span>{l(mode)} · {frame(data)??l("noFrame")}</span>
    </div>
    {points.length ? <svg className="pr-figure" viewBox="0 0 320 220" role="img" aria-label={l(mode)}>
      <PlotGrid/>
      {hull.length>=2 && <polygon points={hull.map(p=>pos(p).join(",")).join(" ")}
        fill={secondarySeries} fillOpacity=".14" stroke={secondarySeries} strokeWidth="1.8" strokeDasharray={hull.length===2?"5 3":undefined}/>}
      {feet.map(f=>{
        if (!f.position) return null;
        const [x,y]=pos(f.position);
        return <g key={f.id} onClick={()=>select(f.id)} className="pr-action">
          <circle cx={x} cy={y} r={f.id===active?13:11} fill={paper} stroke={f.contact ? secondarySeries : ink}
            strokeWidth={f.id===active?3:1.5} strokeDasharray={f.contact?undefined:"3 3"}/>
          <circle cx={x} cy={y} r={f.contact?6:2} fill={f.contact ? secondarySeries : ink}/>
          <text className="pr-marker" x={x} y={y<110?y-15:y+22} textAnchor="middle">{f.id.slice(0,6)}</text>
        </g>;
      })}
      {com && <g transform={"translate("+pos(com).join(",")+")"} pointerEvents="none">
        <circle r="8" fill="none" stroke={primarySeries} strokeWidth="2"/>
        <path d="M-12 0H12M0 -12V12" stroke={primarySeries} strokeWidth="2.5"/>
      </g>}
      {cop && <rect x={pos(cop)[0]-5} y={pos(cop)[1]-5} width="10" height="10" fill="none"
        stroke={alternateSeries} strokeWidth="2" pointerEvents="none"/>}
      <text x="8" y="13" className="pr-marker">+Y ↑</text>
      <text x="272" y="214" className="pr-marker">+X →</text>
    </svg> : <Hint>{l("noPosition")}</Hint>}
    {paired && <div className="pr-flex pr-heading">
      <span>{l("left")} {fmt(left.force,1," N")}</span>
      <Meter ratio={fraction}/>
      <span>{l("right")} {fmt(right.force,1," N")}</span>
    </div>}
    <Values items={[["⊕ "+l("com")+" · m",xy(com)],["□ "+l("cop")+" · m",xy(cop)]]}/>
  </>;
}

function Wheels(props: Props) {
  const {feet,data,l,active,select}=props;
  const mode=text(data.driveMode);
  const known=mode && ["track","turn","step","roll","stop","walk"].includes(mode);
  const speeds=feet.flatMap(f=>f.rpm==null?[]:[f.rpm]);
  return <>
    <Values items={[
      [l("drive"),known?l(mode as Parameters<Labels>[0]):mode??"—"],
      [l("mean"), fmt(speeds.length?speeds.reduce((v,s)=>v+s,0)/speeds.length:undefined,1," rpm")],
    ]}/>
    <Rig {...props}/>
    <table className="pr-wheel">
      <thead><tr><th>{l("contact")}</th><th>rpm</th><th>{l("leg")} mm</th><th>{l("stroke")} mm</th><th>{l("slip")}</th></tr></thead>
      <tbody>{feet.map(f=><tr key={f.id} data-active={active===f.id}>
        <td><Button variant="ghost" size="sm" title={title(l,f.id)} aria-pressed={active===f.id} data-leg={f.id}
          disabled={missing(f)} onClick={()=>select(f.id)}>{f.id} · {contactText(l,f)}</Button></td>
        <td>{fmt(f.rpm,1)}</td>
        <td>{fmt(f.leg!=null?f.leg*1000:undefined,0)}</td>
        <td>{fmt(f.travel!=null?f.travel*1000:undefined,0)}</td>
        <td>{percent(f.slip)}</td></tr>)}</tbody>
    </table>
  </>;
}

export default function Locomotion(props: ProProps) {
  const {kind, history, data, en, selected, settings}=props;
  const l=labels(en);
  const threshold = number(settings.contactThresholdN);
  const analyze=kind==="R2" || kind==="R3" || threshold!=null;
  const observed=useMemo(()=>analyze ? phases(history,settings) : [], [analyze,history,settings]);
  const tracks=useSlots<Phase>(observed,id=>({id,actual:[],plan:[],landings:[]}));
  const freshHistory=history.length && props.t-history[history.length-1].t<=maxGap;
  const feet=useSlots<Foot>(readFeet(data).map(f=>thresholdFoot(f,settings,
    freshHistory ? tracks.find(row=>row.id===f.id)?.latest?.contact : undefined)),id=>({id}));
  const active=feet.some(f=>f.id===selected) || tracks.some(row=>row.id===selected) ? selected
    : (feet.find(f=>f.id==="RR") ?? feet[0] ?? tracks[0])?.id ?? "";
  const p={...props,feet,active,l};
  if (!feet.length && !tracks.length) return <Hint>{l("noData")}</Hint>;
  if (kind==="R1") return <Contacts {...p}/>;
  if (kind==="R2") return <Gait {...p} tracks={tracks}/>;
  if (kind==="R3") return <Footsteps {...p} tracks={tracks}/>;
  if (kind==="R4") return <div className="pr-support"><Support {...p}/></div>;
  return <Wheels {...p}/>;
}
