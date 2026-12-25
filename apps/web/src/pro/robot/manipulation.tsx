import { useId, useMemo } from "react";
import { Button } from "../../ui/Button";
import type { ProProps, Signals } from "../types";
import { commonPose, distance, flag, gripOffset, list, maxGap, mobilePose, number, posePairStatus, readArms, rows, tactile, text, vec, type Vec } from "./analysis";
import { Limb, projector } from "./figure";
import { nearSide } from "./figureLayers";
import { Trend } from "./trend";
import { Hint, Meter, PlotGrid, Values, fmt, labels, signed, switchText, useSlots, type Labels } from "./ui";

const primarySeries="var(--xv-series-1)",secondarySeries="var(--xv-series-3)",alternateSeries="var(--xv-series-2)";
const ink="var(--xv-text)",paper="var(--xv-canvas-bg)";
const mm=(metres?:number)=>fmt(metres!=null?metres*1000:undefined,1," mm");
const pose=(v?:Vec)=>v?v.map(q=>fmt(q,2)).join("  "):"—";

function arm(s: Signals) {
  return { mount:vec(s.mount),shoulder:vec(s.shoulder),elbow:vec(s.elbow),tip:vec(s.position??s.tool),
    frame:text(s.frame_id), grip:flag(s.grip),width:number(s.widthM), yaw:number(s.yaw) };
}

// Show only positions that are present in one frame. Missing joints are not
// replaced with guessed IK, and we never connect two incompatible frames.
function Arms({source,selected,select,base,target,l}:{
  source:Signals[]; selected:string; select:(id:string)=>void; base?:Vec; target?:Vec; l:Labels;
}) {
  const gradient=useId();
  const arms=source.map(arm);
  const points = [...arms.flatMap(a=>[a.mount,a.shoulder,a.elbow,a.tip]),base,target].filter((p):p is Vec=>!!p);
  const {pos}=projector(points);
  const [left,right] = arms.map(a=>a.mount ?? a.shoulder ?? a.tip);
  const order=arms.map((_,i)=>i);
  if (nearSide(left,right)===0) order.reverse();
  return <svg className="pr-figure" viewBox="0 0 320 220" aria-hidden="true">
    <defs><linearGradient id={gradient} x1=".2" x2=".8" y1="0" y2="1">
      <stop stopColor="var(--xv-canvas-label)"/><stop offset=".27" stopColor={paper}/>
      <stop offset=".77" stopColor="var(--xv-canvas-grid)"/><stop offset="1" stopColor="var(--xv-canvas-label)"/>
    </linearGradient></defs>
    <PlotGrid/>
    {target && <g data-part="target" transform={"translate("+pos(target).join(",")+")"} stroke={alternateSeries} pointerEvents="none">
      <circle r="15" fill="none" strokeWidth="2" strokeDasharray="3 2"/>
      <path d="M-20 0H-11 M11 0H20 M0 -20V-11 M0 11V20" strokeWidth="1.5"/>
    </g>}
    {base && <g transform={"translate("+pos(base).join(",")+")"}>
      <rect x="-16" y="-7" width="64" height="20" rx="6" fill={ink}/>
      <rect x="-13" y="-7" width="58" height="11" rx="4" fill={"url(#"+gradient+")"}/>
      <circle cx="-6" cy="10" r="8" fill={ink} stroke={paper}/><circle cx="36" cy="10" r="8" fill={ink} stroke={paper}/>
    </g>}
    {order.map(i=>{
      const {tip,mount,shoulder,elbow,grip,width}=arms[i];
      const id=text(source[i].id)??"tool";
      const color=i?secondarySeries:primarySeries;
      const delta=width!=null?Math.min(15,120*Math.max(0,width)):undefined;
      return <g key={id} onClick={()=>select(id)} className="pr-action">
        {mount && shoulder && <>
          <ellipse cx={pos(mount)[0]} cy={pos(mount)[1]+3} rx="24" ry="8" fill={ink}/>
          <ellipse cx={pos(mount)[0]} cy={pos(mount)[1]} rx="24" ry="8" fill={"url(#"+gradient+")"} stroke={ink}/>
          <line x1={pos(mount)[0]} y1={pos(mount)[1]} x2={pos(shoulder)[0]} y2={pos(shoulder)[1]}
            stroke={ink} strokeWidth="24"/>
          <line x1={pos(mount)[0]} y1={pos(mount)[1]} x2={pos(shoulder)[0]} y2={pos(shoulder)[1]}
            stroke={paper} strokeWidth="20"/>
          <ellipse cx={pos(mount)[0]} cy={pos(mount)[1]-6} rx="12" ry="4" fill={color}/>
        </>}
        {shoulder && base && <Limb a={pos(base)} b={pos(shoulder)} width={11} paint={color}/>}
        {shoulder && elbow && <Limb a={pos(shoulder)} b={pos(elbow)} width={17} paint={"url(#"+gradient+")"} active={selected===id}/>}
        {elbow && tip && <Limb a={pos(elbow)} b={pos(tip)} width={13} paint={color} active={selected===id}/>}
        {tip && <g data-tool={id} transform={"translate("+pos(tip).join(",")+")"}>
          <circle r={selected===id?11:8} fill={grip?alternateSeries:paper} stroke={ink} strokeWidth="2"/>
          <circle r="4" fill={color}/>
          {delta!=null && [-1,1].map(sign=>
            <path key={sign} d={`M0 5h${sign*(delta+2)}v10`} stroke={ink} strokeWidth="3.3" fill="none" strokeLinejoin="round"/>
          )}
        </g>}
      </g>;
    })}
    {arms.map(({tip},i)=>{
      if (!tip) return null;
      const [x,y]=pos(tip);
      const dx=y>177 ? (x>160?-37:37) : arms.length===1 ? 0 : i===0 ? 13 : -13;
      return <text key={i} className="pr-marker" pointerEvents="none" textAnchor="middle"
        x={Math.max(20,Math.min(x+dx,300))} y={y>177 ? y+4 : y+34}>{text(source[i].id)??l("tool")}</text>;
    })}
  </svg>;
}

