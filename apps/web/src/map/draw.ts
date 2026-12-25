import { themeColor } from "../theme";
import { degrees, speedMps, stale, type MapRow } from "./config";
import { convertCoord, type CoordSystem, type MapProjection } from "./geo";
import { gpsAt, type GpsPoint, type GpsTrack } from "./gps";
import type { Layers } from "./navigation";

export function mapPoints(track:GpsTrack,output:CoordSystem,gap:number) {
  return track.points.map((p,i,points)=>{
    const split=i>0 && p.t-points[i-1].t>gap;
    if (!split && output==="wgs84") return p;
    return {...p,...convertCoord(p,"wgs84",output),breakBefore:split || p.breakBefore};
  });
}

type Context=CanvasRenderingContext2D;
export function drawNavigation(ctx:Context,proj:MapProjection,layers:Layers,selected:string) {
  const border=themeColor("--xv-canvas-bg"),ink=themeColor("--xv-text");
  const air=themeColor("--xv-series-3"),sea=themeColor("--xv-series-2");
  const active=themeColor("--xv-accent");
  ctx.save();
  ctx.lineJoin="round";ctx.lineCap="round";
  if(layers.footprint.length){
    const corners=layers.footprint.map(proj.project);
    if(corners.every(({x,y})=>Math.hypot(x-corners[0].x,y-corners[0].y)<proj.size/2)){
      ctx.beginPath();
      corners.forEach(({x,y})=>ctx.lineTo(x,y));
      ctx.closePath();
      ctx.globalAlpha=.14;ctx.fillStyle=air;ctx.fill();
      ctx.globalAlpha=.8;ctx.strokeStyle=air;ctx.lineWidth=1.5;ctx.stroke();
    }
  }
  ctx.globalAlpha=1;
  function path(points:({lat:number;lon:number;breakBefore?:boolean}|undefined)[],color:string,width:number) {
    let prev:{x:number;y:number}|undefined;
    ctx.beginPath();
    for(const p of points){
      if(!p){prev=undefined;continue;}
      const {x,y}=proj.project(p);
      if(!prev||p.breakBefore||Math.hypot(prev.x-x,prev.y-y)>=proj.size/2)ctx.moveTo(x,y);
      else ctx.lineTo(x,y);
      prev={x,y};
    }
    ctx.lineWidth=width;ctx.strokeStyle=color;ctx.stroke();
  }
  ctx.setLineDash([5,4]);path(layers.route,air,2);ctx.setLineDash([]);
  for(const [id,points] of layers.trails)path(points,id===selected?active:sea,id===selected?3:2);
  for(const mark of layers.markers){
    const {x,y}=proj.project(mark);
    const chosen=selected===mark.id;
    const color=chosen?active:mark.type==="ship"?sea:air;
    ctx.save();ctx.translate(x,y);
    if(chosen){
      ctx.beginPath();ctx.arc(0,0,13,0,Math.PI*2);
      ctx.strokeStyle=active;ctx.lineWidth=2.5;ctx.stroke();
    }
    ctx.fillStyle=border;ctx.strokeStyle=color;ctx.lineWidth=2;
    ctx.save();ctx.beginPath();
    if(mark.type==="ship"&&mark.course!==undefined){
      ctx.rotate(mark.course*Math.PI/180-proj.rotation);
      ctx.moveTo(0,-10);ctx.lineTo(6,6);ctx.lineTo(-6,6);ctx.closePath();
    }else if(mark.type==="home")ctx.roundRect(-9,-9,18,18,4);
    else ctx.arc(0,0,mark.type==="ship"?6:4,0,Math.PI*2);
    ctx.fill();ctx.stroke();ctx.restore();
    if(chosen||mark.type==="home"||mark.type==="ship"&&layers.markers.length<=8) {
      const y=chosen||mark.type==="home"?-22:-17;
      ctx.font="600 11px monospace";ctx.textBaseline="middle";ctx.textAlign="center";
      ctx.strokeStyle=border;ctx.fillStyle=ink;ctx.lineWidth=3;
      ctx.strokeText(mark.label,0,y);ctx.fillText(mark.label,0,y);
    }
    ctx.restore();
  }
  ctx.restore();
}

const step=(distance:number)=>{
  const power=10**Math.floor(Math.log10(distance));
  return power*(distance>=power*5 ? 5 : distance>=power*2 ? 2 : 1);
};
export function scaleText(mpp:number) {
  const meters=step(84*mpp);
  return {pixels:Math.round(meters/mpp),label:meters>=1000 ? meters/1000+" km" : meters+" m"};
}

export function drawGrid(ctx:Context,proj:MapProjection,w:number,h:number) {
  const center=proj.unproject(w/2,h/2);
  const stride=step(proj.metersPerPixel*145);
  const cell=stride/proj.metersPerPixel;
  const radius=Math.hypot(w,h)/2;
  ctx.save();
  ctx.translate(w/2,h/2);
  ctx.rotate(-proj.rotation);
  const offsetX=proj.centerX*proj.size%cell,offsetY=proj.centerY*proj.size%cell;
  ctx.strokeStyle=themeColor("--xv-canvas-grid");
  ctx.fillStyle=themeColor("--xv-canvas-faint");
  ctx.lineWidth=1;
  ctx.font="10px monospace";
  ctx.beginPath();
  const precision=Math.max(1,Math.min(6,Math.ceil(Math.log10(111320/stride))+1));
  for(let i=-Math.ceil(radius/cell);i<=Math.ceil(radius/cell)+1;i++) {
    const x=i*cell-offsetX,y=i*cell-offsetY;
    ctx.moveTo(x,-radius);ctx.lineTo(x,radius);
    ctx.moveTo(-radius,y);ctx.lineTo(radius,y);
    if (!proj.rotation && w>360 && h>170) {
      if (i%2===0 && x>58-w/2 && x<w/2-68) ctx.fillText(proj.unproject(x+w/2,h/2).lon.toFixed(precision)+"°",x+4,14-h/2);
      if (Math.abs(center.lat)<85 && y>19-h/2 && y<h/2-26) ctx.fillText(proj.unproject(w/2,y+h/2).lat.toFixed(precision)+"°",5-w/2,y-4);
    }
  }
  ctx.stroke();
  ctx.restore();
}

