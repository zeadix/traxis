import {decodePointCloud} from "../scene/pointcloud.ts";
import {lastScan,scanPeriodNs,streetActors} from "./lidarCity.ts";
import {fields,stride,frameId,color} from "./lidarFrame.ts";

// Near-field scanner under the front bumper, expressed in the roof scanner's
// base_link. Intersect a 120° fan with the road and moving actor footprints.
export function bumperScan(index:number) {
  if(index<0 || index>lastScan || !Number.isInteger(index))return;
  const objects=streetActors(index).filter(a=>a.id!=="ego" && a.x>-2 && a.x<19);
  const data=new Float32Array(241*16*4);
  let n=0;
  for(let ray=-120;ray<=120;ray++){
    const angle=ray*Math.PI/360,dx=Math.cos(angle),dy=Math.sin(angle);
    let first=16,top=0;
    for(const actor of objects) {
      const x=actor.x-1.7,y=actor.y,cos=Math.cos(actor.yaw),sin=Math.sin(actor.yaw);
      const distances=(d:number,dir:number,half:number)=>{
        if(Math.abs(dir)<1e-7)return Math.abs(d)<=half?[-Infinity,Infinity]:[Infinity,-Infinity];
        const a=(d-half)/dir,b=(d+half)/dir;
        return [Math.min(a,b),Math.max(a,b)];
      };
      const u=distances(x*cos+y*sin,dx*cos+dy*sin,actor.length/2);
      const v=distances(y*cos-x*sin,dy*cos-dx*sin,actor.width/2);
      const d=Math.max(u[0],v[0]);
      if(d>.12 && d<first && d<=Math.min(u[1],v[1])) {first=d;top=actor.height;}
    }
    for(let k=0;k<16;k++){
      const slope=Math.tan((-23+2*k)*Math.PI/180);
      const ground=slope<0?-.53/slope:Infinity;
      const hit=first<ground && .53+first*slope<=top;
      const distance=hit?first:ground;
      if(distance>16)continue;
      data.set([1.7+dx*distance,dy*distance,.53+distance*slope,hit?228:92],n);
      n+=4;
    }
  }
  const bytes=new Uint8Array(data.buffer,0,n*4);
  const decoded=decodePointCloud({frameId,t:index*scanPeriodNs,fields,pointStride:stride,count:n/4,data:bytes,
    pose:{position:{x:0,y:0,z:0},orientation:{x:0,y:0,z:0,w:1}}},color);
  const view=new DataView(bytes.buffer,0,bytes.length);
  return {frameId,...color,decoded:{...decoded,fields:{fields,view,base:(i:number)=>i*stride}}};
}