function ArmPair({history,data,en,selected,select,live,seek}:ProProps) {
  const l=labels(en);
  const source=readArms(data);
  const [a,b]=source.map(arm);
  const issue=posePairStatus(source);
  const aligned=!issue;
  const vector=aligned && a.tip && b.tip ? b.tip.map((q,i)=>q-a.tip![i]) as Vec:undefined;
  const yaw=aligned && a.yaw!=null && b.yaw!=null ? b.yaw-a.yaw : undefined;
  const delta=useMemo(()=>gripOffset(history),[history]);
  return <>
    <Values items={[
      [l("separation"),mm(aligned?distance(a.tip,b.tip):undefined)],
      [l("yaw"),signed(yaw!=null?Math.atan2(Math.sin(yaw),Math.cos(yaw))*180/Math.PI:undefined,"°",1)],
      [l("handoff"),a.grip && b.grip ? l("dualGrip") : fmt(delta,0," ms")],
    ]}/>
    {issue ? <Hint>{l(issue)}</Hint> : <Arms {...{source,selected,select,l}}/>}
    <Trend {...{history,seek,live,en}}/>
    <div className="pr-flex pr-heading"><span>{l("relative")} · m</span><b>{pose(vector)}</b></div>
    <div className="pr-pairing">{[a,b].map((hand,i)=>
      <Button key={i} variant="ghost" data-arm={source[i].id} aria-pressed={selected===source[i].id}
        disabled={!hand.tip && hand.grip==null && hand.width==null}
        onClick={()=>select(String(source[i].id))}>
        <span>{l(i?"right":"left")} · {switchText(l,hand.grip)}</span>
        <b>{l("width")} {mm(hand.width)}</b>
        <small>{hand.frame??"—"} · {pose(hand.tip)}</small>
      </Button>)}</div>
  </>;
}

