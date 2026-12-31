/** Synthetic fixture for the JSON, 3D and time-series paths. All derived
 * signals use the same rear-axle trajectory, even when a reader seeks back. */
import type {DrivingState, Point} from "../driving/types.ts";
import type {DrivingDemo} from "./projects.ts";
import {carWheelbase, tmBound, tmSm} from "./model.ts";
import {wheelRadius} from "../scene/roadWorldSamples.ts";
import type {TelemetrySource} from "./source.ts";
import {labels} from "./labels.ts";

type Pose = Point & {yaw:number};
type Parking = "apa" | "havp";
const radius=4.8;
const half=carWheelbase/2;
const bayX=6, bayY=-6;
const arc=radius*Math.PI/2;
const distance=arc+half-bayY-radius;
const reverseStart=13.3, straighten=23.5, alignStart=24.8;
const bay=(i:number)=>({id:"B"+(i+21),x:i*3,y:bayY,available:i===2||i===4});
const bays=Array.from({length:6},(_,i)=>bay(i));

function move({x,y,yaw}:Pose,dx:number,dy:number):Point {
  const c=Math.cos(yaw), s=Math.sin(yaw);
  return {x:x+c*dx-s*dy,y:y+s*dx+c*dy};
}
function body(p:Pose):Pose {return {...move(p,half,0),yaw:p.yaw};}
function corners(p:Pose,length:number,width:number) {
  return [move(p,length/2,width/2),move(p,length/2,-width/2),
    move(p,-length/2,-width/2),move(p,-length/2,width/2)];
}
function control(mode:string):DrivingState {
  const owner=mode==="MANUAL"?"HUMAN":"SYSTEM";
  return {control_mode:mode,lateral:owner,longitudinal:owner,takeover_request:false};
}

// Reverse along a circular arc, then straighten the wheels to center in B23.
function reverse(s:number):Pose {
  const yaw=Math.min(s,arc)/radius;
  return {x:bayX+radius*(1-Math.sin(yaw)),y:radius*(Math.cos(yaw)-1)-Math.max(0,s-arc),yaw};
}
function approach(id:Parking,t:number) {
  return (id==="apa"?14:33)*(1-tmSm(t,id==="apa"?0:2,10));
}
function progress(id:Parking,t:number) {
  const curved=arc/distance;
  const turn=id==="apa" ? .42*tmSm(t,reverseStart,17)+(curved-.42)*tmSm(t,20,straighten)
    : curved*tmSm(t,reverseStart,straighten);
  return turn+(1-curved)*tmSm(t,alignStart,27);
}
// Set the steering while stationary, hold the angle through the pedestrian
// pause, then unwind before backing straight into the bay. At zero speed
// yaw rate alone cannot tell us whether the driver has turned the wheel.
function parkingSteer(t:number) {
  return -Math.atan(carWheelbase/radius)*(tmSm(t,12,reverseStart)-tmSm(t,straighten,alignStart));
}
function parkingPose(id:Parking,t:number) {
  const s=distance*progress(id,t);
  const p=reverse(s);
  return {...p,x:p.x-approach(id,t),s};
}

const occupied=bays.filter(slot=>!slot.available);
const edges=occupied.flatMap(slot=>{
  const points=corners({...slot,yaw:Math.PI/2},4.26,1.77);
  return points.map((p,i)=>[p,points[(i+1)%4]]);
});
function uss(ego:Pose,obstacle?:Point) {
  // Intersect a ray with parked cars and the curb. Report distances measured
  // from the ego body rather than the center. Four metres is sensor saturation.
  const segments=[...edges,[{x:-3,y:-8.8},{x:18,y:-8.8}]];
  if(obstacle)segments.push([{...obstacle,x:obstacle.x-.28},{...obstacle,x:obstacle.x+.28}]);
  return Array.from({length:8},(_,i)=>{
    const angle=i*Math.PI/4;
    const dx=Math.cos(ego.yaw-angle),dy=Math.sin(ego.yaw-angle);
    const offset=Math.min(2.22/Math.abs(Math.cos(angle)),.89/Math.abs(Math.sin(angle)));
    let nearest=4;
    for(const [a,b] of segments) {
      const sx=b.x-a.x,sy=b.y-a.y,det=dx*sy-dy*sx;
      if(Math.abs(det)<1e-8)continue;
      const x=a.x-ego.x,y=a.y-ego.y;
      const t=(x*sy-y*sx)/det,u=(x*dy-y*dx)/det;
      if(t>=offset && u>=0 && u<=1)nearest=Math.min(nearest,t-offset);
    }
    return nearest;
  });
}
const line=(p:Point)=>[p.x,p.y,.08];
const target=(p:Point,yaw=0)=>({position_m:[p.x,p.y,0],yaw_rad:yaw,station_m:p.x});
const parkingPlan=Array.from({length:33},(_,i)=>body(reverse(distance*i/32)));
// The saved approach is visible as soon as HAVP has localized. APA only
// publishes a reversing path once a parking space has actually been selected.
const memoryPlan=Array.from({length:23},(_,i)=>body(parkingPose("havp",2+i*8/22)));

