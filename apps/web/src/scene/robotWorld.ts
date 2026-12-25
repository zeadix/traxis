import type { DeviceSample, DeviceShape } from "./device";
import type { SceneEntity as Entity } from "./parse";
import type { SpatialWorld } from "./spatial";
import type { Signals } from "../pro/types";
import { commonPose, flag, list, maxGap, mobilePose, number, obj, posePairStatus, readArms, rows, text, vec, type Vec } from "../pro/robot/analysis.ts";
import { accent, ball, box, bright, contact, dark, highlight, path, pose, segment, steel, up, type Color } from "./robotWorldPrimitives.ts";

const {PI,cos,sin}=Math;
function geometry() {
  return {
    cubes:[] as NonNullable<Entity["cubes"]>, cylinders:[] as NonNullable<Entity["cylinders"]>,
    spheres:[] as NonNullable<Entity["spheres"]>, lines:[] as NonNullable<Entity["lines"]>,
    texts:[] as NonNullable<Entity["texts"]>,
  };
}
type Geometry=ReturnType<typeof geometry>;

function ring(p:Vec,r:number,a=0,b=2*PI) {
  return Array.from({length:49},(_,i):Vec=>{
    const theta=a+(b-a)*i/48;
    return [p[0]+r*cos(theta),p[1]+r*sin(theta),p[2]];
  });
}

function workcell(g:Geometry,mobile:boolean) {
  const [x,y]=mobile?[1.47,.673]:[.235,0];
  const width=mobile?4.12:1.22, depth=mobile?1.43:1.51;
  const w=width/2,h=depth/2;
  g.cubes.push(box([x,y,-.029],[width,depth,.05],{...steel,a:.135},undefined,"lane"));
  g.lines.push(path([[x-w,y-h,0],[x+w,y-h,0],[x+w,y+h,0],[x-w,y+h,0]],{...steel,a:.55},true,"lane"));
  for(const dx of [-w,w])for(const dy of [-h,h]) {
    const a=x+dx,b=y+dy;
    g.lines.push(path([[a-.092*Math.sign(dx),b,.002],[a,b,.002],[a,b-.092*Math.sign(dy),.002]],accent,false,"line"));
  }
  if(mobile)for(const side of [-1,1])
    g.lines.push(path(Array.from({length:40},(_,i):Vec=>[i*.071,.5+.07*sin(i*.071)+.275*side,.003]),
      {...accent,a:.63},false,"line"));
}

type Tool={
  id:string; tcp:Vec; target?:Vec; mount?:Vec; shoulder?:Vec; elbow?:Vec; wrist?:Vec;
  width?:number; grip?:boolean; yaw?:number; pitch?:number;
};
type Robot={frame:string; tools:Tool[]; base?:Vec; yaw?:number; wheel?:number};

// Use the same frame/timestamp checks as R6 and R8. Raw device fields cannot
// provide the missing transform for a user-bound independent pose stream.
function robot(data:Signals):Robot|undefined {
  if(data.deviceType==="bimanual") {
    if(list(data.arms).length>2)return;
    const pair=readArms(data);
    if(posePairStatus(pair))return;
    const tools:Tool[]=[];
    for(const a of pair) {
      const tcp=vec(a.position);
      if(tcp)tools.push({id:String(a.id),tcp,target:vec(a.target),mount:vec(a.mount),shoulder:vec(a.shoulder),
        elbow:vec(a.elbow),wrist:vec(a.wrist),width:number(a.widthM),grip:flag(a.grip),yaw:number(a.yaw),pitch:number(a.pitch)});
    }
    if(tools.length)return {frame:String(pair[0].frame_id),tools};
  } else if(data.deviceType==="mobile-pick") {
    const {base,tool,mount,elbow,target,width,grip}=mobilePose(data);
    if(!base.frame || !tool.p || !commonPose(base,tool))return;
    const raw=obj(data.mobile);
    const native=data.tool_pose==null && text(raw.frame_id)===base.frame;
    return {frame:base.frame,base:base.p,yaw:data.base_pose==null?number(raw.baseYaw):undefined,wheel:number(raw.wheelRad),
      tools:[{id:"tool",tcp:tool.p,width,grip,shoulder:commonPose(mount,tool)?mount.p:undefined,
        elbow:commonPose(elbow,tool)?elbow.p:undefined,target:commonPose(target,tool)?target.p:undefined,
        wrist:native?vec(raw.wrist):undefined,yaw:native?number(raw.yaw):undefined,pitch:native?number(raw.pitch):undefined}]};
  }
}

