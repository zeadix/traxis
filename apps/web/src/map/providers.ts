import {convertCoord,validCoord,type LatLon} from "./geo.ts";

export const providers=["tianditu","google","amap","baidu"] as const;
export type Provider=typeof providers[number];
export const isProvider=(v:unknown):v is Provider=>providers.some(id=>v===id);
export const providerDocs={
  tianditu:"https://lbs.tianditu.gov.cn/server/MapService.html",
  google:"https://developers.google.com/maps/documentation/maps-static/start",
  baidu:"https://lbsyun.baidu.com/docs/webapi/static/heightStatic",
  amap:"https://lbs.amap.com/api/webservice/guide/api/staticmaps",
};
export function wmts(key:string,imagery:boolean){
  const pair=imagery?["img","cia"]:["vec","cva"];
  return pair.map(layer=>"https://t0.tianditu.gov.cn/"+layer+"_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER="+layer+
    "&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk="+encodeURIComponent(key.trim()));
}
export function snapshot(id:Exclude<Provider,"tianditu">,point:LatLon,zoom:number){
  if(!validCoord(point)||!Number.isFinite(zoom))throw Error("Invalid position");
  const crs=id==="baidu"?"bd09":id==="amap"?"gcj02":"wgs84";
  const {lon,lat}=convertCoord(point,"wgs84",crs);
  return {id,lon:+lon.toFixed(6),lat:+lat.toFixed(6),zoom:Math.min(18,Math.max(3,Math.round(zoom)))};
}

// Store only numeric preferences in layouts. A restored layout cannot opt a
// panel into metered requests, or shorten the minimum request interval.
export const snapshotSettings={
  interval:{key:"mapSnapshotDelay",values:[10,30,60,120],unit:" s"},
  distance:{key:"mapSnapshotDistance",values:[32,64,128,256],unit:" px"},
  limit:{key:"mapSnapshotLimit",values:[5,10,20,60],unit:""},
} as const;
export function snapshotLimits(settings:Record<string,unknown>={}){
  const pick=(k:keyof typeof snapshotSettings,defaultValue:number)=>{
    const {values,key}=snapshotSettings[k];
    return values.find(n=>n===settings[key])??defaultValue;
  };
  return {interval:pick("interval",10),distance:pick("distance",32),limit:pick("limit",20)};
}

// Only used to coalesce paid snapshot requests, never as a calibration or
// a promise about exact pixel alignment with a provider's static map.
export function movedView(last:(LatLon & {zoom:number})|undefined,next:LatLon & {zoom:number},threshold=32) {
  if (!validCoord(next)||!Number.isFinite(next.zoom)) return false;
  if (!last||next.zoom!==last.zoom) return true;
  const scale=256*2**next.zoom/360;
  const delta=Math.abs(next.lon-last.lon);
  const dx=Math.min(delta,360-delta);
  const dy=(next.lat-last.lat)/Math.max(.01,Math.cos(last.lat*Math.PI/180));
  return Math.hypot(dx,dy)*scale>=threshold;
}
