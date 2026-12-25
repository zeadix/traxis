import {useRef,useState} from "react";
import {list,vec,type Vec} from "../robot/robotData";
import {label} from "./labels";
import type {ProProps} from "./types";
import {Cargo, Torso} from "./robot/figure";
import {readFeet, upperBody} from "./robot/analysis";
import {legLayers, nearSide} from "./robot/figureLayers";
import {modelView, rotorLayers} from "./modelView";

const surface="var(--xv-text-mid)", on="var(--xv-accent)", highlight="var(--xv-series-3)";
const paint="var(--xv-bg-elevated)", ink="var(--xv-text)";
type Point={x:number;y:number};
type Callout={id:string;tip:Point;label:Point};

export default function Model({data,t,selected,select}:ProProps){
  const [orbit,rotate]=useState(.65);
  const drag=useRef<{start:number;y:number;orbit:number;id?:string;moved:boolean}|null>(null);
  const view=modelView(data,orbit);
  const {origin,project,local,depth,matrix,labelAt}=view;
  const legs=list(data.feet).length>0;
  const biped=data.deviceType==="biped";
  const base=project(origin);
  const color=(id:string)=>id===selected?on:surface;
  const callouts:Callout[]=[];

  function rotors(){
    const {hubs,far,near,boat,plane}=rotorLayers(data,view);
    const dual=boat&&(data.deviceType==="usv"||data.drive==="differential");
    const rotor=({id,hub,transform,radius,rpm}:typeof hubs[number])=>
      <g key={id} data-rotor={id} data-actuator={id}>
        {rpm!=null&&<g transform={transform} stroke={color(id)}>
          <circle r={radius} strokeWidth={1.5} fill={color(id)} fillOpacity={.1}/>
          <path transform={"rotate("+((t*rpm*6)%360)+")"} d={"M"+(2-radius)+" 0H"+(radius-2)}
            strokeWidth={4} strokeLinecap="round"/>
        </g>}
        <circle cx={hub.x} cy={hub.y} r={5} stroke={paint} strokeWidth={2} fill={color(id)}/>
      </g>;
    for(const {id,hub,label} of hubs) callouts.push({id,tip:hub,label});
    return <>
      {/* The struts all join below the canopy, even for the closest motor. */}
      {hubs.map(({id,hub,root})=><g key={id} data-strut={id} data-actuator={id} strokeLinecap="round">
        <line x1={root.x} y1={root.y} x2={hub.x} y2={hub.y} stroke={color(id)} strokeWidth={8}/>
        <line x1={root.x} y1={root.y} x2={hub.x} y2={hub.y} stroke={paint} strokeWidth={2} opacity=".6"/>
      </g>)}
      {far.map(rotor)}
      <g transform={matrix(base)} strokeLinejoin="round" data-part="body">
        {plane&&<path d="M-10 -72L17 0L-10 72H-19V-72Z M-49 -27H-39L-32 0L-39 27H-49Z" fill={surface}/>}
        {boat&&(dual?[-26,26]:[0]).map(y=><rect key={y} x={-51} y={y-(dual?9:23)}
          width={108} height={dual?18:46} rx={dual?9:21} fill={surface}/>)}
        <rect x={plane?-51:-24} y={boat&&dual?-26:-14} width={plane?108:48}
          height={boat&&dual?52:28} rx={10} stroke={surface} strokeWidth={4} fill={paint}/>
        <rect x={-17} y={-9} width={21} height={18} rx={5} fill={surface}/>
        <path d="M9 -7L17 0L9 7" stroke={on} fill="none" strokeWidth={4}/>
      </g>
      {near.map(rotor)}
    </>;
  }

  function joints(){
    const feet=readFeet(data);
    const {far,near}=legLayers(feet,origin,depth);
    const shoulders=upperBody(data)?.arms;
    const front=nearSide(shoulders?.[0]?.shoulder,shoulders?.[1]?.shoulder,depth);
    const torso={data,paint,near:front,pos:(v:Vec):[number,number]=>{
      const {x,y}=project(v);return [x,y];
    }};
    const payload=vec(data.payload_center_m);
    const tracked=data.deviceType==="tracked";
    const leftHip=biped&&feet.find(f=>f.id==="L")?.hip;
    const leftOnRight=!!leftHip&&project(leftHip).x>base.x;
    const tip=({position,radius}:typeof far[number])=>
      project([position[0],position[1],position[2]+(radius!=null&&radius>0?radius:0)]);
    const belt=(side:typeof far)=>{
      if(!tracked || side.length!==2)return null;
      const [a,b]=side.map(tip);
      return <g strokeLinecap="round">
        <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={surface} strokeWidth={27}/>
        <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={paint} strokeWidth={20}/>
      </g>;
    };
    const leg=(f:typeof far[number])=>{
      const {hip,knee,radius,id,contact}=f;
      if(!hip)return null;
      const end=tip(f);
      const path=[project(hip),...knee&&!tracked?[project(knee)]:[],end].map(pt=>pt.x+","+pt.y).join(" ");
      const tag=labelAt(hip[0]-origin[0],hip[1]-origin[1]);
      callouts.push({id,tip:end,label:biped?{x:(id==="L")===leftOnRight?155:55,y:201}:tag});
      return <g key={id} data-actuator={id} strokeLinejoin="round" strokeLinecap="round">
        <polyline points={path} fill="none" stroke={color(id)} strokeWidth={9}/>
        <polyline points={path} fill="none" stroke={paint} strokeWidth={2.5} opacity=".6"/>
        {radius!=null&&radius>0&&<circle cx={end.x} cy={end.y} r={10} fill={paint} stroke={color(id)} strokeWidth={3}/>}
        <circle cx={end.x} cy={end.y} r={5} fill={contact===true?highlight:color(id)} stroke={paint} strokeWidth={2}/>
      </g>;
    };
    return <>
      {!biped&&[...far,...near].map(({hip,id})=>hip&&
        <line key={id} x1={base.x} y1={base.y} x2={project(hip).x} y2={project(hip).y} stroke={surface} strokeWidth={7}/>)}
      {belt(far)}
      {far.map(leg)}
      {biped ? <Torso {...torso} layer="body"/> :
        <g transform={matrix(local([0,0,7]))}>
          <rect x={-40} y={-23} width={80} height={46} rx={9} stroke={surface} strokeWidth={5} fill={paint}/>
          <rect x={-31} y={-14} width={34} height={28} rx={6} fill={surface}/>
          <path d="M14 -11L27 0L14 11" stroke={on} fill="none" strokeWidth={6}/>
        </g>}
      {belt(near)}
      {near.map(leg)}
      {biped&&<Torso {...torso} layer="front-arm"/>}
      {payload&&<Cargo point={torso.pos(payload)}/>}
    </>;
  }

  const mechanism=legs?joints():rotors();
  return <svg className="pr-model" viewBox={biped ? "0 -17 210 233" : "0 0 210 215"} tabIndex={0} role="img" aria-label={label("drag")}
    onPointerDown={e=>{
      if(!e.isPrimary||e.button!==0)return;
      // Pointer capture retargets click to the SVG. Keep the picked part
      // across redraws, and only commit selection when this was a tap.
      const id=(e.target as Element).closest<SVGGElement>("[data-actuator]")?.dataset.actuator;
      drag.current={start:e.clientX,y:e.clientY,orbit,id,moved:false};
      e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e=>{
      const state=drag.current;
      if(!state||!e.currentTarget.hasPointerCapture(e.pointerId))return;
      const dx=e.clientX-state.start;
      if(Math.hypot(dx,e.clientY-state.y)>3)state.moved=true;
      if(state.moved)rotate(state.orbit+dx*.012);
    }}
    onPointerUp={e=>{
      const state=drag.current;
      if(e.isPrimary&&state?.id&&!state.moved)select(state.id);
    }}
    onLostPointerCapture={()=>{drag.current=null;}}
    onKeyDown={e=>{if(e.key==="ArrowLeft"||e.key==="ArrowRight"){e.preventDefault();rotate(v=>v+(e.key==="ArrowLeft"?-.15:.15));}}}>
    {[0,1,2,3,4].map(i=><ellipse key={i} cx="105" cy="128" rx={20+i*19} ry={10+i*10} fill="none" stroke="var(--xv-canvas-grid)" opacity={.6}/>)}
    {callouts.map(({id,tip,label})=><line key={id} x1={tip.x} y1={tip.y} x2={label.x} y2={label.y}
      stroke={color(id)} strokeWidth={1.2} strokeDasharray="3 2" pointerEvents="none"/>)}
    {mechanism}
    {callouts.map(({id,label:{x,y}})=><g key={id} data-actuator-label={id} data-actuator={id} transform={"translate("+x+" "+y+")"}>
      <title>{id}</title>
      <rect x={-14} y={-9} width={28} height={18} rx={5} fill={paint} stroke={color(id)} strokeWidth={selected===id?2:1}/>
      <text textAnchor="middle" y={4.5} fontSize={13} fontWeight={650} textLength={id.length>2?24:undefined}
        lengthAdjust="spacingAndGlyphs" fill={selected===id?on:ink}>{id}</text>
    </g>)}
  </svg>;
}