function chassis(g:Geometry,base:Vec,yaw:number,wheel?:number) {
  const site=(x:number,y:number,z:number):Vec=>[base[0]+x*cos(yaw)-y*sin(yaw),base[1]+x*sin(yaw)+y*cos(yaw),base[2]+z];
  const rpy:Vec=[0,0,yaw];
  g.cubes.push(box(site(0,0,.126),[.52,.308,.144],dark,rpy),box(site(0,0,.218),[.55,.39,.054],bright,rpy),
    box(site(.266,0,.147),[.018,.26,.048],accent,rpy));
  for(const x of [-.173,.173])for(const side of [-1,1]) {
    g.cylinders.push(segment(site(x,side*.157,.087),site(x,side*.218,.087),.174,dark),
      segment(site(x,side*.217,.087),site(x,side*.222,.087),.105,steel));
    if(wheel!=null)g.cubes.push(box(site(x,side*.225,.087),[.1,.007,.016],bright,[0,wheel,yaw]));
  }
}

function drawTool(g:Geometry,a:Tool,selected:string,motors:Set<string>,picks:DeviceShape["picks"]) {
  const {tcp,mount,shoulder,elbow,wrist,width,yaw,pitch}=a;
  const id="arm:"+a.id;
  const marked=selected===id;
  const prefix=a.id==="tool"?"":a.id;
  const shade=marked?highlight:a.id==="R"?steel:accent;
  const role=marked?"selected":"robot";
  picks.push({id,center:tcp,radius:.05});
  // Each wrist axis shares a physical pivot. Pick its own housing on the
  // flange so that a hit does not always select the first overlapping motor.
  function joint(i:number,p:Vec,d:number,color:Color) {
    const motor=prefix+"J"+i;
    const active=marked || (selected===motor && motors.has(motor));
    if(motors.has(motor))picks.push({id:motor,center:p,radius:d*.5});
    g.spheres.push(ball(p,d,active?highlight:color,active?"selected":"joint"));
    if(selected===motor && motors.has(motor))
      g.texts.push({pose:pose(up(p,d*.6+.05)),text:motor,font_size:14,color:highlight,sceneRole:"selected"});
  }
  if(mount && shoulder) {
    g.cylinders.push(segment(mount,up(mount,.03),.19,dark),segment(up(mount,.03),shoulder,.114,bright,role),
      segment(up(mount,.032),up(mount,.045),.165,shade,marked?"selected":"cylinder"));
    joint(1,up(mount,.064),.132,shade);
  }
  if(shoulder)joint(2,shoulder,.122,dark);
  if(shoulder && elbow) {
    g.cylinders.push({...segment(shoulder,elbow,.093,bright,role),top_scale:.73});
    // Project the shaft through the elbow, perpendicular to the arm plane.
    const pan=Math.atan2(elbow[1]-shoulder[1],elbow[0]-shoulder[0]);
    const end=(s:number):Vec=>[elbow[0]-s*sin(pan),elbow[1]+s*cos(pan),elbow[2]];
    g.cylinders.push(segment(end(-.054),end(.054),.081,shade,role),
      segment(end(-.057),end(.057),.054,accent,marked?"selected":"cylinder"));
  }
  if(elbow)joint(3,elbow,.105,dark);
  if(elbow && wrist)g.cylinders.push({...segment(elbow,wrist,.074,shade,role),top_scale:.66});
  if(wrist)joint(4,wrist,.077,bright);
  if(wrist && yaw!=null && pitch!=null) {
    const at=(x:number,y=0):Vec=>[tcp[0]+x*cos(pitch)*cos(yaw)-y*sin(yaw),
      tcp[1]+x*cos(pitch)*sin(yaw)+y*cos(yaw),tcp[2]-x*sin(pitch)];
    const rot:Vec=[0,pitch,yaw];
    g.cylinders.push(segment(wrist,at(-.072),.056,steel,role));
    joint(5,at(-.105),.064,dark);
    joint(6,at(-.076),.054,bright);
    if(width!=null && width>=0 && width<=.14) {
      g.cubes.push(box(at(-.064),[.023,.128,.038],dark,rot,role));
      for(const side of [-1,1]) {
        const y=side*(width*.5+.007);
        g.cubes.push(box(at(-.02,y),[.073,.014,.028],shade,rot,role),
          box(at(0,y),[.024,.0145,.032],a.grip?contact:dark,rot,a.grip?"contact":"joint"));
      }
    }
  }
  g.spheres.push(ball(tcp,marked?.027:.017,shade,marked?"selected":"pose"));
  const label=up(tcp,.138);
  if(a.id==="tool") {
    label[0]+=.137;
    label[1]-=.071;
  } else {
    label[0]+=.055;
    label[1]+=(a.id==="L"?1:-1)*.068;
  }
  g.lines.push(path([up(tcp,.019),up(label,-.027)],{...steel,a:.8},false,"line"));
  g.texts.push({pose:pose(label),text:a.id==="tool"?"TCP":a.id,font_size:marked?15:13,color:shade,sceneRole:marked?"selected":"label"});
}

