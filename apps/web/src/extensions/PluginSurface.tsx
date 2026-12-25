import {useEffect,useRef,useState,useSyncExternalStore} from "react";
import {backgroundOf,contributions,extVersion,noteExtError,subscribeExt,type Contribution} from "./manager";

interface Props{
  kind:"imageOverlays"|"mapLayers"|"timelineTracks";
  panel:string;
  source:string;
  topic?:string;
  timeNs:number;
  width?:number;
  height?:number;
  crs?:string;
  projection?:{project(p:{lat:number;lon:number}):{x:number;y:number}};
  start?:number;
  end?:number;
}
interface Shape{lat?:number;lon?:number;timeNs?:number;x:number;y:number;w?:number;h?:number;label?:string;series?:number}
function Layer({row,source,kind,projection,...args}:Props & {row:Contribution}){
  const [shapes,draw]=useState<Shape[]>([]);
  const latest=useRef(args);
  latest.current=args;
  const pending=useRef(false);
  const queued=useRef(false);
  const epoch=useRef(0);
  useEffect(()=>{
    draw([]);
    return()=>{epoch.current++;};
  },[source,args.topic,row.uid]);
  const version=useSyncExternalStore(subscribeExt,extVersion);
  useEffect(()=>{
    const sb=backgroundOf(row.ext);
    if(!sb?.registered.has("draw:"+row.id))return;
    async function pump(){
      if(!sb)return;
      if(pending.current){queued.current=true;return;}
      pending.current=true;
      try{
        do{
          queued.current=false;
          const stamp=epoch.current;
          const items=await sb.invoke<Shape[]>("draw:"+row.id,sb.manifest.permissions.includes("data:read")?latest.current:{panel:latest.current.panel});
          if(stamp!==epoch.current||sb!==backgroundOf(row.ext))continue;
          draw(Array.isArray(items)?items.slice(0,512).filter(o=>o&&typeof o==="object"):[]);
        }while(queued.current);
      }catch(error){if(sb===backgroundOf(row.ext))noteExtError(row.ext,String(error));}
      finally{pending.current=false;}
    }
    void pump();
  },[row.id,row.ext,args.timeNs,args.topic,args.width,args.height,args.start,args.end,args.crs,source,version]);
  return <svg className="xv-plugin-surface" data-extension-layer={row.uid} aria-hidden="true">
    {shapes.map((o,i)=>{
      let u=o.x,v=o.y;
      if(projection&&args.width&&args.height&&Number.isFinite(o.lat)&&Number.isFinite(o.lon)){
        const point=projection.project({lat:o.lat!,lon:o.lon!});
        u=point.x/args.width;v=point.y/args.height;
      }
      if(kind==="timelineTracks"&&Number.isFinite(o.timeNs)&&args.start!=null&&args.end!=null){
        u=(o.timeNs!-args.start)/(args.end-args.start);v=0;
      }
      if(!Number.isFinite(u)||!Number.isFinite(v))return null;
      const x=u*100+"%",y=v*100+"%";
      const color=Number.isInteger(o.series)&&o.series!>=1&&o.series!<=8?["var(--xv-series-1)", "var(--xv-series-2)", "var(--xv-series-3)", "var(--xv-series-4)", "var(--xv-series-5)", "var(--xv-series-6)", "var(--xv-series-7)", "var(--xv-series-8)"][o.series!-1]:"var(--xv-accent)";
      return <g key={i} fill={color}>
        {kind==="timelineTracks"?<rect x={x} width="3" height="12"/>:
          o.w&&o.h&&Number.isFinite(o.w)&&Number.isFinite(o.h)?<rect x={x} y={y} width={o.w*100+"%"} height={o.h*100+"%"} stroke={color} fill="none" strokeWidth="2"/>:<circle cx={x} cy={y} r={4}/>}
        {typeof o.label==="string"&&<text x={x} y={y} dx={6} dy={-4}>{o.label.slice(0,64)}</text>}
      </g>;
    })}
  </svg>;
}
export function PluginSurface(props:Props){
  useSyncExternalStore(subscribeExt,extVersion);
  return contributions(props.kind).filter(c=>!c.topic||c.topic===props.topic)
    .map(row=><Layer {...props} key={row.uid} row={row}/>);
}