function Mobile({data,history,en,selected,select}: ProProps) {
  const l=labels(en);
  const {base,tool,mount,elbow,target,width,grip,speed}=mobilePose(data);
  const shared=commonPose(base,tool);
  const showMount=commonPose(mount,tool), showTarget=commonPose(target,tool);
  const issue=!base.frame || !tool.frame ? "noFrame" : base.frame!==tool.frame ? "frameMismatch" : "outOfSync";
  const model={tool:tool.p,widthM:width,grip,shoulder:showMount?mount.p:undefined,
    elbow:commonPose(elbow,tool)?elbow.p:undefined};
  const paths=useMemo(()=>{
    const series=history.map(({t,data})=>({t,...mobilePose(data)}));
    const keys=["base","tool"] as const;
    const frames={base:base.frame,tool:tool.frame};
    return (shared?[keys]:keys.map(k=>[k])).flatMap(group=>{
      const points=series.flatMap(s=>group.map(k=>s[k].frame===frames[k] && frames[k]?s[k].p:undefined))
        .filter((v):v is Vec=>!!v);
      if (!points.length) return [];
      const {pos}=projector(points);
      return [group.map(key=>{
        let d="",previous=-Infinity,previousPoint="";
        for (const p of series) {
          const point=p[key].p;
          if (!point || p[key].frame!==frames[key]) {previous=-Infinity;continue;}
          const xy=pos(point).map(q=>q.toFixed(2)).join(",");
          if (p.t-previous>maxGap || previousPoint!==xy) d+=(p.t-previous>maxGap?"M":"L")+xy;
          previous=p.t;
          previousPoint=xy;
        }
        return {d,key,pos};
      })];
    });
  },[history,shared,base.frame,tool.frame]);
  const charts=paths.map((group,i)=>
    <svg key={i} className="pr-figure" viewBox="0 0 320 220" aria-label={l("armPath")} role="img">
      <PlotGrid/>
      {group.map(({d,key})=><path key={key} data-mobile-path={key} d={d} fill="none" strokeWidth="4"
        stroke={key==="base"?primarySeries:secondarySeries} strokeDasharray={key==="base"?"12 5":undefined}>
        <title>{l(key)}</title>
      </path>)}
      {group.map(({key,pos})=>{
        const location=key==="base"?base:tool;
        if (!location.frame || !location.p) return null;
        const [x,y]=pos(location.p);
        return <circle key={key} cx={x} cy={y} r={key==="base"?10:6} strokeWidth="2"
          stroke={key==="base"?primarySeries:paper} fill={key==="base"?paper:secondarySeries}>
          <title>{l(key)}</title>
        </circle>;
      })}
      {!shared && <text x="12" y="20" className="pr-marker">{l(group[0].key)}</text>}
    </svg>);
  return <>
    <Values items={[
      [l("baseSpeed"),fmt(speed,2," m/s")],
      [l("armReach"),mm(showMount?distance(mount.p,tool.p):undefined)],
      [l("offset"),mm(showTarget?distance(tool.p,target.p):undefined)],
    ]}/>
    {shared ? <Arms source={[model]} base={base.p} target={showTarget?target.p:undefined} {...{selected,select,l}}/>
      : charts.length ? <div className="pr-side">{charts}</div> : <Hint>{l("noFrame")}</Hint>}
    <div className="pr-flex pr-heading"><span>{l("grasp")} · {switchText(l,grip)}</span>
      <b>{mm(width)}</b></div>
    <div className="pr-side pr-mobile">
      {shared ? charts : <Hint>{l(issue)}</Hint>}
      <dl className="pr-vector">{([["base",base],["origin",mount],["tool",tool]] as const).map(([id,v])=>
        <div key={id}><dt>{l(id)} · {v.frame??"—"} · m</dt><dd>{pose(v.p)}</dd></div>)}</dl>
    </div>
  </>;
}

function finger(l: Labels, id: string) {
  return ["T","I","M","R","P"].includes(id)?l(id as Parameters<Labels>[0]):id;
}

// Fixed palm proportions are an illustration. Only measured flexion is drawn;
// a hand with arbitrarily named fingers still gets the force table and taxels.
function Hand({source,selected,select}: {source:Signals[]; selected:string;select:(id:string)=>void}) {
  const shown=source.find(f=>f.id===selected);
  const patch=shown && tactile(shown);
  const max=patch && Math.max(...patch.values);
  return <svg className="pr-figure" viewBox="0 0 235 230" aria-hidden="true">
    <path d="M50 119Q49 95 67 94L145 100Q160 100 159 116L150 178L141 193H73L54 165Z"
      stroke={ink} strokeWidth="2" fill="var(--xv-canvas-grid)"/>
    <path d="M62 123Q60 106 75 105L133 108Q148 108 145 124L136 173H81Z" fill={paper} stroke={ink}/>
    <rect x="77" y="193" width="63" height="23" rx="5" fill={ink}/>
    <path d="M82 203H134" stroke={secondarySeries} strokeWidth="3"/>
    {patch && max!=null && patch.values.length<=128 && <>
      <text x="106" y="126" className="pr-marker" textAnchor="middle">{selected}</text>
      <svg x="83" y="129" width="47" height="38" viewBox={`0 0 ${patch.cols} ${patch.rows}`}>
        {patch.values.map((v,i)=><rect key={i} x={i%patch.cols} y={Math.floor(i/patch.cols)} width=".91" height=".91"
          rx=".12" fill={primarySeries} opacity={max>0 ? .12+.88*v/max : .12}/>)}
      </svg></>}
    {["T","I","M","R","P"].map((name,i)=>{
      const f=source.find(f=>f.id===name);
      if (!f) return null;
      const angles=list(f.angles);
      const scale=[.73,.93,1,.92,.73][i];
      const at:[number,number]=i===0?[57,152]:[38+28*i,96+i];
      const joints=[at];
      let rotation=i===0?-1.16:(i-2.2)*.085;
      for (const [j,radius] of [39,29,21].entries()) {
        const a=number(angles[j]);
        if (a==null) break;
        // Foreshortening of the curled distal phalanges in the palm view.
        rotation+=a*.12;
        const projection=Math.max(.23,Math.cos(a*.75));
        const [x,y]=joints[j];
        joints.push([x+Math.sin(rotation)*radius*scale*projection,y-Math.cos(rotation)*radius*scale*projection]);
      }
      const tip=joints.at(-1)!;
      return <g key={name} className="pr-action" onClick={()=>select(name)}>
        {joints.slice(1).map((p,j)=><Limb key={j} a={joints[j]} b={p} width={13-j}
          paint={name===selected?primarySeries:paper} active={name===selected}/>)}
        {joints.length>1 && <circle cx={tip[0]} cy={tip[1]} r="6" stroke={ink}
          fill={(number(f.forceN)??0)>0 ? secondarySeries : paper}/>}
      </g>;
    })}
  </svg>;
}

