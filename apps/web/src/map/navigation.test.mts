import {test} from "node:test";
import assert from "node:assert/strict";
import {sample} from "../pro/nav/samples.ts";
import {mapProjection, convertCoord} from "./geo.ts";
import {gpsCandidates, gpsFields} from "./gps.ts";
import {gpsOwner} from "./gpsReader.ts";
import {overlaySources, navLayers, hitMarker} from "./navigation.ts";
import {getLang, setLang, t} from "../i18n.ts";

const aircraft = {topic:"/a/state",id:1,encoding:"json",schemaName:"traxis.pro.quad-flight",paths:["lat","lon","heading_deg","groundspeed_mps"]};
const ais = {topic:"/b/ais/targets",id:2,encoding:"json",schemaName:"ais.Targets"};
const own = {topic:"/b/gps",id:3,encoding:"json",paths:["lat","lon"]};
const frames = (times:number[])=>times.map(t=>({t,data:sample("harbor-ais",t)}));

test("navigation overlays stay in their GPS device scope, with explicit opt-out and AIS-only support",()=>{
  const channels=[aircraft,ais,own];
  assert.deepEqual(overlaySources(channels,aircraft,{}).pool,[aircraft]);
  assert.deepEqual(overlaySources(channels,own,{}).pool,[ais]);
  assert.deepEqual(overlaySources(channels,undefined,{}).pool,[]);
  assert.deepEqual(overlaySources([ais],undefined,{}).pool,[ais]);
  assert.deepEqual(overlaySources([ais],undefined,{unbound:true}).pool,[]);
  assert.deepEqual(overlaySources(channels,own,{mapShips:false}).pool,[]);
  assert.deepEqual(overlaySources(channels,aircraft,{mapMission:false,mapFootprint:false}).pool,[]);
  assert.deepEqual(gpsCandidates([{...aircraft,paths:["home.lat","home.lon"]}]),[]);
  assert.deepEqual(gpsCandidates([{...aircraft,topic:"/a/fmu/out/home_position"}]),[]);
  assert.equal(gpsFields(aircraft).speed,"groundspeed_mps");
});

test("computed extension metadata cannot repeatedly reset a map subscription",()=>{
  const source={kind:"ext",get info(){return {};}};
  assert.notEqual(source.info,source.info);
  assert.equal(gpsOwner(source),source);
  const info={};
  assert.equal(gpsOwner({kind:"xvp",info}),info);
  assert.equal(gpsOwner(null),null);
});

test("Map markers use the selected language without changing mission IDs", context=>{
  const initial=getLang();
  context.after(()=>setLang(initial));
  for(const lang of ["zh","en"] as const) {
    setLang(lang);
    const view=navLayers(sample("fixed-wing",14),[],14,{},"wgs84",3);
    assert.equal(view.markers[0].id,"wp:1");
    assert.equal(view.markers[0].label,t("map.waypoint")+" 1");
    assert.equal(view.markers.at(-1)?.id,"home");
    assert.equal(view.markers.at(-1)?.label,t("map.homePosition"));
  }
});

test("flight overlay respects CRS, independent layer switches and a valid ground model",()=>{
  const data=sample("fixed-wing",14);
  const view=navLayers(data,[],14,{},"wgs84",3);
  assert.equal(view.markers.length,7);
  assert.equal(view.footprint.length,4);
  assert.equal(view.markers.at(-1)?.id,"home");
  const projection=mapProjection({...data.home,bearing:83,zoom:18},500,500);
  assert.equal(hitMarker(projection,view,250,250),"home");
  assert.equal(hitMarker(projection,view,-400,-400),"");
  assert.equal(navLayers({...data,ground_plane_m:null},[],14,{},"wgs84",3).footprint.length,0);
  const off=navLayers(data,[],14,{mapMission:false,mapFootprint:false},"wgs84",3);
  assert.deepEqual(off.markers,[]);
  assert.deepEqual(off.footprint,[]);
  const home={lat:33,lon:120};
  const route=navLayers({home,waypoints:[home,{lat:NaN,lon:0},home]},[],0,{},"gcj02",1);
  assert.deepEqual(route.route[0],convertCoord(home,"wgs84","gcj02"));
  assert.deepEqual(route.route[1],undefined);
  assert.deepEqual(route.markers.map(p=>p.id),["wp:1","wp:3","home"]);
});

test("AIS histories never see future, duplicate, invalid, missing or stale fixes as continuous measurements",()=>{
  const history=frames([4,5,6,6,9,10,11,12,13,16]);
  history[6].data.targets=[];
  const now=navLayers(sample("harbor-ais",15),history,15,{},"wgs84",2);
  assert.equal(now.trails.size,2);
  const trail=now.trails.get("000000021")!;
  assert.deepEqual(trail.map(p=>p.t),[5,6,9,10,12,13]);
  assert.deepEqual(trail.map(p=>p.breakBefore),[true,false,true,false,true,false]);
  const expired=navLayers(sample("harbor-ais",25),frames([21,22,23,24,25]),25,{},"wgs84",2);
  assert.deepEqual([...expired.trails.keys()],["000000034"]);
  const missing=navLayers({},history,15,{},"wgs84",3);
  assert.equal(missing.markers.length,0);
  assert.equal(missing.trails.size,0);
});
