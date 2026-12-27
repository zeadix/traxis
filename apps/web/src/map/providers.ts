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

// Only used to coalesce paid snapshot requests, never as a calibration or
// a promise about exact pixel alignment with a provider's static map.
export function movedView(last:(LatLon & {zoom:number})|undefined,next:LatLon & {zoom:number}) {
  if (!validCoord(next)||!Number.isFinite(next.zoom)) return false;
  if (!last||next.zoom!==last.zoom) return true;
  const scale=256*2**next.zoom/360;
  const delta=Math.abs(next.lon-last.lon);
  const dx=Math.min(delta,360-delta);
  const dy=(next.lat-last.lat)/Math.max(.01,Math.cos(last.lat*Math.PI/180));
  return Math.hypot(dx,dy)*scale>=32;
}
