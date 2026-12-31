import {useLayoutEffect, useState} from "react";
import {useElementSize} from "../useElementSize";
import {subscribeTheme} from "../theme";
import {paintRoad} from "../telemetry/instruments";
import {readAppearance} from "../telemetry/appearance";
import {Button} from "../ui/Button";
import {TopicSelect} from "../ui/TopicSelect";
import {list,num,str} from "../robot/robotData";
import {fields,pick} from "./signals";
import {label} from "./labels";
import {fieldLabel} from "./fieldLabels";
import type {ProProps} from "./types";

const value=(v:unknown)=>num(v)??Number.NaN;
const units:Record<string,string>={percentage:"%",voltage:"V",current:"A",temperature:"°C",cell_voltage:"V",cell_temperature:"°C",
  power_kw:"kW",rpm:"rpm",torque_nm:"Nm",wheel_speed_rpm:"rpm","twist.twist.linear.x":"m/s","twist.twist.linear.y":"m/s","twist.twist.angular.z":"rad/s"};
function Road({kind,data:d,settings,en}:ProProps){
  const wheels=kind==="demoWheels";
  const [tires,pickTires]=useState(false);
  const {ref,width,height}=useElementSize<HTMLCanvasElement>();
  useLayoutEffect(()=>{
    const canvas=ref.current, ctx=canvas?.getContext("2d");
    if(!canvas||!ctx||!width||!height)return;
    const scale=window.devicePixelRatio||1;
    const paint=()=>{
      if(canvas.width!==Math.round(scale*width))canvas.width=Math.round(scale*width);
      if(canvas.height!==Math.round(scale*height))canvas.height=Math.round(scale*height);
      ctx.setTransform(scale,0,0,scale,0,0);
      const state={
        gear:num(d.gear)!=null?String(d.gear):str(d.gear),speed:value(d.speed_kph),steer:value(d.steering_deg),tire:value(d.tire_angle_rad)*180/Math.PI,
        turn:str(d.turn),brake:value(d.brake_pct),gas:value(d.throttle_pct),door:typeof d.door_open==="boolean"?d.door_open:undefined
      };
      canvas.setAttribute("aria-label",paintRoad(ctx,width,height,state,readAppearance(settings),tires,
        wheels?list(tires?d.pressure_kpa:d.wheel_speed_kph):undefined));
    };
    paint();
    return subscribeTheme(paint);
  },[ref,d,en,width,height,settings,tires,wheels]);
  return <div className="pr-road" data-steering-focus={!wheels && settings.steeringFocus===true}>
    {wheels&&<div>{[label("wheelSpeed"),label("pressure")].map((text,i)=>
      <Button key={i} size="sm" active={tires===!!i} aria-pressed={tires===!!i} onClick={()=>pickTires(!!i)}>{text}</Button>)}</div>}
    <div><canvas ref={ref} role="img"/></div>
  </div>;
}

