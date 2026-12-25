import type {Signals} from "../pro/types";
import {
  beamScan, fix, footprint, list, mission, normalize, num, object, offset, rad, targets, valid,
  velocity, windTo, type XY, type XYZ,
} from "../pro/nav/navigation.ts";
import type {DeviceSample} from "./device";
import type {SpatialWorld} from "./spatial";
import {Drawing, landmarks, ring} from "./navWorldGeometry.ts";
import {up} from "./robotWorldPrimitives.ts";

const profiles = {
  "quad-flight": {device:"quad-flight",overview:[36,0,14],extent:72},
  "gust-flight": {device:"quad-flight",overview:[0,52.5,15],extent:74},
  "fixed-wing": {device:"fixed-wing",overview:[120,0,50],extent:187},
  usv: {device:"usv",overview:[12,75,-2],extent:95},
  "harbor-ais": {device:"harbor-ais",overview:[0,75,0],extent:106},
  shoal: {device:"usv",overview:[0,46,-3],extent:64},
} satisfies Record<string, {device:string; overview:XYZ; extent:number}>;

function relativeHeight(d:Signals,home:Signals) {
  if (valid(d.relative_alt_m)) return d.relative_alt_m;
  if (valid(d.altitude_m) && valid(home.altitude_m) && typeof d.altitude_ref==="string"
    && d.altitude_ref && d.altitude_ref===home.altitude_ref) return d.altitude_m-home.altitude_m;
}

type TrackPoint = { p:XYZ; data:Signals };
function track(now:DeviceSample,history:DeviceSample[],origin:XY,marine:boolean) {
  const items:TrackPoint[]=[];
  let last=now.ns;
  for(let i=-1;i<Math.min(history.length,320);i++) {
    const row=i===-1?now:history[i];
    if(!valid(row.ns) || (i>=0 && (row.ns>=last || last-row.ns>2e9 || now.ns-row.ns>30e9))) break;
    const data=normalize(row.value);
    const home=object(data.home), ref=fix(home);
    if (!ref || ref[0]!==origin[0] || ref[1]!==origin[1] || home.valid===false ||
        data.valid===false || data.lat_lon_valid===false || data.deviceType!==now.value.deviceType ||
        data.synthetic_scene!==now.value.synthetic_scene || valid(data.fix_type) && data.fix_type<2) break;
    const xy=offset(origin,fix(data));
    const z=marine?0:relativeHeight(data,home);
    if (!xy || !valid(z) || Math.abs(z)>50000) break;
    items.push({p:[...xy,z],data});
    last=row.ns;
  }
  return items;
}

// The solid line uses only recorded positions. A narrow vertical ribbon gives
// it some weight when viewing the track obliquely or from the side.
function trail(items:TrackPoint[],unit:number) {
  const g=new Drawing("nav:track");
  const points=items.map(({p})=>p);
  g.line(points,"path");
  const faces:XYZ[]=[], indices:number[]=[];
  for(const point of points) {
    const i=faces.length;
    faces.push(point,up(point,.24*unit));
    if(i>0)indices.push(i-2,i,i+1,i-2,i+1,i-1);
  }
  g.faces(faces,"path",.74,indices);
  return g.entity;
}

function plan(data:Signals,origin:XY,marine:boolean,unit:number) {
  const g=new Drawing("nav:mission");
  const base:XYZ=[0,0,0];
  g.line(ring(base,2*unit),"goal",1,1);
  g.line([base,up(base,1.6*unit)],"goal");
  g.label([2.65*unit,0,1.6*unit],"H");
  const rows=list(data.waypoints), home=object(data.home);
  const dashes:XYZ[]=[];
  let prev:XYZ|undefined;
  mission(data).points.forEach((geo,i)=>{
    const wp=object(rows[i]), xy=offset(origin,geo);
    // MAVROS GLOBAL_RELATIVE_ALT and GLOBAL_RELATIVE_ALT_INT. Terrain frames
    // cannot be resolved with just the height below the current aircraft.
    const z=marine?0:wp.x_lat!=null?
      wp.frame===3||wp.frame===6?num(wp.z_alt):
      (wp.frame===0||wp.frame===5)&&home.altitude_ref==="msl"&&valid(home.altitude_m)&&valid(wp.z_alt)?
        wp.z_alt-home.altitude_m:undefined : relativeHeight(wp,home);
    if(!xy || !valid(z) || Math.abs(z)>50000) {prev=undefined;return;}
    const p:XYZ=[...xy,z];
    if (prev) {
      const [x,y,h]=prev;
      const dx=p[0]-x,dy=p[1]-y,dz=p[2]-h;
      const count=Math.min(24,Math.ceil(Math.hypot(dx,dy,dz)/(unit*2.4)));
      const at=(t:number):XYZ=>[x+t*dx,y+t*dy,h+t*dz];
      for(let j=0;j<count;j++) dashes.push(at(j/count),at((j+.64)/count));
    }
    if (Math.hypot(...p)>unit) {
      g.line(ring(p,unit,12),"goal",.96,1);
      if(i<24) {
        g.dot(p,unit*.56,"goal");
        g.label(up(p,1.95*unit),String(i+1));
      }
    }
    prev=p;
  });
  g.line(dashes,"goal",.98,2);
  return g.entity;
}

