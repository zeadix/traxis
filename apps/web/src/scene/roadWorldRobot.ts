/** Robot-specific views of the original telemetry demos. */
import type { Signals } from "../pro/types.ts";
import { list, number, vec, type Vec } from "../pro/robot/analysis.ts";
import type { DeviceSample, DeviceShape } from "./device.ts";
import type { SpatialWorld } from "./spatial.ts";
import type { SceneEntity as Entity } from "./parse.ts";
import {
  accent, ball, box, bright, dark, highlight, path, pose, segment, steel, up, xyz, type Color,
} from "./robotWorldPrimitives.ts";

const {cos,sin,PI} = Math;
const X:Vec = [1,0,0], Y:Vec = [0,1,0], Z:Vec = [0,0,1];
const step = (a:Vec,b:Vec,t:number):Vec => [a[0]+t*b[0],a[1]+t*b[1],a[2]+t*b[2]];
const cross = (a:Vec,b:Vec):Vec => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const turn = (a:Vec,b:Vec,t:number):Vec => [
  a[0]*cos(t)+b[0]*sin(t),a[1]*cos(t)+b[1]*sin(t),a[2]*cos(t)+b[2]*sin(t),
];

function arrow(p:Vec,[x,y,z]:Vec,length:number,color:Color) {
  const head = Math.min(.085,.3*length);
  return {
    pose:pose(p,[0,-Math.atan2(z,Math.hypot(x,y)),Math.atan2(y,x)]),
    shaft_diameter:head*.24,shaft_length:length-head,head_length:head,head_diameter:head*.77,color,
  };
}

/** Keep the floor just below the shared scene grid at z=0. */
function floor(x:number,y:number,r:number):Entity {
  const points = [[x-r,y-r,-.004],[x+r,y-r,-.004],[x+r,y+r,-.004],[x-r,y+r,-.004]] as Vec[];
  return {id:"floor",triangles:[{points:points.map(xyz),indices:[0,1,2,0,2,3],color:{...steel,a:.105}}]};
}

function shadow(p:Vec,rx:number,ry:number,yaw=0):Entity {
  const points = [xyz([p[0],p[1],-.001])], indices = [];
  for (let i=0;i<24;i++) {
    const dx=rx*cos(i*PI/12),dy=ry*sin(i*PI/12);
    points.push(xyz([p[0]+dx*cos(yaw)-dy*sin(yaw),p[1]+dx*sin(yaw)+dy*cos(yaw),-.001]));
    indices.push(0,i+1,(i+1)%24+1);
  }
  const colors = points.map((_,i)=>({...dark,a:i===0?.45:0}));
  return {id:"footprint",triangles:[{points,indices,colors,color:colors[0]}]};
}

function workcell():Entity {
  const lines = [], cylinders = [];
  for (const r of [1,1.9]) {
    const rim = Array.from({length:80},(_,i):Vec=>[r*cos(i*PI/40),r*sin(i*PI/40),.006]);
    lines.push(path(rim,{...steel,a:r===1?.42:.8},true));
    for (let i=0;i<40;i++) {
      const axis=turn(X,Y,i*PI/20);
      lines.push(path([step([0,0,.008],axis,r-.03),step([0,0,.008],axis,r+(i%5===0?.072:.03))],steel));
    }
  }
  for (const x of [-.25,.25]) for (const y of [-.25,.25]) {
    cylinders.push(segment([x,y,.012],[x,y,.032],.044,dark),segment([x,y,.032],[x,y,.037],.024,bright));
  }
  return {id:"stand",lines,cylinders,cubes:[box([0,0,.006],[.62,.62,.012],steel)]};
}

let fixedCell: Entity[] | undefined;

// Joint axes and link ratios match tmDrawArm. Each illustration unit here
// represents one centimetre; this is a synthetic model, not a URDF estimate.
function forwardKinematics(data:Signals) {
  const q = list(data.joint_rad);
  if (q.length!==6 || !q.every((a):a is number=>number(a)!=null)) return;
  const [yaw,shoulder,elbow,roll,wrist,tool] = q;
  const front = turn(X,Y,yaw), side = cross(front,Z);
  const arm = turn(Z,front,shoulder), fore = turn(Z,front,shoulder+elbow);
  const axis = turn(side,cross(fore,side),roll);
  const end = turn(fore,cross(fore,axis),wrist);
  const jaw = turn(cross(end,axis),axis,tool);
  const a:Vec = [0,0,.43], b = step(a,arm,.79), c = step(b,fore,.72), tcp = step(c,end,.38);
  return {a,b,c,tcp,fore,side,axis,end,jaw};
}

