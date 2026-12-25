import { test } from "node:test";
import assert from "node:assert/strict";
import { degrees, distanceMeters, gapSeconds, mapSources, speedMps, stale, system } from "./config.ts";

const gps={topic:"/gps",id:4,encoding:"cdr",schemaName:"sensor_msgs/NavSatFix"};
const loc={topic:"/loc",id:9,encoding:"protobuf",schemaName:"foxglove.LocationFix"};
const map={id:"map-1",type:"map",bindId:null} as const;
const point={lat:0,lon:179.99999,t:1,speed:18,heading:-Math.PI/2};

test("saved topics survive reordered channel ids, including comparison sources",()=>{
  const settings={mapPrimary:{topic:"/loc"},mapExtra:[{channel:9,topic:"/gps",fields:{lat:"  pos.lat  ",quality:""}}]};
  const [a,b]=mapSources({...map,bindId:4,settings},[gps,loc]);
  assert.equal(a.binding.channel,9);
  assert.equal(b.binding.channel,4);
  assert.deepEqual(b.binding.fields,{lat:"pos.lat",quality:""});
  assert.equal(degrees(point,a),270);
  const missing=mapSources({...map,bindId:4,settings},[gps])[0];
  assert.equal(missing.ch,undefined);
  const ambiguous=mapSources({...map,bindId:4,settings},[loc,{...loc,id:8}])[0];
  assert.equal(ambiguous.ch,undefined);
});

test("unbinding and imported settings do not select unrelated streams",()=>{
  assert.equal(mapSources(map,[gps])[0].ch,gps);
  assert.equal(mapSources({...map,settings:{unbound:true}},[gps])[0].ch,undefined);
  assert.equal(system("__proto__"),"wgs84");
  const settings={mapPrimary:{fields:{lat:123},crs:"bad",speedUnit:"kmh"},mapExtra:Array(100).fill(null)};
  const rows=mapSources({...map,settings},[gps]);
  assert.equal(rows.length,8);
  assert.equal(rows[0].binding.fields,undefined);
  assert.equal(rows[0].binding.crs,"wgs84");
  assert.equal(speedMps(point,rows[0]),5);
  assert.equal(speedMps(undefined,rows[0]),undefined);
  assert.equal(degrees(undefined,rows[0]),undefined);
});

test("age or an explicit loss of fix suppresses comparison, even across the date line",()=>{
  assert.equal(stale(point,4,3),false);
  assert.equal(stale(point,5,3),true);
  assert.equal(stale({...point,invalidAfter:3},3,50),true);
  assert.equal(gapSeconds("1"),3);
  assert.equal(gapSeconds(Infinity),3);
  assert.ok(Math.abs(distanceMeters(point,{...point,lon:-179.99999})-2.224)<.01);
});
