import { useId } from "react";
import { vec, number, upperBody, type Foot, type Vec } from "./analysis";
import type { Signals } from "../types";
import { PlotGrid, type Labels, title } from "./ui";
import { footMarkers, legLayers, nearSide } from "./figureLayers";

type Pt = [number,number];
const stroke = "var(--xv-text)";
const fill = "var(--xv-canvas-bg)";
const primarySeries = "var(--xv-series-1)";
const secondarySeries = "var(--xv-series-3)";
const alternateSeries = "var(--xv-series-2)";

function project(p: Vec): Pt {
  return [.84 * p[0] + .54 * p[1], .27 * p[0] - .42 * p[1] - .86 * p[2]];
}

export function projector(points: Vec[], lock?: Vec, zoom = 220) {
  const uv = points.map(project);
  const x = uv.map(v=>v[0]), y = uv.map(v=>v[1]);
  const cx = (Math.max(...x) + Math.min(...x)) * .5;
  const cy = (Math.max(...y) + Math.min(...y)) * .5;
  const scale = lock ? zoom : Math.min(260 / Math.max(.1, Math.max(...x) - Math.min(...x)),
    175 / Math.max(.1, Math.max(...y) - Math.min(...y)));
  const [a,b] = lock ? project(lock) : [cx,cy];
  return {scale, pos:(p: Vec): Pt => {
    const [x,y]=project(p);
    return [160 + (x-a)*scale, 110 + (y-b)*scale];
  }};
}

export function Limb({a,b,width,paint,active}: {a: Pt; b: Pt; width: number; paint:string; active?:boolean}) {
  return <g strokeLinecap="round">
    {/* A gradient on a horizontal or vertical SVG line has an empty bounding box. */}
    <g transform={`translate(${a[0]} ${a[1]}) rotate(${Math.atan2(b[1]-a[1],b[0]-a[0])*180/Math.PI})`}>
      <rect x={-width*.5} y={-width*.5} width={Math.hypot(b[0]-a[0],b[1]-a[1])+width}
        height={width} rx={width*.5} fill={paint} stroke={stroke} strokeWidth={1.6}/>
    </g>
    <line x1={a[0]} y1={a[1]-width*.21} x2={b[0]} y2={b[1]-width*.21} stroke={fill} strokeWidth={width*.17} opacity=".6"/>
    <circle cx={a[0]} cy={a[1]} r={width*.74} fill={stroke}/>
    <circle cx={a[0]} cy={a[1]} r={width*.57} fill={active ? primarySeries : fill}/>
    <circle cx={a[0]} cy={a[1]} r={width*.31} fill={stroke}/>
  </g>;
}

function segment(a: Vec, b: Vec, t: number): Vec {
  return [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t];
}

export function Torso({data, pos, paint, near, layer="all"}: {
  data: Signals; pos:(p: Vec) => Pt; paint:string; near?: number;
  layer?: "all" | "body" | "front-arm";
}) {
  const biped = upperBody(data), base = vec(data.body);
  if (!biped || !base) return null;
  const {head, chest, arms} = biped;
  const front = near ?? nearSide(arms[0].shoulder, arms[1].shoulder);
  const link = (a:Vec, b:Vec, width:number, color:string) => {
    const [x1,y1] = pos(a), [x2,y2] = pos(b);
    return <line x1={x1} x2={x2} y1={y1} y2={y2} stroke={color} strokeWidth={width} strokeLinecap="round"/>;
  };
  const arm = (i:number) => {
    const {shoulder, elbow, wrist} = arms[i];
    return <>
      {shoulder && chest && link(chest, shoulder, 8, stroke)}
      {shoulder && elbow && <Limb a={pos(shoulder)} b={pos(elbow)} width={8} paint={paint} active/>}
      {elbow && wrist && <Limb a={pos(elbow)} b={pos(wrist)} width={7} paint={paint}/>}
      {wrist && <circle cx={pos(wrist)[0]} cy={pos(wrist)[1]} r={5} fill={stroke}/>}
    </>;
  };
  if (layer==="front-arm") return <g data-part="front-arm" pointerEvents="none">{arm(front)}</g>;
  return <g data-part="torso">
    {arm(1-front)}
    {chest && <>
      {link(base, chest, 16, stroke)}
      {head && link(chest, head, 8, stroke)}
      {link(chest, segment(base,chest,.56), 27, stroke)}
      {link(chest, segment(base,chest,.56), 23, paint)}
      {link(segment(base,chest,.84), segment(base,chest,.83), 9, primarySeries)}
    </>}
    {head && <g transform={"translate("+pos(head).join(" ")+")"}>
      <rect x={-11} y={-12} width={22} height={23} rx={8} fill={paint} stroke={stroke} strokeWidth={2}/>
      <rect x={-8} y={-5} width={17} height={7} rx={3} fill={primarySeries}/>
    </g>}
    {layer==="all" && arm(front)}
  </g>;
}