export function forceShape(now:DeviceSample,history:DeviceSample[],selected:string):DeviceShape|undefined {
  const arm = forwardKinematics(now.value);
  if (!arm) return;
  const {a,b,c,tcp,fore,side,axis,end,jaw} = arm;
  const origin:Vec = [.58,0,.71];
  const cylinders = [
    segment([0,0,.008],[0,0,.106],.46,dark),segment([0,0,.103],a,.245,steel,"robot"),
    segment(a,b,.202,bright,"robot"),segment(b,c,.165,bright,"robot"),
    segment(c,step(c,end,.21),.127,dark),segment(step(c,end,.21),step(c,end,.245),.154,steel),
  ];
  const picks:DeviceShape["picks"] = [], spheres:NonNullable<Entity["spheres"]> = [];
  function bearing(id:string,center:Vec,axis:Vec,r:number) {
    const selectedJoint = id===selected;
    const color = selectedJoint ? highlight : accent;
    const role = selectedJoint ? "selected" : "joint";
    const p = (k:number)=>step(center,axis,r*k);
    cylinders.push(segment(p(-.82),p(.82),r*2,steel,role));
    for (const sign of [1,-1]) cylinders.push(
      segment(p(.82*sign),p(.98*sign),r*1.57,dark),
      segment(p(.98*sign),p(1.05*sign),r*1.05,color,role),
    );
    if (selectedJoint) spheres.push(ball(center,2.26*r,{...color,a:.44},role));
    picks.push({id,center,radius:r});
  }
  bearing("J1",[0,0,.17],Z,.155);
  bearing("J2",a,side,.16);
  bearing("J3",b,side,.139);
  bearing("J4",step(b,fore,.345),fore,.106);
  bearing("J5",c,axis,.095);
  bearing("J6",step(c,end,.143),end,.071);
  for (const sign of [1,-1]) {
    const grip = step(tcp,jaw,.063*sign);
    cylinders.push(segment(step(c,end,.225),step(grip,end,-.128),.046,steel),
      segment(step(grip,end,-.14),grip,.033,bright),segment(grip,step(grip,jaw,-.027*sign),.034,dark));
  }

  const trail = [tcp];
  for (const {value} of history) {
    if (!value.synthetic || value.deviceType!=="force" || value.frame_id!=="base_link") break;
    const q = forwardKinematics(value);
    if (!q) break;
    trail.push(q.tcp);
  }
  const arrows = [], texts = [], lines = [];
  const toBase = ([x,y,z]:Vec) => step(step(step([0,0,0],jaw,x),cross(end,jaw),y),end,z);
  const force = vec(now.value.force_n), torque = vec(now.value.torque_nm);
  if (now.value.wrench_frame==="tool") {
    if (force && Math.hypot(...force)>0) {
      const length = Math.hypot(...force);
      const v = toBase(force);
      arrows.push(arrow(tcp,v,.014*length,highlight));
      texts.push({pose:pose(up(step(tcp,v,.014),.053)),text:length.toFixed(1)+" N",color:highlight,font_size:12});
    }
    if (torque && Math.hypot(...torque)>0) {
      const mag = Math.hypot(...torque);
      const normal = step([0,0,0],toBase(torque),1/mag);
      const start = cross(normal,Math.abs(normal[2])>.9?X:Z);
      const u = step([0,0,0],start,1/Math.hypot(...start)), v = cross(normal,u);
      const angle = Math.min(1.65*PI,mag*1.55);
      const track = Array.from({length:25},(_,i)=>step(tcp,turn(u,v,i/24*angle),.132));
      lines.push(path(track,accent));
      arrows.push(arrow(track[24],turn(v,u,-angle),.057,accent));
    }
  }
  const foot:Vec=[tcp[0],tcp[1],.009];
  const projection=Array.from({length:24},(_,i)=>step(foot,turn(X,Y,i*PI/12),.065));
  lines.push(path(projection,{...accent,a:.72},true),path([foot,tcp],{...steel,a:.43}));
  fixedCell ??= [floor(0,0,4),shadow([0,0,0],.68,.68),workcell()];
  const layers = {
    environment:fixedCell,
    trail:trail.length>1?[{id:"tool-history",lines:[path(trail,accent,false,"path")]}]:[],
    sensors:[{id:"wrench",arrows,texts,lines}],
  };
  return {entity:{id:"arm",cylinders,spheres},picks,origin,mode:"robot",frame:"base_link",
    world:{kind:"robot",center:origin,distance:2.85,extent:1.95,synthetic:true,layers}};
}