function parking(id:Parking,t:number) {
  const apa=id==="apa";
  const p=parkingPose(id,t), center=body(p);
  const rel=(pt:Point)=>move({x:0,y:0,yaw:-p.yaw},pt.x-center.x,pt.y-center.y);
  const blocker=apa && t>=16 && t<19 ? move(body(reverse(.42*distance)),-3.36,(t-17.5)*1.6):undefined;
  const paused=apa && t>=17 && t<19;
  const finish=t>=27, reversing=t>=12 && !finish;
  const phase=finish?"COMPLETED":paused?"PAUSED":apa && t>=19 && t<20?"REPLANNING":
    reversing?"PARKING_IN":t>=11?"WAIT_CONFIRM":t>=10?"PLANNING":t>=9?"SLOT_SELECTED":
    t>=8?"SLOT_FOUND":apa?"SEARCHING":t<2?"LOCALIZING":"CRUISING";
  const active=apa?t>=12:t>=2;
  const enabled=active&&!finish;
  const fn=apa?"APA":"HAVP";
  const planned=t>=10?parkingPlan:!apa && t>=2?memoryPlan:undefined;
  const state:DrivingState={
    ...control(enabled?"AUTONOMOUS":"MANUAL"),
    phase,gear:finish?"P":reversing?"R":"D",
    ...(enabled && {active_function:fn}),
    functions:{APA:apa?(enabled?"ACTIVE":"STANDBY"):"OFF",HAVP:apa?"OFF":enabled?"ACTIVE":"STANDBY",
      PDC:finish?"READY":"ACTIVE",AVM:finish?"READY":"ACTIVE",RPA:"STANDBY",RCTA:blocker?"ACTIVE":"READY"},
    ...(paused && {reason:"OBSTACLE"}),
    ...(t>=9 && {target_slot_id:"B23",parking_type:"VERTICAL",maneuvers:reversing||finish?1:0,
      progress:100*progress(id,t),remaining_distance:distance-p.s}),
    scene:{
      slots:bays.map(slot=>({id:slot.id,available:slot.available,
        corners:corners({...slot,yaw:Math.PI/2},5.6,3).map(rel)})),
      obstacles:[...occupied.map(rel),...(blocker?[rel(blocker)]:[])],
      actual:[...Array.from({length:Math.ceil(t)},(_,i)=>rel(body(parkingPose(id,i)))),rel(center)],
      uss:uss(center,blocker),
      ...(planned && {planned:planned.map(rel)}),
      ...(reversing && {prediction:corners(body(parkingPose(id,Math.min(t+1.5,paused?t:27))),4.44,1.78).map(rel)}),
    },
  };
  const motion={
    parking_bays:bays, targets:occupied.map(slot=>target(slot,Math.PI/2)),
    planned_m:planned?.map(line)??[],
    ...(state.target_slot_id && {target_slot_id:state.target_slot_id}),
    ...(blocker && {pedestrian_m:[blocker.x,blocker.y,0]}),
  };
  return {state,motion};
}

