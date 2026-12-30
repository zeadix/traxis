import { useEffect, useMemo, useRef, useState } from "react";
import { downloadCsv } from "../review";
import { subscribeTheme, themeColor } from "../theme";
import { Button } from "../ui/Button";
import { canMeasurePath, display, grid, nearestPathPoint, pathPoints, pose, rpy, sameFrame, valid, type Grid, type Point } from "./robotData";
import { useInput, word, type Main } from "./robotRead";
import { Bar, Binding, Notice, color, metric } from "./RobotUi";

function rgb(name:string, ctx:CanvasRenderingContext2D) {
  ctx.fillStyle=themeColor(name);
  ctx.fillRect(0,0,1,1);
  return ctx.getImageData(0,0,1,1).data;
}

/** Unknown cells are left transparent. One pixel per original cell, with
 * origin translation and rotation applied later in the common world frame. */
function useRaster(source:Grid|undefined, cost:boolean, epoch:number) {
  const ref=useRef<HTMLCanvasElement | null>(null);
  useEffect(()=>{
    if (!source) return;
    const tile=document.createElement("canvas");
    tile.width=source.width; tile.height=source.height;
    const ctx=tile.getContext("2d");
    if (!ctx) return;
    const free=rgb("--xv-bg-elevated",ctx);
    const occupied=rgb(cost ? "--xv-danger" : "--xv-text",ctx);
    const pixels=ctx.createImageData(source.width,source.height);
    for (let i=0;i<source.data.length;i++) {
      const v=source.data[i];
      if (!valid(v) || v<0 || v>100) continue;
      const t=v/100;
      for (let c=0;c<3;c++) pixels.data[4*i+c]=cost ? occupied[c] : free[c]+(occupied[c]-free[c])*t;
      pixels.data[4*i+3]=cost ? t*180 : 255;
    }
    ctx.putImageData(pixels,0,0);
    ref.current=tile;
    return ()=>{ref.current=null; tile.width=tile.height=0;};
  },[source,cost,epoch]);
  return ref;
}
const fit={zoom:1,x:0,y:0};