function Tracking({history,data,seek,t:now}:ProProps){
  const [index,pick]=useState(0);
  const [target,actual]=[["target_speed_kph","actual_speed_kph"],["target_wheel_angle_deg","wheel_angle_deg"],["target_brake_pct","brake_pct"]][index];
  const width=480;
  const series=[target,actual].map(key=>history.map(p=>({x:width*(1+(p.t-now)/10),y:num(p.data[key])})));
  const all=series.flatMap(line=>line.flatMap(v=>v.y==null?[]:[v.y]));
  const lo=Math.min(0,...all), hi=Math.max(1,...all);
  const colors=["var(--xv-series-2)","var(--xv-series-1)"];
  return <div className="pr-compare">
    <div>{["km/h","°","%"].map((unit,i)=><Button key={i} size="sm" active={index===i} aria-pressed={index===i}
      onClick={()=>pick(i)}>{fieldLabel(["speed_kph","steering_deg","brake_pct"][i])} · {unit}</Button>)}</div>
    <div>{[target,actual].map((key,i)=><span key={key} title={key}><svg width="14" height="8"><path d="M0 4H14" stroke={colors[i]} strokeWidth={3}/></svg> {label(i?"actual":"target")} {num(data[key])?.toFixed(2)??"—"}</span>)}</div>
    <svg viewBox="0 0 480 120" preserveAspectRatio="none">
      {[10,35,60,85,110].map(y=><path key={y} d={"M0 "+y+"H480"} stroke="var(--xv-canvas-grid)"/>)}
      {series.map((line,i)=><path key={i} d={line.map(({x,y},j)=>y==null?"":(j&&line[j-1].y!=null&&x-line[j-1].x<24?"L":"M")+x+" "+(110-(y-lo)*100/(hi-lo))).join("")}
        stroke={colors[i]} fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke"/>)}
    </svg>
    <input type="range" aria-label={label("curve")} value={now} min={now-10} max={now} step=".01"
      onChange={e=>seek(e.currentTarget.valueAsNumber)}/>
    <small>10 s · {lo.toFixed(1)} — {hi.toFixed(1)}</small>
  </div>;
}

function Cells({data,selected,select}:ProProps){
  const [heat,show]=useState(false);
  const samples=list(data[heat?"cell_temperature":"cell_voltage"]);
  const values=samples.map(num).filter(v=>v!=null);
  const min=values.reduce((a,b)=>Math.min(a,b),Infinity);
  const max=values.reduce((a,b)=>Math.max(a,b),-Infinity);
  const unit=heat?"°C":"V";
  const digit=heat?1:3;
  const count=Math.max(samples.length,list(data.cell_voltage).length,list(data.cell_temperature).length);
  return <div className="pr-cells">
    <header>{(["volts","thermal"] as const).map((name,i)=>
      <Button size="sm" key={name} active={heat===!!i} onClick={()=>show(!!i)}>{label(name)} · {i?"°C":"V"}</Button>)}
      <span>{label("spread")} {values.length>1?(max-min).toFixed(digit)+" "+unit:"—"}</span>
    </header>
    <section>{Array.from({length:count},(_,i)=>{
      const v=num(samples[i]),id="cell/"+i;
      return <Button size="sm" key={id} aria-pressed={selected===id} active={selected===id} disabled={v==null}
        title={label("cell")+" "+(i+1)} onClick={()=>select(id)}>
        <small>{i+1}</small> {v?.toFixed(digit)??"—"}
        {v!=null&&<meter min={min} max={max>min?max:min+1} value={v}/>}
      </Button>;
    })}</section>
    {!count&&<small>{label("unavailable")}</small>}
  </div>;
}

const drives=["automatic","differential","omni","steering","track"] as const;
function Base({data,settings,set}:ProProps){
  const drive=drives.find(id=>id===settings.baseDrive)??"automatic";
  const wheels=list(data.wheel_speed_rpm),ids=list(data.wheel_ids);
  const x=num(data["twist.twist.linear.x"]??pick(data,"twist.twist.linear.x"));
  const y=num(data["twist.twist.linear.y"]??pick(data,"twist.twist.linear.y"));
  const yaw=num(data["twist.twist.angular.z"]??pick(data,"twist.twist.angular.z"));
  const sweep=yaw!=null ? Math.min(Math.PI*.85, Math.abs(yaw)) : undefined;
  const angle=num(data.steering_deg);
  const vector=x!=null&&y!=null;
  const scale=vector?45/Math.max(1,Math.hypot(x,y)):0;
  return <div className="pr-base" data-base-drive={drive}>
    <TopicSelect value={drive} aria-label={label("driveType")} className="xv-select" onChange={e=>set("baseDrive",e.target.value)}>
      {drives.map(d=><option key={d} value={d}>{label(d)}</option>)}
    </TopicSelect>
    <div>
      <svg viewBox="0 0 160 150" role="img" aria-label={label(drive)}>
        <rect x="41" y="26" width="78" height="98" rx="10" fill="var(--xv-bg)" stroke="var(--xv-text-mid)"/>
        <path d="m69 41 11 -7 11 7" stroke="var(--xv-text-mid)" strokeWidth="3" fill="none"/>
        {drive!=="automatic"&&[31,129].map(u=>drive==="track"?
          <rect key={u} x={u-9} y="26" width="18" height="98" rx="6" fill="var(--xv-text-mid)"/>:
          (drive==="differential"?[75]:[44,106]).map(v=><g key={u+"-"+v} transform={"translate("+u+" "+v+") rotate("+
            (drive==="steering"&&v===44&&angle!=null?angle:0)+")"}>
            <rect x="-9" y="-17" width="18" height="34" rx="4" fill="var(--xv-text-mid)"/>
            {drive==="omni"&&<path d="M-6 -6L6 -12 M-6 3L6 -3 M-6 12L6 6" stroke="var(--xv-bg)" strokeWidth="2"/>}
          </g>))}
        {vector&&<g stroke="var(--xv-accent)" strokeWidth={3} fill="var(--xv-accent)">
          <path d={"M80 75L"+(80-y*scale)+" "+(75-x*scale)}/><circle cx={80-y*scale} cy={75-x*scale} r={3}/>
        </g>}
        {yaw!=null && sweep!=null && sweep>0 && <g transform={"translate(80 75) scale("+(yaw>0?-1:1)+" 1)"}
          stroke="var(--xv-series-2)" strokeWidth="3" fill="none" strokeLinecap="round">
          <path d={"M0 -62 A62 62 0 0 1 "+(62*Math.sin(sweep))+" "+(-62*Math.cos(sweep))}/>
          <path transform={"rotate("+(sweep*180/Math.PI)+")"} d="M-6 -67L0 -62L-6 -57"/>
        </g>}
      </svg>
      <section>
        {fields.demoChassis.slice(drive==="differential" ? 3 : 2).map(k=><div key={k}><span title={k}>{fieldLabel(k)}</span> <b>{num(data[k]??pick(data,k))?.toFixed(2)??"—"} {units[k]??"°"}</b></div>)}
        {wheels.map((v,i)=><div key={i}><span>{str(ids[i])||"#"+i}</span> <b>{num(v)?.toFixed(1)??"—"} rpm</b></div>)}
        {wheels.length>0&&!ids.length&&<small>{label("rpmOrder")}</small>}
      </section>
    </div>
  </div>;
}

export default function Vehicle(props:ProProps){
  const {kind,data}=props;
  if(kind==="demoCockpit"||kind==="demoWheels")return <Road {...props}/>;
  if(kind==="demoTracking")return <Tracking {...props}/>;
  if(kind==="demoCells")return <Cells {...props}/>;
  if(kind==="demoChassis")return <Base {...props}/>;
  return <div className="pr-stats">
    {fields[kind].filter(key=>!key.startsWith("cell_")).map(key=>{
      const raw=Object.hasOwn(data,key)?data[key]:pick(data,key);
      const values=Array.isArray(raw)?raw:[raw];
      const pct=key==="percentage";
      return <div key={key}><span title={key}>{fieldLabel(key)} · {units[key]}</span><strong>
        {values.length?values.map(v=>typeof v==="number"&&Number.isFinite(v)?(v*(pct?100:1)).toFixed(key==="cell_voltage"?3:2):"—").join(" · "):"—"}
      </strong>{pct&&num(raw)!=null&&<meter min={0} max={1} value={Number(raw)}/>}</div>;
    })}
  </div>;
}