export function drawTracks(ctx:Context, proj:MapProjection, paths:GpsPoint[][], kept:number[][], rows:MapRow[],
  ns:number,t0:number,t1:number,gap:number,settings:Record<string,unknown>) {
  const colors=["--xv-series-1","--xv-series-2","--xv-series-3","--xv-series-4",
    "--xv-series-5","--xv-series-6","--xv-series-7","--xv-series-8"].map(name=>themeColor(name));
  const ramp=[colors[0],colors[2],colors[3],colors[1],colors[4]];
  const neutral=themeColor("--xv-canvas-faint");
  const border=themeColor("--xv-canvas-bg");
  const warn=themeColor("--xv-warn");
  const {mapColor,mapMarkers,mapFuture,mapAccuracy}=settings;
  const color=(p:GpsPoint,i:number)=>{
    if(mapColor==="speed") {
      const speed=speedMps(p,rows[i]);
      return speed===undefined ? neutral : ramp[Math.min(4,Math.floor(Math.abs(speed)/5))];
    }
    if(mapColor==="time") return ramp[Math.max(0,Math.min(4,Math.floor(5*(p.t-t0)/Math.max(1,t1-t0))))];
    if(mapColor==="quality") return p.quality===undefined ? neutral : ramp[Math.min(4,Math.max(0,Math.floor(p.quality)))];
    return colors[i];
  };
  function circle(x:number,y:number,r:number,fill:string,edge:string,width:number) {
    ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);
    ctx.fillStyle=fill;ctx.fill();
    ctx.lineWidth=width;ctx.strokeStyle=edge;ctx.stroke();
  }
  ctx.lineCap="round";
  ctx.lineJoin="round";
  paths.forEach((points,i)=>{
    if (!points.length) return;
    const head=gpsAt(points,ns);
    const indices=kept[i];
    let prev:ReturnType<MapProjection["project"]>|undefined,style="",future=false;
    function add(p:GpsPoint) {
      const xy=proj.project(p);
      const nextColor=color(p,i),nextFuture=p.t>ns;
      if(nextFuture && mapFuture===false) return;
      const restart=style!==nextColor || nextFuture!==future;
      if(restart) {
        if(style) ctx.stroke();
        ctx.beginPath();
        style=nextColor;future=nextFuture;
        ctx.globalAlpha=future ? .54 : 1;
        ctx.lineWidth=future?2:i?2.5:3.5;
        ctx.strokeStyle=style;
        ctx.setLineDash(future ? [5,5] : []);
      }
      if(prev && !p.breakBefore && Math.hypot(prev.x-xy.x,prev.y-xy.y)<proj.size/2) {
        if(restart) ctx.moveTo(prev.x,prev.y);
        ctx.lineTo(xy.x,xy.y);
      } else ctx.moveTo(xy.x,xy.y);
      prev=xy;
    }
    for(let j=0;j<indices.length;j++) {
      const p=points[indices[j]];
      if(head && p.t>ns && j && points[indices[j-1]].t<head.t) add(head);
      if(p.t>ns && mapFuture===false) break;
      add(p);
    }
    if(style) ctx.stroke();
    ctx.setLineDash([]);ctx.globalAlpha=1;
    if(mapMarkers!==false) {
      const start=proj.project(points[0]),end=proj.project(points.at(-1)!);
      if (head || mapFuture!==false) circle(start.x,start.y,4,border,colors[i],2.5);
      if(mapFuture!==false || ns>=points.at(-1)!.t) {
        ctx.fillStyle=colors[i];ctx.strokeStyle=border;ctx.lineWidth=2;
        ctx.fillRect(end.x-4,end.y-4,8,8);ctx.strokeRect(end.x-4,end.y-4,8,8);
      }
    }
  });
  for(let i=paths.length-1;i>=0;i--) {
    const p=gpsAt(paths[i],ns);
    if(!p) continue;
    const {x,y}=proj.project(p);
    const lost=stale(p,ns,gap), ink=lost?warn:colors[i];
    const angle=degrees(p,rows[i]);
    ctx.save();
    ctx.translate(x,y);
    if(!lost && mapAccuracy!==false && p.accuracy && p.accuracy>0) {
      ctx.globalAlpha=.18;
      circle(0,0,Math.min(1e6,p.accuracy/proj.metersPerPixel),ink,ink,2);
    }
    ctx.globalAlpha=.18;
    circle(0,0,i?10:15,ink,ink,1);
    ctx.globalAlpha=1;
    if(lost) {
      ctx.setLineDash([3,3]);
      circle(0,0,10,border,ink,2);
      ctx.setLineDash([]);
      circle(0,0,3,ink,border,1);
    } else if(angle!==undefined) {
      ctx.rotate(angle*Math.PI/180-proj.rotation);
      ctx.beginPath();ctx.moveTo(0,-12);ctx.lineTo(8,9);ctx.lineTo(0,6);ctx.lineTo(-8,9);ctx.closePath();
      ctx.lineWidth=2;ctx.strokeStyle=border;ctx.fillStyle=ink;ctx.fill();ctx.stroke();
    } else circle(0,0,i?5:7,ink,border,2.5);
    ctx.restore();
  }
}
