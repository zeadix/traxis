import type {ChannelLike} from "../panels/registry";
import {t} from "../i18n.ts";
import {scope, usable} from "../pro/signals.ts";
import type {Point, Signals} from "../pro/types";
import {delta, fix, footprint, mission, normalize, num, rad, targets, valid, type XY} from "../pro/nav/navigation.ts";
import {convertCoord, validCoord, type CoordSystem, type LatLon, type MapProjection} from "./geo.ts";

const missionChannel = (c:ChannelLike) =>
  /\/(home_position(?:\/home)?|mission\/waypoints)(?:_v\d+)?$/i.test(c.topic) ||
  /traxis\.pro\.(quad-flight|fixed-wing)$/.test(c.schemaName??"") ||
  c.paths?.some(key=>/^(waypoints|home|gimbal_pitch_deg)(\.|$)/.test(key));
const aisChannel = (c:ChannelLike) => /\/ais\/targets$/i.test(c.topic) ||
  /^(ais\.Targets|traxis\.pro\.harbor-ais)$/.test(c.schemaName??"") ||
  c.paths?.some(key=>/^targets(\.|$)/.test(key));

// Never read an entire vehicle namespace here. Most maps need only their GPS
// subscription. A stand-alone AIS recording can have no own-ship fix.
export function overlaySources(channels:ChannelLike[], primary:ChannelLike|undefined, settings:Signals) {
  const candidates=channels.filter(c=>usable(c)&&(
    (settings.mapShips!==false&&aisChannel(c)) ||
    ((settings.mapMission!==false||settings.mapFootprint!==false)&&missionChannel(c))));
  const scopes=new Set(candidates.map(scope));
  const group=primary ? scope(primary) : !settings.unbound && !settings.mapPrimary && scopes.size===1 ? scope(candidates[0]) : "";
  const pool=candidates.filter(c=>scope(c)===group);
  return {group,pool,ais:pool.some(aisChannel),mission:pool.some(missionChannel)};
}

type Marker = LatLon & {id:string; label:string; course?:number; type:"home"|"wp"|"ship"};
type Trail = LatLon & {t:number; breakBefore:boolean};
export interface Layers {
  markers:Marker[];
  trails:Map<string,Trail[]>;
  footprint:LatLon[];
  route:(LatLon|undefined)[];
}

// Footprint corners are local east/north metres. Refuse an open frustum,
// uncalibrated camera, polar singularity or nonlocal projection.
function groundPolygon(data:Signals, output:CoordSystem) {
  const origin=fix(data);
  if (!origin || Math.abs(origin[1])>85) return [];
  const points=footprint(data)?.points;
  if (!points || points.some(v=>Math.hypot(...v)>50000)) return [];
  const corners=points.map(([e,n])=>({
    lon:delta(origin[0]+e/(111195*Math.cos(origin[1]*rad))),lat:origin[1]+n/111195,
  }));
  return corners.every(validCoord) ? corners.map(p=>convertCoord(p,"wgs84",output)) : [];
}

export function navLayers(raw:Signals, history:Point[], at:number, settings:Signals, output:CoordSystem, gap:number):Layers {
  const data=normalize(raw);
  const markers:Marker[]=[],trails=new Map<string,Trail[]>();
  const point=(xy:XY)=>convertCoord({lon:xy[0],lat:xy[1]},"wgs84",output);
  const route:(LatLon|undefined)[]=[];
  if(settings.mapMission!==false){
    const plan=mission(data);
    plan.points.forEach((coords,i)=>{
      const p=coords&&point(coords);
      route.push(p);
      if(p)markers.push({...p,id:"wp:"+(i+1),label:t("map.waypoint")+" "+(i+1),type:"wp"});
    });
    if(plan.origin)markers.push({...point(plan.origin),id:"home",label:t("map.homePosition"),type:"home"});
  }
  if(settings.mapShips!==false){
    const expiry=num(settings.aisExpiry)??30;
    const validNow=new Set<string>();
    for(const {id,row,stale} of targets(data,expiry)){
      const xy=fix(row);
      if(stale||!xy)continue;
      const c=row.cog_deg;
      markers.push({...point(xy),id,label:id,type:"ship",course:valid(c)&&c>=0&&c<360?c:undefined});
      validNow.add(id);
    }
    const lastSeen=new Map<string,number>();
    for(let i=0;i<history.length && validNow.size;i++){
      const {data,t}=history[i];
      if(!valid(t)||t>at||t<at-10)continue;
      for(const {id,row,stale} of targets(data,expiry)){
        if(stale||!validNow.has(id))continue;
        const xy=fix(row);
        if(!xy)continue;
        const track=trails.get(id)??[];
        const last=track.at(-1);
        if(last && t<=last.t)continue;
        const split=!last||t-last.t>gap||lastSeen.get(id)!==i-1;
        track.push({...point(xy),t,breakBefore:split});
        lastSeen.set(id,i);
        trails.set(id,track);
      }
    }
  }
  return {markers,trails,route,footprint:settings.mapFootprint===false?[]:groundPolygon(data,output)};
}

export function hitMarker(proj:MapProjection,layers:Layers,x:number,y:number) {
  let distance=12, id="";
  for (const mark of layers.markers) {
    const p=proj.project(mark);
    const d=Math.hypot(p.x-x,p.y-y);
    if (d<=distance) {distance=d;id=mark.id;}
  }
  return id;
}