export function Navigation(props:Main) {
  const {input,set}=props;
  const actual=useInput(props,"path","pathChannel",input.channel);
  const goal=useInput(props,"plan","planChannel",input.channel);
  const current=useInput(props,"pose","poseChannel",input.channel);
  const cost=useInput(props,"cost","costChannel",input.channel);
  const [epoch,theme]=useState(0);
  const [view,move]=useState(fit);
  const [size,resize]=useState(0);
  const canvas=useRef<HTMLCanvasElement>(null);
  const drag=useRef<Point|null>(null);
  useEffect(()=>subscribeTheme(()=>theme(k=>k+1)),[]);
  useEffect(()=>{
    const observer=new ResizeObserver(()=>resize(n=>n+1));
    observer.observe(canvas.current!);
    return ()=>observer.disconnect();
  },[]);
  const base=useMemo(()=>grid(input.value),[input.value]);
  const obstacle=useMemo(()=>grid(cost.value),[cost.value]);
  const frame=base?.frame ?? "";
  const path=useMemo(()=>pathPoints(actual.value,frame),[actual.value,frame]);
  const plan=useMemo(()=>pathPoints(goal.value,frame),[goal.value,frame]);
  const position=useMemo(()=>pose(current.value),[current.value]);
  const deviation=useMemo(()=>{
    if (!position.p || !sameFrame(position.frame,frame) || !plan || !canMeasurePath(1,plan)) return;
    return nearestPathPoint([position.p[0],position.p[1]],plan);
  },[position,frame,plan]);
  const canExport=canMeasurePath(path?.length ?? 0,plan);
  const tooLarge=!!(path?.length && plan && plan.length>=2 && !canExport);
  function exportDeviation() {
    if (!canExport || !path || !plan) return;
    downloadCsv("navigation-deviation", [
      ["frame", "track_topic", "track_log_ns", "plan_topic", "plan_log_ns", "point_index", "track_x_m", "track_y_m", "plan_x_m", "plan_y_m", "deviation_m"],
      ...path.map((point,index)=>{
        const hit=nearestPathPoint(point,plan);
        return [frame, actual.channel?.topic, actual.ns, goal.channel?.topic, goal.ns, index,
          ...point, hit?.point[0], hit?.point[1], hit?.distance];
      }),
    ]);
  }
  const tile=useRaster(base,false,epoch);
  const overlay=useRaster(obstacle,true,epoch);
  const offFrame = (actual.channel && !actual.issue && !path) ||
    (goal.channel && !goal.issue && !plan) ||
    (position.p && !sameFrame(position.frame,frame)) ||
    (obstacle && !sameFrame(obstacle.frame,frame));
  const pan=(dx:number,dy:number)=>move(v=>({...v,x:v.x+dx,y:v.y+dy}));
  const zoom=(factor:number)=>move(v=>{
    const next=Math.min(64, Math.max(.25,v.zoom*factor));
    return {zoom:next,x:v.x*next/v.zoom,y:v.y*next/v.zoom};
  });
  useEffect(()=>{
    const el=canvas.current, ctx=el?.getContext("2d");
    if (!ctx || !el) return;
    const dpr=window.devicePixelRatio || 1, w=el.clientWidth, h=el.clientHeight;
    el.width=Math.round(w*dpr); el.height=Math.round(h*dpr);
    if (!base || !tile.current || !w || !h) return;
    const c=Math.cos(base.yaw),s=Math.sin(base.yaw);
    const mw=base.width*base.resolution,mh=base.height*base.resolution;
    const scale=view.zoom*.96*Math.min(w/(Math.abs(mw*c)+Math.abs(mh*s)),h/(Math.abs(mw*s)+Math.abs(mh*c)));
    ctx.scale(dpr,dpr);
    ctx.translate(w/2+view.x,h/2+view.y);
    ctx.scale(scale,-scale);
    ctx.translate(-base.origin[0]-(mw*c-mh*s)/2,-base.origin[1]-(mw*s+mh*c)/2);
    ctx.imageSmoothingEnabled=false;
    const drawGrid=(g:Grid,img:HTMLCanvasElement)=>{
      ctx.save();
      ctx.translate(g.origin[0],g.origin[1]);
      ctx.rotate(g.yaw);
      ctx.drawImage(img,0,0,g.width*g.resolution,g.height*g.resolution);
      ctx.restore();
    };
    drawGrid(base,tile.current);
    if (obstacle && overlay.current && sameFrame(frame,obstacle.frame)) drawGrid(obstacle,overlay.current);
    const stroke=(line:Point[] | undefined,token:string,dashed:boolean)=>{
      if (!line?.length) return;
      ctx.save();
      if (dashed) ctx.setLineDash([6/scale,4/scale]);
      ctx.beginPath();
      ctx.moveTo(...line[0]);
      for (let i=1;i<line.length;i++) ctx.lineTo(...line[i]);
      ctx.strokeStyle=themeColor(token);
      ctx.lineWidth=2/scale;
      ctx.stroke();
      ctx.restore();
    };
    stroke(plan,"--xv-series-2",true);
    stroke(path,"--xv-series-1",false);
    if (position.p && sameFrame(position.frame,frame)) {
      if (deviation) {
        ctx.beginPath();
        ctx.moveTo(...deviation.point);
        ctx.lineTo(position.p[0],position.p[1]);
        ctx.strokeStyle=themeColor("--xv-series-3");
        ctx.lineWidth=2/scale;
        ctx.stroke();
      }
      ctx.translate(position.p[0],position.p[1]);
      ctx.scale(1/scale,1/scale);
      const yaw=rpy(position.q)?.[2];
      ctx.beginPath();
      if (valid(yaw)) {
        ctx.rotate(yaw);
        ctx.moveTo(10,0);ctx.lineTo(-6,6);ctx.lineTo(-3,0);ctx.lineTo(-6,-6);ctx.closePath();
      } else ctx.arc(0,0,5,0,Math.PI*2);
      ctx.fillStyle=themeColor("--xv-series-3");ctx.fill();
      ctx.lineWidth=1.5; ctx.strokeStyle=themeColor("--xv-text");ctx.stroke();
    }
  },[base,obstacle,path,plan,position,deviation,frame,epoch,size,view,tile,overlay]);
  return <>
    {props.expanded && <Bar>
      <Binding input={actual} set={set} label="path"/><Binding input={goal} set={set} label="plan"/>
      <Binding input={current} set={set} label="pose"/><Binding input={cost} set={set} label="cost"/>
    </Bar>}
    <Bar>
      <Button size="sm" aria-label={word("zoomOut")} disabled={!base} onClick={()=>zoom(.8)}>−</Button>
      <Button size="sm" aria-label={word("zoomIn")} disabled={!base} onClick={()=>zoom(1.25)}>+</Button>
      <Button size="sm" disabled={!base} onClick={()=>move(fit)}>{word("fit")}</Button>
      <span><span className="rb-key" style={{borderColor:color(0)}}/>{word("path")}</span>
      <span><span className="rb-key rb-dashed" style={{borderColor:color(1)}}/>{word("plan")}</span>
      <output>{frame||"—"} · {display(base?.resolution)} m/px</output>
    </Bar>
    <Bar>
      <span>{word("planDistance")} <output data-navigation-deviation="" title={word("planDistanceHint")}>{metric(deviation?.distance,"m")}</output></span>
      <Button size="sm" disabled={!canExport} title={word("planExportHint")} onClick={exportDeviation}>{word("planExport")}</Button>
    </Bar>
    <canvas ref={canvas} className="rb-map" tabIndex={0} aria-label={word("map")+" · "+word("pan")} title={word("pan")}
      onPointerDown={e=>{
        if (!base) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current=[e.clientX,e.clientY];
      }} onPointerMove={e=>{
        if (!drag.current) return;
        pan(e.clientX-drag.current[0],e.clientY-drag.current[1]);
        drag.current=[e.clientX,e.clientY];
      }} onLostPointerCapture={()=>{drag.current=null;}}
      onWheel={e=>{if(base) zoom(e.deltaY<0 ? 1.1 : 1/1.1);}}
      onKeyDown={e=>{
        if (!base) return;
        if (e.key==="ArrowUp") pan(0,-18);
        else if (e.key==="ArrowDown") pan(0,18);
        else if (e.key==="ArrowLeft") pan(-18,0);
        else if (e.key==="ArrowRight") pan(18,0);
        else return;
        e.stopPropagation();e.preventDefault();
      }}/>
    <Notice>{(!input.issue && !base) || (cost.channel && !cost.issue && !obstacle) ? word("invalidGrid") :
      offFrame ? word("unrelated") : tooLarge ? word("planExportLimit") :
        [actual,goal,current,cost].filter(s=>s.channel && s.issue).map(s=>s.channel!.topic+" · "+word(s.issue!)).join(" · ")}</Notice>
  </>;
}
