import type { SceneEntity as Entity } from "./parse";
import type { SpatialWorld } from "./spatial";
import type { Signals } from "../pro/types";
import { frame, list, number, readFeet, rows, supportHull, text, upperBody, vec, type Vec } from "../pro/robot/analysis.ts";
import { bodySite } from "../pro/robot/course.ts";
import { xyz, pose, up, steel, bright, dark, accent, contact, highlight, segment, ball, box, path } from "./robotWorldPrimitives.ts";
import { manipulator } from "./robotWorld.ts";
import { crawlerBelt, gaitWorld } from "./robotWorldGait.ts";

const rad=Math.PI/180;

export type DeviceSample={value:Signals;ns:number};
type Pick={id:string;center:Vec;radius:number};
export type DeviceShape={
  entity:Entity; picks:Pick[];
  origin?:Vec; rpy?:Vec;
  frame:string;
  rpm?:number;
  rotorPhase?:number[];
  mode:"robot"|"attitude"|"heading"|"road";
  world?:SpatialWorld;
};

// Rotor phase is illustrative. Integrate consecutive measured RPM values only.
// No extrapolation through a rewind, dropped measurements or a device change.
export class RotorMotion {
  private state=new Map<string,{ns:number;rpm:number;angle:number}>();
  clear(){this.state.clear();}
  at(ns:number,parts:Map<string,number>) {
    const result=new Map<string,number>();
    const previous=this.state;
    this.state=new Map();
    for(const [id,rpm] of parts) {
      const prior=previous.get(id), dt=prior?(ns-prior.ns)/1e9:-1;
      const angle=prior && dt>=0 && dt<=.5 ?
        (prior.angle + Math.PI*((prior.rpm+rpm)*dt/60)) % (2*Math.PI) : 0;
      result.set(id,angle);
      this.state.set(id,{ns,rpm,angle});
    }
    return result;
  }
}