// Integrate a trapezoidal velocity profile exactly. Stops do not drift.
function ramp(t:number,start:number,end:number) {
  const u=tmBound((t-start)/(end-start));
  return .5*(end-start)*u*u+Math.max(0,t-end);
}
// A small in-lane correction. Derive heading from the same trajectory so
// wheel, vehicle and planned route agree even when longitudinal speed varies.
function correction(x:number,center:number,width:number,offset:number) {
  const u=tmBound(.5+(x-center)/width),k=u*(1-u);
  const y=64*offset*k**3;
  const slope=192*offset*k*k*(1-2*u)/width;
  return {x,y,yaw:Math.atan(slope)};
}
function roadPose(id:Exclude<DrivingDemo,Parking>,t:number) {
  if(id==="urban-noa")return correction(10*(t-ramp(t,12,14)+ramp(t,18,23)),157,40,.45);
  if(id==="takeover")return correction(17*t-7*ramp(t,19,23),17*16,51,.64);
  const u=tmBound((t-8)/5);
  // Quintic lane change with zero curvature at both lane centers.
  return {x:25*t,y:3.6*u**3*(10-15*u+6*u*u),yaw:Math.atan(3.6*30*u*u*(1-u)**2/125)};
}
function road(id:Exclude<DrivingDemo,Parking>,t:number) {
  const urban=id==="urban-noa", takeover=id==="takeover";
  const override=takeover&&t>=16;
  const request=takeover&&t>=13&&t<16;
  const intervention=urban&&t>=12&&t<14;
  const changing=id==="highway-noa"&&t>=8&&t<13;
  const functionName=urban?"CNOA":"HNOA";
  const assisted=t>=3&&!override;
  const mode=assisted?"ACTIVE":"STANDBY";
  const phase=override?"TAKEOVER":changing?"LANE_CHANGE":urban&&t>=14&&t<18?"PAUSED":
    assisted?"CRUISING":"STANDBY";
  const state:DrivingState={
    ...control(assisted?"ASSISTED":"MANUAL"),gear:"D",phase,
    ...(assisted && {active_function:functionName}),
    functions:{[functionName]:mode,NOA:mode,ACC:mode,LCC:request?"LIMITED":mode,ALC:changing?"ACTIVE":"READY",
      FCW:urban && t>=11 && t<14?"ACTIVE":"READY", AEB:intervention?"ACTIVE":"READY",BSD:"READY"},
    takeover_request:request,
    ...(request && {reason:"LANE_MARKINGS"}),
    ...(override && t<17 && {event:"STEERING_OVERRIDE",reason:"DRIVER"}),
    ...(takeover && t>=19 && t<20 && {event:"BRAKE_OVERRIDE",reason:"DRIVER"}),
    ...(urban && t>=12 && t<18 && {reason:"OBSTACLE"}),
  };
  const p=roadPose(id,t);
  return {state,motion:{
    targets:urban?[target({x:10*t+42,y:-3.6})]:[
      target({x:p.x+25,y:0}),
      target({x:p.x+9,y:-3.6}),target({x:p.x-14,y:3.6}),target({x:p.x+37,y:3.6})],
    planned_m:assisted?Array.from({length:25},(_,i)=>line(body(roadPose(id,t+i*.1)))):[],
    ...(urban && {crosswalk_m:137,aeb_active:intervention}),
    ...(urban && t>=11 && t<20 && {pedestrian_m:[137,1.3*(t-15),0]}),
    ...(takeover && {marking_gap_m:[220,282]}),
  }};
}

export async function openDriving(ds:TelemetrySource,id:DrivingDemo,signal:AbortSignal) {
  const parkingDemo=id==="apa" || id==="havp";
  const pose=(t:number)=>parkingDemo?parkingPose(id,t):roadPose(id,t);
  const speed=(t:number)=>{
    const before=pose(t-.005),after=pose(t+.005);
    return Math.hypot(after.x-before.x,after.y-before.y)*100*(parkingDemo && t>=12?-1:1);
  };
  let start=performance.now(), travel=0;
  for(let tick=0;tick<=600;tick++){
    if(performance.now()-start>=7){
      await new Promise<void>(resolve=>setTimeout(resolve,0));
      start=performance.now();
    }
    signal.throwIfAborted();
    const time=tick*50_000_000;
    const t=tick/20;
    const {state,motion}=parkingDemo?parking(id,t):road(id,t);
    const p=pose(t),v=speed(t),acc=(Math.abs(speed(t+.05))-Math.abs(speed(t-.05)))*10;
    if(tick)travel+=speed(t-.025)/20;
    const yawRate=(pose(t+.005).yaw-pose(t-.005).yaw)*100;
    const steer=parkingDemo?parkingSteer(t):Math.abs(v)<.005?0:Math.atan(carWheelbase*yawRate/v);
    const frame={
      ...motion,deviceType:id,synthetic:true,frame_id:"odom",
      position_m:[p.x,p.y,0],yaw_rad:p.yaw,station_m:p.x,
      speed_mps:v,tire_rad:steer,wheel_rad:Array(4).fill(travel/wheelRadius),
      brake_pct:tmBound(-acc*15,0,100),turn:state.phase==="LANE_CHANGE"?"L":"-",
    };
    if(!ds.ingestJson("/"+id+"/state","traxis.pro."+id,time,frame) ||
      !(tick%2 || ds.ingestJson("/vehicle/adas","traxis.demo.DrivingState",time,state)) ||
      !ds.ingestJson("/vehicle/state","traxis.demo.VehicleState",time,{
        speed_kph:Math.abs(v)*3.6,tire_angle_rad:steer,steering_deg:steer*14.8*180/Math.PI,throttle_pct:tmBound(acc*25,0,100),
        brake_pct:frame.brake_pct,accel_mps2:acc,gear:state.gear,turn:frame.turn,
      }))throw new Error(labels().timeOrderError);
  }
  ds.finish();
  return ds;
}
