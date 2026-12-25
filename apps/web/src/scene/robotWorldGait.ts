import type { SceneEntity as Entity } from "./parse";
import type { SpatialWorld } from "./spatial";
import type { Signals } from "../pro/types";
import { number, vec, type Foot, type Vec } from "../pro/robot/analysis.ts";
import { crawler } from "../pro/robot/course.ts";
import { accent, ball, bright, box, contact, dark, highlight, path, pose, steel, up, xyz } from "./robotWorldPrimitives.ts";

const {PI,sin,cos,hypot}=Math;
type Strip={ground:Vec; yaw:number};

// Fixed demonstration geometry. Keep it unscaled and independent of the
// playhead, so a reverse seek travels back over the same terrain markings.
const courses=new Map<string,{surface:Entity;overview:Vec;extent:number}>();
function course(id:string) {
  const cached=courses.get(id);
  if(cached)return cached;
  const route:Strip[]=[];
  if(id==="ramp") {
    route.push({ground:[-.85,0,0],yaw:0});
    for(let i=160;i<=1400;i+=20)route.push(crawler(i/100));
    const {ground:[x,y,z],yaw}=crawler(14);
    route.push({ground:[x+.85*cos(yaw),y+.85*sin(yaw),z],yaw});
  } else {
    const length=id==="biped"?5:id==="wheel-leg"?18.48:id==="quad-load"?0:8.976;
    for(let x=-1;x<=length+1.001;x+=.5)route.push({ground:[x,0,0],yaw:0});
  }
  const lane=(side:number,z=0)=>route.map(({ground:[x,y,h],yaw}):Vec=>
    [x-side*sin(yaw),y+side*cos(yaw),h+z]);
  const left=lane(.54,.002),right=lane(-.54,.002);
  const lines:Entity["lines"]=[path(left,steel,false,"lane"),path(right,steel,false,"lane")];
  const points:Vec[]=[],ticks:Vec[]=[];
  for(let i=1;i<route.length;i++) {
    points.push(right[i-1],right[i],left[i-1],left[i-1],right[i],left[i]);
    if(id==="ramp" && i%5!==1)continue;
    const {ground:[x,y,z],yaw}=route[i];
    for(const side of [-1,1])for(const r of [.46,.54])ticks.push([x-side*r*sin(yaw),y+side*r*cos(yaw),z+.005]);
  }
  lines.push({type:2,points:ticks.map(xyz),color:steel,sceneRole:"lane"});
  const surface:Entity={lines,triangles:[{points:points.map(xyz),color:{...steel,a:.14},sceneRole:"lane"}]};
  const first=route[0].ground,last=route.at(-1)!.ground;
  const overview:Vec=[(first[0]+last[0])*.5,(first[1]+last[1])*.5,(first[2]+last[2])*.5+.21];
  const result={surface,overview,extent:Math.max(.98,hypot(last[0]-first[0],last[1]-first[1])*.51)};
  courses.set(id,result);
  return result;
}

export function gaitWorld(s:Signals,feet:Foot[],origin:Vec,selected:string,trail:Entity):SpatialWorld|undefined {
  if(s.frame_id!=="odom" || (s.demoCourse!=="level" && s.demoCourse!=="ramp"))return;
  const id=s.demoCourse==="ramp"?"ramp":s.payload_center_m?"quad-load":String(s.deviceType);
  if(!["ramp","quadruped","quad-load","wheel-leg","hexapod","biped"].includes(id))return;
  const {surface,extent,overview}=course(id);
  const arrows:Entity["arrows"]=[],lines:Entity["lines"]=[],spheres:Entity["spheres"]=[];
  const plan:Entity["lines"]=[];
  const yaw=vec(s.rpy)?.[2],body=vec(s.body);
  for(const foot of feet) {
    const {id,position,target,contact:on,force}=foot;
    if(!position)continue;
    const active=id===selected;
    if(target && (active || !on)) {
      const [x,y,z]=target;
      const r=.034;
      plan.push(path([[x-r,y,z+.005],[x,y-r,z+.005],[x+r,y,z+.005],[x,y+r,z+.005]],highlight,true,"goal"),
        path([position,up(target,.005)],{...highlight,a:.75},false,"goal"));
    }
    // This fixture explicitly specifies vertical force in N. Scalar readings
    // from other sources cannot establish the direction of a force vector.
    if(!on || force==null || !(force>0) || !body || yaw==null)continue;
    const side=Math.sign((position[1]-body[1])*cos(yaw)-(position[0]-body[0])*sin(yaw));
    const offset=side*(foot.radius || s.deviceType==="biped" ? .088 : .063);
    const end:Vec=[position[0]-offset*sin(yaw),position[1]+offset*cos(yaw),position[2]+.007];
    lines.push(path([up(position,.007),end],contact,false,"contact"));
    const h=Math.min(.38,force*.00128),head=Math.min(.031,h*.27);
    arrows.push({pose:pose(end,[0,-PI/2,0]),shaft_length:h-head,shaft_diameter:.009,head_length:head,
      head_diameter:.026,color:active?highlight:contact,sceneRole:active?"selected":"contact"});
  }
  const com=vec(s.center_of_mass),cop=vec(s.center_of_pressure),ground=number(s.groundZ);
  if(com && ground!=null) {
    const [x,y]=com,z=ground+.011;
    lines.push(path([com,[x,y,z]],accent,false,"measure"),
      {type:2,points:[[x-.033,y,z],[x+.033,y,z],[x,y-.033,z],[x,y+.033,z]].map(p=>xyz(p as Vec)),color:accent,sceneRole:"measure"});
  }
  if(cop)spheres.push(ball(up(cop,.013),.031,highlight,"goal"));
  return {center:origin,heading:yaw==null?undefined:90-yaw*180/PI,kind:"robot",distance:id==="biped"?2.06:id==="hexapod"?1.85:1.57,
    synthetic:true,extent,overview,layers:{environment:[surface],sensors:[{lines,arrows,spheres}],plan:[{lines:plan}],trail:[trail]}};
}

// A tread follows two straight runs and the two semicircular end caps. Its
// phase comes from the recorded shaft angle of the corresponding side.
export function crawlerBelt(front:Vec,rear:Vec,r:number,angle:number,marked:boolean) {
  const dx=front[0]-rear[0],dy=front[1]-rear[1],dz=front[2]-rear[2];
  const length=hypot(dx,dy,dz),pitch=-Math.atan2(dz,hypot(dx,dy)),yaw=Math.atan2(dy,dx);
  if(!length || r<=0 || r>=1)return [];
  const at=(x:number,z:number):Vec=>{
    const along=x*cos(pitch)+z*sin(pitch);
    return [rear[0]+along*cos(yaw),rear[1]+along*sin(yaw),rear[2]-x*sin(pitch)+z*cos(pitch)];
  };
  const span=2*length+2*PI*r;
  const cubes=[box(at(length/2,0),[length,.069,r*1.68],dark,[0,pitch,yaw])];
  for(let i=0;i<32;i++) {
    const u=((angle*r+i*span/32)%span+span)%span;
    const turn=u<length ? 0 : u<length+PI*r ? (u-length)/r :
      u<2*length+PI*r ? PI : (u-2*length)/r;
    const x=u<length ? u : u<length+PI*r ? length+r*sin(turn) :
      u<2*length+PI*r ? 2*length+PI*r-u : r*sin(turn);
    cubes.push(box(at(x,(r-.004)*cos(turn)),[span/35,.082,.012],marked?highlight:i%4===0?bright:steel,
      [0,pitch+turn,yaw],marked?"selected":"joint"));
  }
  return cubes;
}