function airSensors(data:Signals,center:XYZ,unit:number) {
  const sensors=[];
  const h=num(data.ground_plane_m)??num(data.agl_m);
  if(h!=null && h>0 && h<50000) {
    const g=new Drawing("nav:altimeter"), foot=up(center,-h);
    g.line([center,foot],"lane",.65);
    g.line(ring(foot,.84*unit),"lane",.76,1);
    sensors.push(g.entity);
  }
  // Reuse the map's calibrated body-FRD → NED rays. Both the lens mount and
  // the intersection stay at metric scale even when the body icon is enlarged.
  const view=footprint(data);
  if (!view || view.rays.some(ray=>!(Math.hypot(...ray)<1000))) return sensors;
  const world=([n,e,d]:XYZ):XYZ=>[center[0]+e,center[1]+n,center[2]-d];
  const camera=world(view.origin);
  if (!camera.every(valid) || Math.hypot(...view.origin)>100) return sensors;
  const g=new Drawing("nav:camera");
  const along=([n,e,d]:XYZ,t:number):XYZ=>[camera[0]+e*t,camera[1]+n*t,camera[2]-d*t];
  g.line([center,camera],"joint");
  g.dot(camera,.076,"joint");
  g.dot(along(view.axis,.036),.046,"vessel");
  g.line(view.rays.map(ray=>along(ray,.1)),"vessel",.95,1);
  const plane=num(data.ground_plane_m);
  if (plane!=null && plane<=view.origin[2]) return [...sensors,g.entity];
  const hit=view.points && plane!=null && plane<50000 && view.points.every(p=>Math.hypot(...p)<50000);
  const corners=hit ? view.points!.map(([e,n]):XYZ=>[center[0]+e,center[1]+n,center[2]-plane!])
    : view.rays.map(ray=>along(ray,4*unit));
  if (!corners.every(p=>p.every(valid))) return sensors;
  const faces:XYZ[]=[];
  for (let i=0;i<4;i++) {
    g.line([camera,corners[i]],"vessel",.58);
    faces.push(camera,corners[i],corners[(i+1)%4]);
  }
  g.faces(faces,"vessel",.054);
  g.line(corners,"vessel",.94,1);
  if (hit) g.faces([corners[0],corners[1],corners[2],corners[2],corners[3],corners[0]],"vessel",.15);
  return [...sensors,g.entity];
}

function depthPoint({data,p}:TrackPoint) {
  const depth=data.depth_m;
  if(data.depth_valid===false || !valid(depth) || depth<0 || depth>50000) return;
  // A DPT signed offset can reference the keel. Do not assume it represents
  // the distance from the transducer to the surface.
  const draft=data.depth_ref==="surface"?0:data.depth_ref==="transducer"?data.transducer_depth_m:undefined;
  if(!valid(draft) || draft<0 || draft>100) return;
  return {start:up(p,-draft),end:up(p,-draft-depth)};
}

function soundings(items:TrackPoint[]) {
  const g=new Drawing("nav:soundings");
  const current=depthPoint(items[0]);
  if (!current) return [];
  const profile:XYZ[]=[];
  for(const item of items) {
    const reading=depthPoint(item);
    if (!reading) break;
    profile.push(reading.end);
  }
  g.line(profile,"measure");
  g.line([current.start,current.end],"vessel");
  g.dot(current.end,.34,"measure");
  g.line(ring(current.end,.62),"measure",.85,1);
  const {data}=items[0], heading=num(data.heading_deg);
  const scan=beamScan(data);
  if(data.depth_ref!=="transducer" || heading==null || !scan ||
      scan.count*scan.beams.length>65536 || scan.spacing*scan.count>50000) return [g.entity];
  // Plot each beam's strongest return at its measured slant range. No echo
  // interpolation across sector gaps and no reconstruction of unseen terrain.
  const [x,y,z]=current.start;
  const east=Math.cos(heading*rad), north=-Math.sin(heading*rad);
  const fan:XYZ[]=[], echoes:XYZ[]=[], rays:XYZ[]=[];
  for (const beam of scan.beams) {
    let peak=0,index=0;
    beam.echo.forEach((v,i)=>{if(valid(v)&&v>peak){peak=v;index=i;}});
    if (!index) continue;
    const range=index*scan.spacing;
    const edge=(deg:number):XYZ=>[x+range*Math.sin(deg*rad)*east,y+range*Math.sin(deg*rad)*north,z-range*Math.cos(deg*rad)];
    const a=edge(beam.start), b=edge(beam.end);
    fan.push(current.start,a,b);
    echoes.push(a,b);
    rays.push(current.start,edge((beam.start+beam.end)*.5));
  }
  g.faces(fan,"vessel",.21);
  g.line(rays,"vessel",.56,2);
  g.line(echoes,"measure",1,2);
  return [g.entity];
}