function robot(now:DeviceSample,history:DeviceSample[],selected:string,separateTrails:boolean):DeviceShape|undefined {
  const s=now.value;
  const root=frame(s);
  if (!root || list(s.feet).length>64) return;
  const feet=readFeet(s);
  if (!feet.some(f=>f.position) || feet.length>64) return;
  const body=vec(s.body), angles=vec(s.rpy);
  const cubes=[],spheres=[],cylinders=[],lines=[];
  const triangles:Entity["triangles"]=[],texts:Entity["texts"]=[];
  const picks:Pick[]=[];
  const tracked=s.deviceType==="tracked";
  const biped=upperBody(s);
  const load=vec(s.payload_center_m);
  if (biped) {
    const {head, chest, arms} = biped;
    if (body && angles) cubes.push(box(body,[.148,.205,.105],dark,angles));
    if (body && chest) {
      cylinders.push(segment(body,chest,.126,steel));
      const rib:Vec = [body[0]*.24+chest[0]*.76, body[1]*.24+chest[1]*.76, body[2]*.24+chest[2]*.76];
      if (angles) {
        const chestSite=bodySite(rib,angles);
        cubes.push(box(rib,[.157,.25,.204],bright,angles),
          box(chestSite(0,0,.035),[.167,.26,.034],dark,angles,"joint"),
          box(chestSite(.086,0,.035),[.009,.093,.012],accent,angles,"box"));
      }
    }
    if (head) {
      if (chest) cylinders.push(segment(chest,head,.066,dark));
      spheres.push(ball(head,.174,bright));
      if (angles) {
        const face=bodySite(head,angles);
        cubes.push(box(face(.064,0,0),[.055,.143,.061],dark,angles,"joint"),
          box(face(.093,0,0),[.006,.092,.013],accent,angles,"box"));
      }
    }
    for (const {shoulder, elbow, wrist} of arms) {
      if (shoulder && chest) cylinders.push(segment(chest,shoulder,.068,steel));
      if (shoulder && elbow) cylinders.push(segment(shoulder,elbow,.073,bright));
      if (elbow && wrist) cylinders.push(segment(elbow,wrist,.057,steel));
      if (shoulder) spheres.push(ball(shoulder,.093,accent,"joint"));
      if (elbow) spheres.push(ball(elbow,.078,dark,"joint"));
      if (wrist) spheres.push(ball(wrist,.077,bright,"joint"));
    }
  } else if(body && angles) {
    const length=s.deviceType==="hexapod"?.75:.58;
    const at=bodySite(body,angles);
    cubes.push(box(body,[length,.265,.124],steel,angles),
      box(at(length*.5,0,0),[.056,.213,.079],dark,angles,"joint"));
    if(s.demoCourse) {
      cubes.push(box(at(0,0,.062),[length-.036,.235,.018],bright,angles),
        box(at(-length*.5,0,0),[.022,.193,.084],dark,angles,"joint"));
      for(const side of [-1,1]) {
        cubes.push(box(at(0,.131*side,.024),[length-.05,.014,.024],dark,angles,"joint"),
          box(at(length*.5+.03,.066*side,0),[.008,.039,.025],accent,angles,"box"));
      }
      if(!load) {
        for(let i=0;i<5;i++)cubes.push(box(at(-.17+.023*i,0,.072),[.011,.116,.005],dark,angles,"joint"));
        cubes.push(box(at(.128,0,.083),[.163,.16,.033],dark,angles,"joint"),
          box(at(.128,0,.101),[.132,.128,.009],bright,angles),
          box(at(.175,0,.107),[.013,.082,.005],accent,angles,"box"));
      }
    }
    if (load) {
      cubes.push(box(load,[.209,.163,.152],highlight,angles,"goal"), box(load,[.045,.166,.156],dark,angles,"joint"));
    }
  }
  const wheels=new Map<string,Vec>();
  const rotations=new Map(rows(s.feet).map(f=>[f.id,number(f.rotationRad)]));
  const traces=new Map<string,Vec[]>();
  for (const foot of feet) {
    if (!foot.position) continue;
    const {id,hip,knee,position,radius,contact:on}=foot;
    const marked=id===selected;
    const color=marked ? highlight : on ? contact : on===false ? accent : steel;
    const footRole=marked?"selected":on?"contact":"foot";
    const jointRole=marked?"selected":"joint";
    const isWheel=radius!=null && radius>0 && radius<1;
    const end=isWheel?up(position,radius):position;
    if(hip && knee && !tracked) {
      const legRole=marked?"selected":"robot";
      cylinders.push(segment(hip,knee,biped ? .085 : .052,marked?highlight:bright,legRole),
        segment(knee,end,biped ? .071 : .033,marked?highlight:steel,legRole));
      spheres.push(ball(hip,biped ? .1 : .072,dark,jointRole),ball(knee,biped ? .097 : .066,steel,jointRole));
      if (biped) cubes.push(box(up(end,.025),[.179,.091,.05],color,undefined,footRole));
    }
    if(isWheel && angles) {
      wheels.set(id,end);
      const offset=(d:number):Vec=>[end[0]-d*Math.sin(angles[2]),end[1]+d*Math.cos(angles[2]),end[2]];
      cylinders.push(segment(offset(-.0375),offset(.0375),radius*2,dark,"joint"));
      cylinders.push(segment(offset(-.041),offset(.041),radius*1.3,color,footRole));
      const angle=rotations.get(id);
      if(angle!=null)for(const sign of [-1,1])for(const turn of [angle,angle+Math.PI/2])
        cubes.push(box(offset(.043*sign),[radius*1.15,.005,.014],bright,[0,turn,angles[2]],"robot"));
      if(tracked && hip)cylinders.push(segment(hip,end,.065,steel));
    }
    spheres.push(ball(position,marked?.072:.046,color,footRole));
    picks.push({id,center:end,radius:isWheel?radius:.045});
    const label=up(end,isWheel?radius+.05:.076);
    if (biped && body) {
      const side=end[1]>body[1]?1:-1;
      label[0]+=.139*side;
      label[1]+=.042*side;
      label[2]=end[2]+.044;
    } else if ((s.deviceType==="quadruped" || s.deviceType==="hexapod") && body && hip && angles && !isWheel) {
      // At the default oblique view, lifting a footprint label projects it
      // onto the near toe or behind the torso. Fan labels out along the
      // measured body axis. Hip offsets stay stable during the swing phase.
      const forward=[Math.cos(angles[2]),Math.sin(angles[2])];
      const reach=(hip[0]-body[0])*forward[0]+(hip[1]-body[1])*forward[1];
      for(let i=0;i<2;i++) label[i]+=.72*reach*forward[i]+(Math.abs(reach)<.1?.92:-.08)*(hip[i]-body[i]);
      label[2]=end[2]+.005;
    } else if(body)for(let i=0;i<2;i++)label[i]+=.26*(end[i]-body[i]);
    texts.push({pose:pose(label),font_size:marked?15:13,text:id,color,sceneRole:marked?"selected":"label"});
    traces.set(id,[position]);
    if(on) {
      const ring=Array.from({length:24},(_,j):Vec=>[position[0]+.046*Math.cos(j*Math.PI/12),
        position[1]+.046*Math.sin(j*Math.PI/12),position[2]+.005]);
      lines.push(path(ring,color,true,footRole));
    }
  }
  if(tracked) for(const side of ["L","R"]){
    const front=wheels.get("F"+side), rear=wheels.get("R"+side);
    if(!front || !rear) continue;
    const angle=rotations.get("F"+side);
    const radius=feet.find(f=>f.id==="F"+side)?.radius;
    if(angle!=null && radius!=null) {
      cubes.push(...crawlerBelt(front,rear,radius,angle,selected==="F"+side || selected==="R"+side));
      continue;
    }
    const [dx,dy]=[front[0]-rear[0],front[1]-rear[1]];
    cubes.push(box([(rear[0]+front[0])/2,(rear[1]+front[1])/2,(rear[2]+front[2])/2],
      [Math.hypot(dx,dy),.069,.146],dark,[0,0,Math.atan2(dy,dx)]));
  }
  const hull=supportHull(feet);
  const edge=hull.map(p=>up(p,.003));
  if(edge.length>=2) lines.push(path(edge,contact,edge.length>2,"support"));
  if(edge.length>=3){
    const points=[];
    for(let i=2;i<edge.length;i++)points.push(xyz(edge[0]),xyz(edge[i-1]),xyz(edge[i]));
    triangles.push({points,color:{...contact,a:.22},sceneRole:"support"});
  }
  // History is newest first. Stop each trace at its first gap, even if the
  // identifier is reused later. Body-relative samples have no world trail.
  const trail:NonNullable<Entity["lines"]>=[];
  if(root!=="body") {
    let last=now.ns;
    const pending=new Map(traces);
    for(const h of history){
      if(!pending.size || h.ns>=last || last-h.ns>200e6 || now.ns-h.ns>1.25e9 ||
         frame(h.value)!==root || h.value.deviceType!==s.deviceType)break;
      const older=new Map(readFeet(h.value).map(f=>[f.id,f.position]));
      for(const [id,points] of pending) {
        const pos=older.get(id);
        if(pos)points.push(pos);
        else pending.delete(id);
      }
      last=h.ns;
    }
    for(const [id,points] of traces)if(points.length>=2)
      trail.push(path(points.map(p=>up(p,.007)),id===selected?highlight:accent,false,id===selected?"selected":"path"));
  }
  const ground=number(s.groundZ);
  const origin=body && ground!=null?up(body,(ground+(biped?.head?.[2]??body[2]))*.5-body[2]):body;
  const world=origin && gaitWorld(s,feet,origin,selected,{lines:trail});
  if(!world || !separateTrails) {
    lines.push(...trail);
    if(world)delete world.layers.trail;
  }
  return {entity:{sceneRole:"robot",deviceType:text(s.deviceType),cubes,spheres,cylinders,lines,triangles,texts},
    picks,origin,frame:root,mode:"robot",world,rpm:feet.find(f=>f.id===selected)?.rpm};
}

