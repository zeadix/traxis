import type { SceneRole } from "./appearance";
import type { Vec } from "../pro/robot/analysis";
import { rpyToQuat } from "../ros/urdf.ts";

export type Color={r:number;g:number;b:number;a:number};
export const xyz=([x,y,z]:Vec)=>({x,y,z});
export const pose=(position:Vec,rpy?:Vec)=>({position:xyz(position),orientation:rpy && rpyToQuat(rpy)});
export const up=(p:Vec,h:number):Vec=>[p[0],p[1],p[2]+h];
export const steel={r:.32,g:.52,b:.67,a:1};
export const bright={r:.77,g:.89,b:.95,a:1};
export const dark={r:.1,g:.22,b:.35,a:1};
export const accent={r:.05,g:.71,b:.97,a:1};
export const contact={r:.02,g:.87,b:.57,a:1};
export const highlight={r:1,g:.61,b:.08,a:1};

export function segment(a:Vec,b:Vec,width:number,color:Color,sceneRole?:SceneRole) {
  const [x,y,z]=b.map((n,i)=>n-a[i]);
  const length=Math.hypot(x,y,z);
  // The native cylinder spans local z=[0,1]. Anchor its base at the joint.
  const rotation:Vec=[0,Math.atan2(Math.hypot(x,y),z),Math.atan2(y,x)];
  return {pose:pose(a,rotation),size:xyz([width,width,length]),color,sceneRole};
}

export function ball(center:Vec,d:number,color:Color,sceneRole?:SceneRole) {
  return {pose:pose(center),size:xyz([d,d,d]),color,sceneRole};
}
export function box(center:Vec,size:Vec,color:Color,rpy?:Vec,sceneRole?:SceneRole) {
  return {pose:pose(center,rpy),size:xyz(size),color,sceneRole};
}
export function path(points:Vec[],color:Color,closed=false,sceneRole?:SceneRole) {
  return {points:points.map(xyz),type:closed?1:0,color,sceneRole};
}
