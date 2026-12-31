/** Geometry for the synthetic signal demos. The world layers use absolute
 * metres. The body and pick points stay in the moving device's local frame. */
import type { DeviceSample, DeviceShape } from "./device.ts";
import type { SceneEntity as Entity } from "./parse.ts";
import type { SpatialWorld } from "./spatial.ts";
import { list, number, obj, vec, type Vec } from "../pro/robot/analysis.ts";
import {
  accent, ball, box, bright, dark, highlight, path, pose, segment, steel, up, xyz, type Color,
} from "./robotWorldPrimitives.ts";
import { axleSpacing, commandedPath, laneWidth, roadPoint, wheelRadius } from "./roadWorldSamples.ts";
import { bikeRadius, bikeWheelbase, tmD } from "../telemetry/model.ts";
import { isDrivingDemo } from "../telemetry/projects.ts";
import { drivingWorld } from "./drivingWorld.ts";
import { motorcycle } from "./motorcycle.ts";
import { forceShape, omniShape } from "./roadWorldRobot.ts";

const warning = {r:1,g:.18,b:.12,a:1};
const led = {r:.95,g:.98,b:1,a:1};
const origin: Vec = [0,0,.72];
const half = axleSpacing/2;
const bumper = half+.87;
const trackHalfWidth = .847;
const wheels = ["FL","FR","RL","RR"];

function transform([x,y,z]:Vec, yaw:number) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return (dx:number,dy:number,dz:number): Vec => [x+dx*c-dy*s,y+dx*s+dy*c,z+dz];
}

/** Fixed geometry is shared across frames. Use one indexed ribbon per surface
 * instead of hundreds of per-frame boxes. Markings stay aligned through bends. */
let street: Entity[] | undefined;
function environment() {
  if (street) return street;
  const triangles: NonNullable<Entity["triangles"]> = [], cubes = [], cylinders = [];
  function strip(offset:number,width:number,z:number,color:Color,dashed=false) {
    const points = [], indices = [];
    for (let s=-42;s<=330;s+=3) {
      // Each dash ends every nine metres. Do not emit vertices within its gap.
      if (dashed && ((s+42)%9===3 || s===-42)) continue;
      const i = points.length;
      points.push(xyz(roadPoint(s,offset-width/2,z)),xyz(roadPoint(s,offset+width/2,z)));
      if (i && (!dashed || (s+42)%9<3)) indices.push(i-2,i,i+1,i-2,i+1,i-1);
    }
    triangles.push({points,indices,color,sceneRole:width<.2?"lane":undefined});
  }
  strip(0,11.8,.005,{...steel,a:.2});
  for (const side of [-1,1]) {
    strip(side*laneWidth*.5,.13,.021,led,true);
    strip(side*laneWidth*1.5,.13,.021,led);
    strip(side*6.5,1.3,.06,{...steel,a:.41});
    for (let s=-24;s<=312;s+=12) {
      const p = roadPoint(s,side*5.78,.045);
      cylinders.push(segment(p,up(p,.88),.082,steel));
      cubes.push(box(up(p,.74),[.11,.11,.15],highlight));
      if (s%36===0) {
        const post = roadPoint(s,side*6.75,.06), top = up(post,4.8);
        const lamp = roadPoint(s,side*5.65,5.2);
        cylinders.push(segment(post,top,.11,dark),segment(top,lamp,.09,dark));
        cubes.push(box(lamp,[.32,.7,.13],bright));
      }
    }
  }
  street = [{id:"road",triangles,cubes,cylinders}];
  return street;
}