function attitude(now:DeviceSample,selected:string,motion:RotorMotion):DeviceShape|undefined {
  const s=now.value;
  const marine=s.deviceType==="usv" || s.deviceType==="harbor-ais";
  const plane=s.deviceType==="fixed-wing";
  const yaw=number(s.heading_deg), pitch=number(s.pitch_deg), roll=number(s.roll_deg);
  if(yaw==null || !marine && (pitch==null || roll==null))return;
  // Local east/north/up viewer. Native forward/left/up geometry is rotated
  // from the navigation heading (clockwise from north). A boat with heading
  // only is drawn in the horizontal plane and explicitly labelled as such.
  const planar=roll==null || pitch==null;
  const rpy:Vec=planar?[0,0,(90-yaw)*rad]:[roll*rad,-pitch*rad,(90-yaw)*rad];
  const cubes=[],spheres=[],cylinders=[],lines=[];
  const texts:Entity["texts"]=[];
  const motorRows=rows(s.motors).slice(0,8);
  const parts: {id:string;rpm:number;position:Vec;radius:number;horizontal:boolean}[]=[];
  const add=(id:string,rpm:unknown,position:Vec,radius:number,horizontal:boolean)=>{
    const speed=number(rpm);
    if(speed!=null)parts.push({id,rpm:speed,position,radius,horizontal});
  };
  if(marine){
    const dual=s.drive==="differential";
    const mounts=dual?[.208,-.208]:[0];
    for(const y of mounts){
      const width=dual?.122:.35;
      cubes.push(box([-.05,y,.14],[.88,width,.15],steel));
      spheres.push({pose:pose([.39,y,.14]),size:xyz([.32,width,.15]),color:bright});
      const key=dual?y>0?"P":"S":"M";
      add(key,dual?y>0?s.port_rpm:s.starboard_rpm:s.shaft_rpm,[-.522,y,.068],.062,false);
      cylinders.push(segment([-.49,y,.068],[-.522,y,.068],.03,dark));
    }
    cubes.push(box([0,0,.231],[.56,dual?.51:.31,.052],bright),box([.064,0,.31],[.22,.21,.11],dark),
      box([.064,0,.38],[.25,.23,.032],accent));
    const rudder=number(s.rudder_deg);
    if(rudder!=null){
      const a=rudder*rad;
      cylinders.push(segment([-.49,0,.14],[-.568,0,.14],.023,steel));
      cubes.push(box([-.568-.085*Math.cos(a),-.085*Math.sin(a),.088],[.17,.019,.129],highlight,[0,0,a]));
      texts.push({pose:pose([-.66,0,.219]),font_size:12,text:rudder.toFixed(1)+"°",color:highlight});
    }
  } else if(plane) {
    spheres.push({pose:pose([0,0,.264]),size:xyz([1.002,.147,.162]),color:bright});
    cubes.push(box([.046,0,.261],[.21,1.24,.04],steel),box([-.405,0,.27],[.124,.452,.025],accent),
      box([-.4,0,.331],[.111,.022,.157],dark));
    if(motorRows.length===1){
      add(motorRows[0].id,motorRows[0].rpm,[.522,0,.264],.18,false);
      cylinders.push(segment([.463,0,.264],[.53,0,.264],.048,dark));
    }
  } else {
    cubes.push(box([0,0,.221],[.29,.17,.091],steel),box([.142,0,.218],[.06,.133,.061],accent));
    for(const [i,m] of motorRows.entries()){
      const hub=vec(m.position) ?? (motorRows.length===4?[i<2?.236:-.236,i%2?-.236:.236,.244] as Vec:undefined);
      if(!hub)continue;
      cylinders.push(segment([0,0,.22],hub,.032,dark));
      cylinders.push(segment(up(hub,-.03),up(hub,.043),.068,bright));
      add(m.id,m.rpm,up(hub,.042),.157,true);
    }
  }
  const angles=motion.at(now.ns,new Map(parts.map(p=>[p.id,p.rpm])));
  const picks:Pick[]=[];
  for(const p of parts){
    const color=p.id===selected?highlight:accent;
    const role=p.id===selected?"selected":"joint";
    const theta=angles.get(p.id)!;
    const rot:Vec=p.horizontal?[0,0,theta]:[theta,0,0];
    const size:Vec=p.horizontal?[p.radius*2,.022,.013]:[.014,p.radius*2,.022];
    cubes.push(box(p.position,size,color,rot,role));
    const disc=Array.from({length:48},(_,i):Vec=>{
      const a=p.radius*Math.cos(i*Math.PI/24),b=p.radius*Math.sin(i*Math.PI/24);
      return [p.position[0]+(p.horizontal?a:0),p.position[1]+b,p.position[2]+(p.horizontal?0:a)];
    });
    lines.push(path(disc,color,true,role));
    // Keep labels static during playback. Numeric RPM is shown for the
    // selected motor outside the canvas, avoiding per-frame atlas uploads.
    const label=up(p.position,p.horizontal?.053:p.radius+.048);
    if(p.horizontal){label[0]*=1.63;label[1]*=1.63;}
    else if(marine)label[1]+=.15*Math.sign(label[1]||1);
    else label[0]+=.13;
    texts.push({pose:pose(label),font_size:13,text:p.id,color,sceneRole:p.id===selected?"selected":"label"});
    picks.push({id:p.id,center:p.position,radius:p.radius*.68});
  }
  // Rotate the schematic around the body centre. Never interpret its offset
  // above the ground as measured altitude or a georeferenced pose.
  const z=marine?.187:plane?.264:.221;
  const entity:Entity={frame_id:"device",sceneRole:marine?"vessel":"drone",deviceType:text(s.deviceType),
    cubes,spheres,cylinders,lines,texts};
  return {entity,picks,rpy,rotorPhase:parts.map(p=>angles.get(p.id)!),origin:[0,0,z],frame:"ENU",mode:planar?"heading":"attitude",
    rpm:parts.find(p=>p.id===selected)?.rpm};
}

export function deviceShape(now:DeviceSample,history:DeviceSample[],selected:string,motion:RotorMotion,separateTrails=false) {
  if(now.value.deviceType==="bimanual" || now.value.deviceType==="mobile-pick")
    return manipulator(now,history,selected);
  if(["quad-flight","fixed-wing","usv","harbor-ais"].includes(text(now.value.deviceType)??""))
    return attitude(now,selected,motion);
  return robot(now,history,selected,separateTrails);
}