function Fingers({data,en,selected,select,history,live,seek}: ProProps) {
  const l=labels(en);
  const source=useSlots<Signals & {id:string}>(rows(data.fingers),id=>({id}));
  const active=source.find(f=>f.id===selected)??source[0];
  const patch=active && tactile(active);
  const max=patch ? Math.max(...patch.values) : undefined;
  const sum=source.length && source.every(f=>number(f.forceN)!=null) ?
    source.reduce((v,f)=>v+Number(f.forceN),0):undefined;
  const angles=list(active?.angles).map(number).map(v=>fmt(v!=null?v*180/Math.PI:undefined,0,"°")).join("  ");
  return <>
    <Values items={[
      [l("forceSum"),fmt(sum,1," N")],[l("pressure"),fmt(max,1," kPa")],
    ]}/>
    <div className="pr-hand-stack">
    <div className="pr-side">
      <Hand source={source} selected={active?.id} select={select}/>
      <div className="pr-contacts">
        {source.map(f=>{
          const v=number(f.forceN);
          return <Button key={f.id} className="pr-contact" variant="ghost" data-digit={f.id}
            disabled={v==null && !list(f.angles).length && !tactile(f)}
            aria-pressed={f.id===active?.id} onClick={()=>select(f.id)}>
            <b>{f.id}</b><span>{finger(l,f.id)}</span><strong>{fmt(v,1," N")}</strong>
            <Meter ratio={v!=null && sum && sum>0 ? v/sum : undefined}/>
          </Button>;
        })}
      </div>
    </div>
    {patch && max!=null ?
      <div className="pr-touch">
        <svg viewBox={`0 0 ${patch.cols} ${patch.rows}`} width="90" height="72"
          aria-label={l("touch")+" · "+fmt(max,1," kPa")} role="img">
          {patch.values.map((v,i)=><rect key={i} x={i%patch.cols} y={Math.floor(i/patch.cols)} width=".91" height=".91"
            rx=".12" fill={primarySeries} opacity={max>0 ? .12+.88*v/max : .12}><title>{fmt(v,2," kPa")}</title></rect>)}
        </svg>
        <div>{l("touch")} · {patch.cols} × {patch.rows}<br/>{mm(patch.pitch)} · 0 – {fmt(max,1," kPa")}</div>
      </div> : <Hint>{l("noTouch")}</Hint>}
    </div>
    <div className="pr-flex pr-heading"><span>{active ? finger(l,active.id):"—"} · {l("angle")}</span><b>{angles||"—"}</b></div>
    <Trend {...{history,seek,live,en}} digit={active?.id??""}/>
  </>;
}

export default function Manipulation(props: ProProps) {
  const prefix=props.kind==="R7"?"finger:":"arm:";
  const scoped={...props,selected:props.selected.startsWith(prefix)?props.selected.slice(prefix.length):"",
    select:(id:string)=>props.select(prefix+id)};
  if (props.kind==="R6") return <ArmPair {...scoped}/>;
  if (props.kind==="R7") return <Fingers {...scoped}/>;
  return <Mobile {...scoped}/>;
}