function car(now:DeviceSample, selected:string, spin:number[], tire:number) {
  const data = now.value;
  const braking = Number(data.brake_pct)>2;
  const open = data.door_open===true;
  const cubes = [
    box([0,0,.42],[4.25,1.53,.36],dark),
    box([0,0,.7],[2*bumper,1.78,.43],accent,undefined,"ego"),
    box([-.17,0,1.11],[1.84,1.54,.52],dark),
    box([-.19,0,1.39],[1.86,1.57,.066],bright),
    box([0,0,1.43],[1.28,1.22,.017],dark),
    box([1,0,1.13],[.82,1.55,.095],dark,[0,.62,0]),
    box([-1.37,0,1.12],[.83,1.55,.09],dark,[0,-.61,0]),
    box([bumper,0,.52],[.045,1.24,.23],dark),
    box([-bumper,0,.58],[.04,.51,.16],bright),
    box([-bumper,0,.83],[.04,1.7,.042],braking?warning:dark),
  ];
  const cylinders = [], picks: DeviceShape["picks"] = [];
  for (const side of [1,-1]) {
    const blink = data.turn===(side===1?"L":"R") && Math.floor(now.ns/400e6)%2===0;
    cubes.push(box([bumper,.62*side,.79],[.05,.48,.1],blink?highlight:led),
      box([-bumper,.62*side,.77],[.04,.46,.135],blink?highlight:braking?warning:{...warning,r:.58}),
      box([-.34,.78*side,1.15],[.085,.085,.5],bright),
      box([.93,side*.97,1.03],[.22,.26,.1],steel),
      box([0,side*.855,.36],[1.94,.092,.13],dark));
    if (open && side===1) {
      const hinge = transform([.99,.89,.72],-.92);
      cubes.push(box(hinge(-.62,0,0),[1.24,.078,.51],accent,[0,0,-.92],"ego"),
        box(hinge(-.62,0,.45),[1.18,.06,.42],dark,[0,0,-.92]));
    }
  }
  for (const [i,id] of wheels.entries()) {
    const side = i%2 ? -1 : 1;
    const center:Vec = [i<2?half:-half,side*trackHalfWidth,wheelRadius];
    const local = transform(center,i<2?tire:0);
    cylinders.push(segment(local(0,-.122,0),local(0,.122,0),2*wheelRadius,dark),
      segment(local(0,.122*side,0),local(0,.133*side,0),.445,id===selected?highlight:steel,id===selected?"selected":"joint"));
    for (let j=0;j<5;j++) {
      const a = spin[i]+2*Math.PI*j/5;
      cylinders.push(segment(local(0,.14*side,0),local(.207*Math.cos(a),.14*side,-.207*Math.sin(a)),.033,led));
    }
    picks.push({id,center,radius:wheelRadius});
  }
  // Energy-flow arrows reverse with the motor's published power, including regen.
  const power = number(data.power_kw);
  const arrows = [], texts = [];
  if (data.deviceType==="regen" && power!=null) {
    const length = Math.min(1.7,.28+Math.abs(power)*.04);
    if (Math.abs(power)>.1) for (const side of [1,-1]) {
      arrows.push({pose:pose([-Math.sign(power)*length/2,side*1.16,.47],[0,0,power<0?Math.PI:0]),
        shaft_length:length-.2,shaft_diameter:.064,head_diameter:.19,head_length:.2,
        color:power<0?accent:highlight});
    }
    texts.push({pose:pose([0,0,1.78]),text:power.toFixed(1)+" kW",font_size:13,color:bright});
  }
  if (data.deviceType==="can") {
    const speed = number(data.can_speed_kph);
    const pressure = number(list(data.can_pressure_kpa)[wheels.indexOf(selected)]);
    const text = pressure!=null ? "0x322  "+selected+"  "+pressure.toFixed(1)+" kPa"
      : speed!=null ? "0x180  "+speed.toFixed(2)+" km/h" : "";
    if (text) texts.push({pose:pose([0,0,1.78]),text,font_size:13,color:bright});
  }
  const entity: Entity = {id:"ego",cubes,cylinders,arrows,texts};
  return {entity,picks};
}