function factory():Entity {
  const cubes = [], lines = [];
  for (const side of [-1,1]) {
    lines.push(path([[-4,3.2*side-2.8,.008],[23,3.2*side+16.1,.008]],highlight));
    for (let i=0;i<=20;i+=4) {
      const y=.7*i+side*4.7;
      cubes.push(box([i,y,.061],[1.65,1.35,.122],steel));
      for (const dx of [-.4,.4]) for (const dy of [-.32,.32]) {
        const z=dx*side>0?.55:.34;
        cubes.push(box([i+dx,y+dy,.122+z/2],[.76,.61,z],bright),
          box([i+dx,y+dy,.122+z],[.769,.62,.038],steel));
      }
    }
  }
  return {id:"aisle",cubes,lines};
}

let fixedAisle: Entity[] | undefined;

export function omniShape(now:DeviceSample,selected:string,world:SpatialWorld,spin:number[],yaw:number):DeviceShape {
  const p = world.center, origin:Vec = [0,0,.135];
  const cubes = [
    box([0,0,.119],[.536,.266,.157],bright,undefined,"robot"),
    box([0,0,.212],[.514,.32,.032],dark),box([0,0,.236],[.39,.277,.021],steel),
    box([.256,0,.145],[.031,.236,.041],accent),
  ];
  for (const side of [-1,1]) {
    cubes.push(box([-.06,side*.034,.249],[.099,.019,.006],bright,[0,0,-side*.66]));
    for (const x of [-.209,.209]) cubes.push(box([x,side*.127,.232],[.038,.031,.009],accent));
  }
  const cylinders = [segment([.16,0,.24],[.16,0,.31],.081,dark),segment([.16,0,.29],[.16,0,.302],.083,accent)];
  const picks:DeviceShape["picks"] = [];
  for (const [i,id] of ["FL","FR","RL","RR"].entries()) {
    const front = i<2?1:-1, side = i%2?-1:1;
    const center:Vec = [.209*front,.181*side,.076];
    const marked = id===selected;
    cylinders.push(segment(step(center,Y,-.034),step(center,Y,.034),.117,dark),
      segment(step(center,Y,.034*side),step(center,Y,.041*side),.083,marked?highlight:accent,marked?"selected":"joint"));
    // The diagonal rollers use each wheel's integrated angular displacement.
    for (let j=0;j<10;j++) {
      const theta = spin[i]+2*PI*j/10;
      const at = (k:number) => step(step(center,Y,k*.031),turn(X,Z,-theta+k*.32*side*front),.063);
      cylinders.push(segment(at(-1),at(1),.026,marked?highlight:steel,marked?"selected":undefined));
    }
    picks.push({id,center,radius:.076});
  }
  const plan = [], arrows = [];
  const v = vec(now.value.velocity_mps), rate = number(now.value.yaw_rate_radps);
  if (v && rate!=null && Math.hypot(...v)>0) {
    const velocity = (a:number):Vec=>[v[0]*cos(a)-v[1]*sin(a),v[0]*sin(a)+v[1]*cos(a),0];
    arrows.push(arrow(up(p,.355),velocity(yaw),Math.hypot(...v)*.54,highlight));
    const points = [up(p,.024)];
    for (let i=0;i<20;i++) points.push(step(points[i],velocity(yaw+(i+.5)*rate*.08),.08));
    plan.push({id:"twist",lines:[path(points,highlight,false,"goal")]});
  }
  fixedAisle ??= [floor(9,7,14),factory()];
  const environment=[...fixedAisle,shadow(p,.49,.35,yaw)];
  const layers = {...world.layers,plan,environment,sensors:[{id:"body-velocity",arrows}]};
  return {
    entity:{id:"mecanum",cubes,cylinders},picks,origin,rpy:[0,0,yaw],frame:"odom",mode:"robot",
    world:{...world,kind:"robot",center:up(p,origin[2]),layers,distance:1.8,overview:[9,7,0],extent:13.1},
  };
}