// Independent traces stop at the first gap or frame change. Equal positions
// are kept once while time still advances through a stationary interval.
function trails(now:DeviceSample,history:DeviceSample[],model:Robot,selected:string):Entity {
  const lines:Entity["lines"]=[];
  const tracks=model.tools.map(a=>({id:a.id,points:[a.tcp],open:true}));
  if(model.base)tracks.push({id:"base",points:[model.base],open:true});
  let last=now.ns;
  for(const old of history.slice(0,200)) {
    if(!(old.ns<last && last-old.ns<=maxGap*1e9 && now.ns-old.ns<=8e9) || old.value.deviceType!==now.value.deviceType)break;
    const past=robot(old.value);
    if(!past || past.frame!==model.frame)break;
    for(const track of tracks)if(track.open) {
      const p=track.id==="base"?past.base:past.tools.find(a=>a.id===track.id)?.tcp;
      if(!p)track.open=false;
      else if(p.some((v,i)=>v!==track.points.at(-1)![i]))track.points.push(p);
    }
    last=old.ns;
  }
  for(const {id,points} of tracks)if(points.length>1) {
    const active=selected==="arm:"+id;
    lines.push(path(id==="base"?points.map(p=>up(p,.004)):points,active?highlight:id==="R"?steel:accent,false,active?"selected":"path"));
  }
  return {lines};
}

export function manipulator(now:DeviceSample,history:DeviceSample[],selected:string):DeviceShape|undefined {
  const model=robot(now.value);
  if(!model)return;
  const {tools,base,yaw,wheel}=model;
  const g=geometry(), environment=geometry(), targets=geometry(), plan=geometry();
  const picks:DeviceShape["picks"]=[];
  const motors=new Set(rows(now.value.motors).map(m=>m.id));
  if(base && yaw!=null)chassis(g,base,yaw,wheel);
  const part=obj(now.value.workpiece);
  const fixture=text(part.frame_id)===model.frame;
  if(fixture)workcell(environment,!!base);
  for(const a of tools) {
    if(base && yaw!=null && a.shoulder)a.mount=up(base,.244);
    drawTool(g,a,selected,motors,picks);
    if(a.target) {
      targets.lines.push(path(ring(a.target,.047),highlight,true,"goal"),
        path([up(a.target,-.034),up(a.target,.034)],highlight,false,"goal"));
    }
    if(!fixture || !a.mount || !a.shoulder)continue;
    const pivot=up(base??a.mount,.005);
    // Show the portion of the horizontal reach inside the cell floor.
    const edge=base ? .707 : .743;
    const offset=pivot[1]-(base ? .673 : 0);
    const limit=(n:number)=>Math.asin(Math.max(-.96,Math.min(.96,n/.74)));
    const lo=-limit(edge+offset),hi=limit(edge-offset);
    plan.lines.push(path(ring(pivot,.74,lo,hi),{...steel,a:.58},false,"line"));
    if(!base) {
      environment.cubes.push(box(up(pivot,-.002),[.235,.235,.01],{...dark,a:.46}));
      for(const dx of [-1,1])for(const dy of [-1,1]) {
        const at:Vec=[pivot[0]+dx*.092,pivot[1]+dy*.092,.008];
        environment.cylinders.push(segment(at,up(at,.007),.019,dark));
      }
    }
  }
  const center=vec(part.center),size=vec(part.size);
  if(fixture && center && size && size.every(x=>x>0 && x<1))
    targets.cubes.push(box(center,size,highlight,undefined,"goal"));
  if(fixture)for(const item of list(part.stations).slice(0,4)) {
    const p=vec(item);
    if(!p || p[2]<.02 || p[2]>2)continue;
    environment.cubes.push(box(up(p,-.01),[.174,.21,.02],bright),
      box(up(p,-p[2]*.5),[.125,.155,p[2]-.01],{...steel,a:.55}));
  }
  const first=tools[0].tcp;
  const origin:Vec=fixture ? (base?[base[0]+.195,base[1]+.11,base[2]+.399]:[.224,0,.32]) : first;
  const world:SpatialWorld={kind:"robot",center:origin,distance:base?2.18:2.35,synthetic:fixture,extent:1,
    layers:{environment:[environment],trail:[trails(now,history,model,selected)],plan:[plan],targets:[targets]}};
  if(yaw!=null)world.heading=90-yaw*180/PI;
  if(fixture && base) {
    world.overview=[1.48,.72,.43];
    world.extent=2;
  }
  return {entity:{...g,sceneRole:"robot",deviceType:text(now.value.deviceType)},frame:model.frame,picks,mode:"robot",origin,world,
    rpm:number(rows(now.value.motors).find(m=>m.id===selected)?.rpm)};
}