function traffic(now:DeviceSample, station:number, nose:Vec, yaw:number) {
  const targets:Entity[] = [], dots = [];
  const braking = now.value.aeb_active===true;
  const sensor = transform(nose,yaw);
  const lines = [];
  for (const radius of [10,20,30]) {
    const arc = Array.from({length:33},(_,i)=>{
      const angle = (i-16)*Math.PI/96;
      return sensor(radius*Math.cos(angle),radius*Math.sin(angle),.1);
    });
    if (radius===30) {
      arc.unshift(sensor(0,0,.1));
      arc.push(sensor(0,0,.1));
    }
    lines.push(path(arc,{...(braking?warning:accent),a:.75},false,braking?"alert":"measure"));
  }
  for (const [i,raw] of list(now.value.targets).slice(0,4).entries()) {
    const row = obj(raw), p = vec(row.position_m), a = number(row.yaw_rad), s = number(row.station_m);
    if (!p || a==null || s==null || s-station < -36 || s-station>65) continue;
    const local = transform(p,a);
    const alert = i===0 && braking && !now.value.pedestrian_m;
    const angle:Vec = [0,0,a];
    const cubes = [
      box(local(0,0,.61),[4.26,1.77,.64],alert?warning:steel,angle,alert?"alert":"vehicle"),
      box(local(-.13,0,1.15),[2.14,1.51,.49],dark,angle),
      box(local(-.13,0,1.4),[2.16,1.55,.053],bright,angle),
      box(local(1.12,0,1.14),[.72,1.51,.067],dark,[0,.72,a]),
    ];
    const cylinders = [];
    for (const side of [1,-1]) {
      cubes.push(box(local(-2.14,side*.61,.78),[.06,.51,.12],warning,angle),
        box(local(2.14,side*.61,.78),[.06,.51,.12],led,angle));
      for (const x of [-1.32,1.32]) cylinders.push(segment(local(x,.72*side,.33),local(x,.93*side,.33),.66,dark));
    }
    const bounds = (z:number)=>[local(-2.24,-.99,z),local(2.24,-.99,z),local(2.24,.99,z),local(-2.24,.99,z)];
    const lower = bounds(.05), upper = bounds(1.55);
    const color = alert?warning:{...accent,a:.67};
    const edges = [path(lower,color,true),path(upper,color,true),...lower.map((v,j)=>path([v,upper[j]],color))];
    const rear = local(-2.2,0,0), x = rear[0]-nose[0], y = rear[1]-nose[1];
    const range = Math.hypot(x,y);
    const visible = range<=30 && x*Math.cos(yaw)+y*Math.sin(yaw)>=range*Math.cos(Math.PI/6);
    const texts: Entity["texts"] = [];
    if (visible) {
      // Sparse synthetic scan returns on the target's rear face, never presented
      // as an incoming lidar channel.
      for (let j=-5;j<=5;j++) for (let k=0;k<3;k++) {
        dots.push(ball(local(-2.19,.164*j,.36+.28*k),.062,alert?highlight:accent,"point"));
      }
      if (i===0) texts.push({pose:pose(local(0,0,2.1)),text:(alert?"AEB  ":"")+range.toFixed(1)+" m",
        font_size:13,color,sceneRole:alert?"alert":"label"});
    }
    targets.push({id:"vehicle-"+i,cubes,cylinders,lines:edges,texts});
  }
  return {targets,sensors:[{id:"front-scan",lines,spheres:dots}]};
}

