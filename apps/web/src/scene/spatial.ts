import type { SceneEntity } from "./parse";

export type SpatialLayer = "environment" | "trail" | "plan" | "sensors" | "targets" | "wind";
export type SpatialWorld = {
  /** Absolute position of the model pivot in metres. Heading is clockwise from north. */
  center: [number, number, number];
  heading?: number;
  /** Radians from directly behind. Narrow vehicles need more of a side view. */
  followOffset?: number;
  /** Optional follow-view elevation (radians) for tight manoeuvring scenes. */
  followPitch?: number;
  kind: "air" | "marine" | "road" | "robot";
  layers: Partial<Record<SpatialLayer, SceneEntity[]>>;
  scale?: number;
  distance?: number;
  extent?: number;
  overview?: [number, number, number];
  height?: number;
  synthetic?: boolean;
};

export const spatialLayers = ["environment","trail","plan","sensors","targets","wind"] as const;
export const spatialViews = ["follow","overview","detail","free"] as const;
export type SpatialView = typeof spatialViews[number];
export type SpatialOptions = {view:SpatialView; hidden:readonly SpatialLayer[]};
export function spatialOptions(settings?:Record<string,unknown>):SpatialOptions {
  const view=spatialViews.find(v=>v===settings?.spatialView)??"follow";
  const off=settings?.spatialLayers;
  return {view,hidden:Array.isArray(off)?spatialLayers.filter(k=>off.includes(k)):[]};
}

// Only the named streams produced by the flight log readers have these unit
// and frame guarantees. Do not infer position from arbitrary x/y/z columns.
export function standardPosition(channel:{schemaName?:string;topic:string}){
  const {topic,schemaName}=channel;
  return (schemaName==="ulog.vehicle_local_position" && topic.endsWith("/fmu/out/vehicle_local_position")) ||
    ((schemaName==="mavlink.LOCAL_POSITION_NED" || schemaName==="mavlink.GLOBAL_POSITION_INT") &&
      topic.endsWith("/mavlink/"+schemaName.slice(8)));
}

export function bodyScale(world:SpatialWorld|undefined,view:SpatialView) {
  return view==="detail" ? 1 : world?.scale??1;
}

export function worldCamera(world:SpatialWorld,view:SpatialView,aspect:number) {
  const overview=view==="overview";
  const detail=view==="detail";
  const robot=world.kind==="robot";
  const target=overview && world.overview ? world.overview : world.center;
  const distance=world.distance??(robot?2:20);
  // In ENU the camera eye is on the opposite side of the course, slightly
  // offset so that the model never hides the entire upcoming path.
  const yaw=overview || robot || world.heading==null ? -1.04
    : -Math.PI/2-world.heading*Math.PI/180+(detail ? .86 : world.followOffset ?? .39);
  const pitch=view==="follow" && world.followPitch!=null ? world.followPitch :
    overview?.94:world.kind==="air"&&!detail?.57:robot?.42:.36;
  const range=overview?Math.max(distance,(world.extent??distance)*2.28):
    detail?distance/(world.scale??1)*(robot?.86:.64):distance;
  return {target:[...target] as SpatialWorld["center"],yaw,pitch,
    dist:range/Math.min(1,Math.max(.28,aspect)*(overview?1:1.3))};
}

// Sample on a fixed time grid, independent of the playback rate, the sequence
// of seeks and the display refresh rate. Keep only the current interval.
export class SpatialHistory<T extends {ns:number}> {
  private cache = new Map<number,T>();
  clear(){this.cache.clear();}
  past(ns:number,lookup:(at:number)=>T|undefined,step=100e6,span=30e9,maxGap=250e6){
    const rows:T[]=[];
    const next=new Map<number,T>();
    let previous=ns;
    const end=Math.max(0,ns-span);
    const tick=Math.ceil(ns/step)-1;
    for(let i=0;i<300;i++){
      const at=(tick-i)*step;
      if(at<end)break;
      const row=this.cache.get(at)??lookup(at);
      if(!row || row.ns>at || row.ns<end || previous-row.ns>maxGap)break;
      next.set(at,row);
      if(row.ns===previous)continue;
      if(row.ns>previous)break;
      rows.push(row);
      previous=row.ns;
    }
    this.cache=next;
    return rows;
  }
}