export function Cargo({point:[x,y]}:{point: Pt}) {
  return <g transform={"translate("+x+" "+y+")"} stroke={stroke} strokeWidth={1.5} strokeLinejoin="round">
    <path d="M-22 -8L8 -13L22 -5V12L-8 17L-22 9Z" fill={secondarySeries}/>
    <path d="M-22 -8L-8 0L22 -5M-8 0V17" fill="none"/>
    <path d="M-8 -10L6 -2V14" fill="none" strokeWidth={4}/>
  </g>;
}

export function FootRig({feet,data,selected,select,l}: {
  feet:Foot[]; data:Signals; selected?:string; select:(id:string)=>void; l:Labels;
}) {
  const id = useId();
  const body = vec(data.body), ground = number(data.groundZ);
  const joints = feet.flatMap(f=>[f.position,f.knee,f.hip]).filter((p):p is Vec=>!!p);
  const pivot: Vec | undefined = body && ground != null && [body[0],body[1],(ground+body[2])*.5] || undefined;
  const biped = data.deviceType === "biped", payload = vec(data.payload_center_m);
  const {pos,scale} = projector(joints, biped ? body : pivot, biped ? 142 : feet.length>4 ? 225 : 250);
  const {order,far,near,farTrack,nearTrack} = legLayers(feet, body);
  const hip = (id:string) => feet.find(f => f.id===id)?.hip;
  const fl=hip("FL"), fr=hip("FR"), rl=hip("RL"), rr=hip("RR");
  const bodyPaint = "url(#"+id+")";
  const wheel = (p: Vec, f: Foot): Vec => f.radius && f.radius>0 ? [p[0],p[1],p[2]+f.radius] : p;
  const wheelRadius = (f: Foot) => f.radius && f.radius>0 ? Math.min(26,f.radius*scale) : 0;
  const tracked=data.deviceType==="tracked";
  const markers=footMarkers(order.map(f=>({
    id:f.id,hip:f.hip && pos(f.hip),knee:f.knee && pos(f.knee),toe:pos(wheel(f.position,f)),
    radius:tracked?25:Math.max(11,wheelRadius(f)+2),
  })),tracked);
  const leg = (f:Foot & {position:Vec}) => {
    const toe = f.position;
    const centre = wheel(toe,f);
    const [x,y]=pos(centre);
    const tyre = wheelRadius(f);
    const color = f.contact == null ? stroke : f.contact ? secondarySeries : alternateSeries;
    return <g key={f.id} className="pr-action" data-rig-leg={f.id} onClick={()=>select(f.id)}>
      <title>{title(l,f.id)}</title>
      {f.hip && f.knee && !tracked && <>
        <Limb a={pos(f.hip)} b={pos(f.knee)} paint={bodyPaint} width={13} active={selected===f.id}/>
        <Limb a={pos(f.knee)} b={[x,y]} paint={bodyPaint} width={10} active={selected===f.id}/>
      </>}
      {tyre > 0 && <g transform={`translate(${x} ${y}) scale(.79 1) rotate(-13)`}>
        <circle r={tyre} fill={fill} stroke={stroke} strokeWidth="5"/>
        <circle r={Math.max(0,tyre-1)} fill="none" stroke={stroke} strokeWidth="2.4" strokeDasharray="2 3"/>
        <circle r={tyre*.67} fill={bodyPaint}/>
      </g>}
      <circle cx={x} cy={y} r="6" fill={f.contact ? color : fill} stroke={color} strokeWidth="2"/>
      <circle cx={x} cy={y} r="11" fill="currentColor" fillOpacity="0" stroke={selected===f.id ? primarySeries : "none"} strokeWidth="2"/>
    </g>;
  };
  const track = (sign:string) => {
    const a = feet.find(f=>f.id==="F"+sign), b=feet.find(f=>f.id==="R"+sign);
    if (!tracked || !a?.position || !b?.position) return;
    const [x,y]=pos(wheel(a.position,a)), [u,v]=pos(wheel(b.position,b));
    const length = Math.hypot(u-x, v-y);
    return <g>
      {[a,b].map(p=>p.hip && p.position &&
        <Limb key={p.id} a={pos(p.hip)} b={pos(wheel(p.position,p))} width={13} paint={bodyPaint}/>)}
      <g transform={`translate(${x} ${y}) rotate(${Math.atan2(v-y,u-x)*180/Math.PI})`}>
        <rect x={-22} y={-22} width={length+44} height={44} rx={22}
          stroke={stroke} strokeWidth={6} fill={bodyPaint}/>
        <rect x={-22} y={-22} width={length+44} height={44} rx={22}
          stroke={fill} strokeWidth={4} strokeDasharray="2 6" fill="none" opacity=".55"/>
      </g>
    </g>;
  };
  const rig = fl && fr && rl && rr;
  return <svg className="pr-figure" viewBox="0 0 320 220" aria-hidden="true">
    <defs>
      <linearGradient id={id} x1="0" y1="0" x2=".8" y2="1">
        <stop stopColor="var(--xv-canvas-label)"/><stop offset=".31" stopColor="var(--xv-canvas-bg)"/>
        <stop offset=".73" stopColor="var(--xv-canvas-grid)"/><stop offset="1" stopColor="var(--xv-canvas-label)"/>
      </linearGradient>
    </defs>
    <PlotGrid/>
    {markers.map(m=>m.leader && <line key={m.id} x1={m.from[0]} y1={m.from[1]} x2={m.x} y2={m.y-4}
      stroke={stroke} strokeDasharray="3 2" opacity=".65"/>)}
    {ground!=null && order.map(f=>{
      const [u,v]=pos([f.position[0],f.position[1],ground]);
      return <ellipse key={f.id} cx={u} cy={v} rx={f.contact?15:8} ry={f.contact?7:4}
        fill={f.contact ? secondarySeries : stroke} opacity={f.contact?".22":".11"}/>;
    })}
    {track(farTrack)}
    {far.map(leg)}
    {rig && <g data-part="chassis" strokeLinejoin="round">
      {[6,2,-6,-12].map((off,i)=>
        <polygon key={i} points={[rl,fl,fr,rr].map(p=>{
          const [x,y]=pos(p); return x+","+(y+off);
        }).join(" ")} fill={[stroke,primarySeries,stroke,bodyPaint][i]} stroke={stroke} strokeWidth={i===3?1:4}/>)}
      <g transform="translate(0 -12)">
        {[.26,.32,.38,.44].map(t=>{
          const a=segment(rl,fl,t), b=segment(rr,fr,t);
          const [x,y]=pos(segment(a,b,.22)), [u,v]=pos(segment(a,b,.78));
          return <line key={t} x1={x} x2={u} y1={y} y2={v} stroke={stroke} strokeWidth="2.7" opacity=".63"/>;
        })}
        <polygon points={[segment(segment(rl,fl,.54),segment(rr,fr,.54),.25),
          segment(segment(rl,fl,.81),segment(rr,fr,.81),.5),
          segment(segment(rl,fl,.54),segment(rr,fr,.54),.75),
          segment(segment(rl,fl,.64),segment(rr,fr,.64),.5)].map(p=>pos(p).join(",")).join(" ")} fill={primarySeries}/>
      </g>
    </g>}
    {biped && <Torso data={data} pos={pos} paint={bodyPaint} layer="body"/>}
    {track(nearTrack)}
    {near.map(leg)}
    {biped && <Torso data={data} pos={pos} paint={bodyPaint} layer="front-arm"/>}
    {payload && <Cargo point={pos(payload)}/>}
    {markers.map(m=><text key={m.id} pointerEvents="none" x={m.x} y={m.y}
      textAnchor="middle" className="pr-marker">{m.id.slice(0,6)}</text>)}
  </svg>;
}