export function roadShape(now:DeviceSample, history:DeviceSample[], selected:string):DeviceShape|undefined {
  const d = now.value;
  if (d.synthetic!==true) return;
  if (d.deviceType==="force" && d.frame_id==="base_link") return forceShape(now,history,selected);
  const p = vec(d.position_m), yaw = number(d.yaw_rad);
  const bike = d.deviceType==="motorcycle";
  const spin = list(d.wheel_rad);
  if (d.frame_id!=="odom" || !p || yaw==null || spin.length!==(bike?2:4) || !spin.every((v):v is number=>number(v)!=null)) return;
  const driving=typeof d.deviceType==="string"&&isDrivingDemo(d.deviceType);
  // The five driving demos publish planned and executed paths at the
  // vehicle center. Convert their rear axle poses to that same reference.
  const trackPoint=(at:Vec,heading:number)=>driving?transform(at,heading)(half,0,.065):up(at,.065);
  const trail = [trackPoint(p,yaw)];
  for (const {value:v} of history) {
    const prev = vec(v.position_m);
    if (!v.synthetic || v.deviceType!==d.deviceType || v.frame_id!==d.frame_id || !prev) break;
    const direction=driving?number(v.yaw_rad):0;
    if(direction==null)break;
    trail.push(trackPoint(prev,direction));
  }
  const world: SpatialWorld = {
    kind:"road",center:p,heading:(450-yaw*180/Math.PI)%360,synthetic:true,
    layers:{trail:trail.length>1?[{id:"history",lines:[path(trail,accent,false,"path")]}]:[]},
  };
  if (d.deviceType==="omni") return omniShape(now,selected,world,spin,yaw);
  if (!driving && !bike && !["aeb","regen","steering","can"].includes(String(d.deviceType))) return;
  const station = number(d.station_m), tire = number(d.tire_rad);
  if (station==null || (!driving && (station<0 || station>300)) || tire==null) return;
  const local = transform(p,yaw);
  const speed = number(d.command_speed_mps), steer = number(d.command_tire_rad);
  const plan:Entity[] = [];
  if (speed!=null && speed>.05 && steer!=null) {
    plan.push({id:"command",lines:[path(commandedPath(p,yaw,speed,steer,0,bike?bikeWheelbase:axleSpacing),highlight,false,"goal")]});
  }
  const actual = number(d.speed_mps);
  if (d.deviceType==="steering" && actual!=null && actual>.05) {
    plan.push({id:"wheel-tracks",lines:[-trackHalfWidth,trackHalfWidth].map(offset=>
      path(commandedPath(p,yaw,actual,tire,offset),accent))});
  }
  const nose = bike ? bikeWheelbase+bikeRadius : half+bumper;
  const scan=traffic(now,station,local(nose,0,0),yaw);
  if(driving){
    const parking=d.deviceType==="apa"||d.deviceType==="havp";
    const layers:SpatialWorld["layers"]={...world.layers,...scan,...drivingWorld(now,p)};
    if(parking)delete layers.sensors;
    const reach=d.deviceType==="highway-noa"?375:d.deviceType==="takeover"?224:125;
    return {
      ...car(now,selected,spin,tire),frame:"odom",mode:"road",origin,rpy:[0,0,yaw],
      world:{...world,center:local(half,0,origin[2]),layers,distance:parking?14:16,
        ...(parking && {followOffset:-2.65,followPitch:.88}),
        overview:parking?[0,-3,0]:[reach,0,0],extent:parking?24:reach+10},
    };
  }
  const layers = {...world.layers,environment:environment(),plan,...scan};
  if (bike) {
    const lean = number(d.lean_deg);
    if (lean==null || Math.abs(lean)>=90) return;
    // Bank around the tyre contact line, not around the centre of the tank.
    const roll=-lean*tmD, height=.61;
    const center=local(bikeWheelbase/2,-Math.sin(roll)*height,Math.cos(roll)*height);
    return {...motorcycle(now,selected,spin,tire), frame:"odom",mode:"road",origin:[0,0,height],rpy:[roll,0,yaw],
      world:{...world,center,layers,distance:5.8,followOffset:.66,overview:[126,8,0],extent:148}};
  }
  return {
    ...car(now,selected,spin,tire),frame:"odom",mode:"road",origin,rpy:[0,0,yaw],
    world:{...world,center:local(half,0,origin[2]),layers,distance:14,overview:[126,8,0],extent:148},
  };
}
