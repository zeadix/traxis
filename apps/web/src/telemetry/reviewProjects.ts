import {startDock} from "../dock/workspaces.ts";
import type { DataSource } from "../datasource";
import type { MosaicNode } from "../dock/types";
import type { ChannelLike, WorkspaceLayout } from "../panels/registry";
import type { Version } from "../versions";
import { openFusion } from "./fusion.ts";
import { streetState, type StreetActor } from "./lidarCity.ts";
import { labels } from "./labels.ts";
import { demoInner } from "./projects.ts";
import { TrackingSource } from "./reviewBinary.ts";
import { candidateField, markReview, trackGeo, truthField } from "./reviewBindings.ts";
import { TelemetrySource } from "./source.ts";

type Review = "tracking" | "regression";
const shiftMs = 120;

// A local tangent plane anchored at the synthetic street origin. The car faces
// east throughout the pass: +X east, +Y north. WGS84 radii at the origin.
const lat0=31.21, lon0=121.48;
const phi=lat0*Math.PI/180, eccentricity2=6.69437999014e-3;
const w=Math.sqrt(1-eccentricity2*Math.sin(phi)**2);
const north=6378137*(1-eccentricity2)/(w**3), east=6378137*Math.cos(phi)/w;
const fix=(x:number,y:number)=>({
  latitude:lat0+y/north*180/Math.PI,longitude:lon0+x/east*180/Math.PI,
});

function tracks(ds:TrackingSource) {
  const previous = new Map<string,{x:number;y:number}>();
  return (i:number,ns:number,truth:StreetActor[])=>{
    // The camera and point cloud are unmodified observations. The detector
    // drops the crossing pedestrian from 12.0 through 13.4 s, then reacquires it.
    const active = truth.filter(a=>a.id!=="crosswalk" || i<120 || i>=135);
    const {distance_m:origin,speed_mps}=streetState(i);
    const entities=active.map(({id,x,y})=>{
      const worldX=origin+x;
      const prev=previous.get(id);
      return {
        id,...fix(worldX,y),distance_m:Math.hypot(x,y),
        ...(prev && {speed_mps:Math.hypot(worldX-prev.x,y-prev.y)*10}),
        confidence:id==="crosswalk" && ((i>=110 && i<120) || (i>=135 && i<145)) ? .64 : .97,
      };
    });
    previous.clear();
    for (const {id,x,y} of active) previous.set(id,{x:origin+x,y});
    const ego={...fix(origin,0),speed_mps,heading_deg:90};
    if (!ds.ingestJson("/tracking/ego","traxis.demo.VehicleFix",ns,ego) ||
        !ds.ingestJson(trackGeo.topic,"traxis.demo.Targets",ns,{entities}))
      throw Error(labels().deviceError);
    ds.encodeDetections(ns,entities.map(a=>a.id));
    return active;
  };
}

function detections(ds:TelemetrySource, candidate:boolean) {
  const field = candidate ? candidateField : truthField;
  return (i:number,ns:number,truth:StreetActor[])=>{
    let entities=truth;
    if (candidate) {
      entities=truth.filter(a=>a.id!=="crosswalk" || i<130 || i>=155);
      const walker=truth.find(a=>a.id==="crosswalk");
      // Deliberate false positive on the curb, overlapping the missed crossing.
      if (walker && i>=136 && i<170)
        entities.push({...walker,id:"phantom",y:-5.1,x:walker.x+2.5,walking:false});
      const error = i>=70 && i<100 ? .8 : i>=190 && i<210 ? 1.6 : 0;
      if (error) entities=entities.map(a=>a.id==="adjacent" ? {...a,y:a.y-error} : a);
    }
    const car=entities.find(a=>a.id==="adjacent");
    if (!car || !ds.ingestJson(field.topic,"traxis.demo.DetectionRange",ns,{
      // The neighbouring car is in the right lane, so clearance from the
      // vehicle centreline is -Y. A/B deviations are exactly +0.8 or +1.6 m.
      id:car.id,[field.path]:-car.y,count:entities.length,
    })) throw Error(labels().deviceError);
    return entities;
  };
}

function candidateVersion(url:string, signal:AbortSignal):Version {
  const controller=new AbortController();
  const dispose=()=>{
    signal.removeEventListener("abort",dispose);
    controller.abort();
  };
  signal.addEventListener("abort",dispose,{once:true});
  try {
    const source=new TelemetrySource(url+"/candidate");
    const pkg=openFusion(source,controller.signal,{
      startNs:shiftMs*1e6,cloud:false,objects:detections(source,true),
    });
    markReview(pkg,"candidate");
    return {
      id:-1, label:"B", channels:JSON.parse(pkg.channels_json()),pkg,
      // The viewer translates B timestamps onto A by ADDING the offset.
      offsetMs:-shiftMs, dispose,
      video:async()=>new (await import("../frame-source")).WasmFrameSource(pkg),
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

export async function openReview(id:Review,url:string,signal:AbortSignal):Promise<{ds:DataSource;compare?:Version}> {
  signal.throwIfAborted();
  if (id==="tracking") {
    const source=new TrackingSource(url);
    const ds=openFusion(source,signal,{objects:tracks(source)});
    markReview(ds,id);
    return {ds};
  }
  const compare=candidateVersion(url,signal);
  try {
    // Give an immediately superseding open a chance to cancel before building A.
    await new Promise<void>(resolve=>setTimeout(resolve,0));
    signal.throwIfAborted();
    const source=new TelemetrySource(url);
    const ds=openFusion(source,signal,{objects:detections(source,false)});
    markReview(ds,id);
    return {ds,compare};
  } catch (error) {
    compare.dispose();
    throw error;
  }
}

type Tree=MosaicNode<string>;
const split=(direction:"row"|"column",a:Tree,b:Tree,percent:number):Tree=>({
  type:"split",direction,children:[a,b],splitPercentages:[percent,100-percent],
});

export const regressionOuter=startDock("source",typeof window==="undefined"?1440:window.innerWidth,split("row","workspace","compare",34));

export function reviewLayout(id:Review,channels:ChannelLike[],_tracks:number[]):WorkspaceLayout {
  const {windows:{scene3d,image,plot,demoCockpit}}=demoInner("fusion",1,channels);
  const compact=typeof window!=="undefined" && window.innerWidth<900;
  if (id==="regression") {
    return {version:1,windows:{scene3d,image,demoCockpit},
      tree:split("column",split("column","image","scene3d",47),"demoCockpit",72)};
  }
  const map={id:"map",type:"map" as const,bindId:channels.find(c=>c.topic==="/tracking/ego")?.id??null};
  const tree=compact
    ? split("column","scene3d",{type:"tabs",tabs:["demoCockpit","image","map","plot"],activeTabIndex:0},50)
    : split("row",split("column","scene3d",split("row","demoCockpit","plot",40),65),split("column","image","map",50),58);
  return {version:1,windows:{scene3d,image,plot,map,demoCockpit},tree};
}