function traffic(data:Signals,origin:XY) {
  const ships=[];
  for (const {id,row,rel} of targets(data,30)) {
    if(!rel) continue;
    const xy=offset(origin,fix(row));
    if(!xy) continue;
    const g=new Drawing("nav:ais:"+id), p:XYZ=[...xy,0];
    const {length_m:l,beam_m:b,heading_deg:h}=row;
    let size=2;
    if(valid(l)&&valid(b)&&valid(h)&&h>=0&&h<360&&l>0&&l<=500&&b>0&&b<=l) {
      size=l*.67;
      const yaw=(90-h)*rad;
      const hull=(f:number,r:number,z:number):XYZ=>[xy[0]+f*Math.cos(yaw)+r*Math.sin(yaw),xy[1]+f*Math.sin(yaw)-r*Math.cos(yaw),z];
      const gunwale=[hull(.5*l,0,b*.35),hull(.22*l,b/2,b*.35),hull(-l/2,b/2,b*.35),
        hull(-l/2,-b/2,b*.35),hull(.22*l,-b/2,b*.35)];
      g.line(gunwale,"goal",1,1);
      g.faces([gunwale[0],gunwale[1],gunwale[4]],"goal",.84);
      g.box(hull(-.14*l,0,.13*b),[l*.72,b,b*.44],"vehicle",.94,yaw);
      g.box(hull(-.20*l,0,.52*b),[l*.29,b*.75,b*.38],"goal",1,yaw);
    }
    g.line(ring(p,size),"goal",.78,1);
    g.label(up(p,Math.max(2.5,size*.9)),id);
    const v=velocity(row);
    if(v && Math.hypot(...v)<200) g.arrow(up(p,.21),v[0]*5,v[1]*5,.2,"goal");
    ships.push(g.entity);
    if (ships.length>=64) break;
  }
  return ships;
}

export function navWorld(now:DeviceSample,history:DeviceSample[]):SpatialWorld|undefined {
  const data=normalize(now.value), device=data.deviceType;
  const marine=device==="usv" || device==="harbor-ais", plane=device==="fixed-wing";
  if (!marine && !plane && device!=="quad-flight") return;
  const origin=fix(object(data.home));
  if (!origin) return;
  const items=track(now,history,origin,marine);
  if (!items.length) return;
  const p=items[0].p, center=marine?up(p,.10):p;
  const id=data.synthetic_scene;
  const profile=typeof id==="string" && Object.hasOwn(profiles,id)?profiles[id as keyof typeof profiles]:undefined;
  const synthetic=profile?.device===device;
  const unit=plane?3:marine?.82:1;
  // Smoothly shrink the schematic to life size on the pad. Keep a constant
  // angular size and a constant detail-view distance during takeoff/landing.
  const rise=synthetic&&id==="quad-flight"?Math.min(1,Math.max(0,p[2]/4)):1;
  const scale=marine?5:plane?27:Math.round((1+13*rise*(2-rise))*10)/10;
  const zoom=marine||plane?1:scale/14;
  const layers:SpatialWorld["layers"]={plan:[plan(data,origin,marine,unit)]};
  if (synthetic) layers.environment=[landmarks(String(id),marine)];
  if (items.length>1) layers.trail=[trail(items,unit)];
  const sensors=marine?soundings(items):airSensors(data,center,unit);
  if (sensors.length) layers.sensors=sensors;
  if (marine) {
    const ships=traffic(data,origin);
    if (ships.length) layers.targets=ships;
  }
  const wind=windTo(data);
  if (wind && Math.hypot(...wind)>.01 && Math.hypot(...wind)<300) {
    const g=new Drawing("nav:wind");
    const height=marine?5.8:plane?32:11.5*zoom;
    const t=unit*1.35*zoom;
    const tail:XYZ=[p[0]-wind[0]*t*.5,p[1]-wind[1]*t*.5,p[2]+height];
    g.arrow(tail,wind[0]*t,wind[1]*t,.24*unit*zoom,"drone");
    g.label(up(tail,unit*1.35*zoom),"W");
    layers.wind=[g.entity];
  }
  return {kind:marine?"marine":"air",center,heading:num(data.heading_deg),layers,
    height:marine?undefined:p[2],scale,
    distance:marine?46:plane?165:58*zoom, synthetic,
    overview:synthetic?profile.overview:undefined,extent:synthetic?profile.extent:undefined};
}
