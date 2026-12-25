import assert from "node:assert/strict";
import { test } from "node:test";
import {
  convertCoord, fitMap, mapProjection, nearestTrackHit, nearestTrackIndex, nearestTrackTime,
  simplifyTrack, type LatLon, type MapView,
} from "./geo.ts";

const close=(a:number,b:number,eps=1e-8)=>assert.ok(Math.abs(a-b)<eps, [a,b].join(" ≠ "));
const same=(a:LatLon,b:LatLon)=>{close(a.lat,b.lat);close(a.lon,b.lon);};
const center={lat:39.915,lon:116.404};
const view:MapView={...center,zoom:14,bearing:90};

test("WGS84, GCJ-02 and BD-09 forward values and round trips",()=>{
  // Reference values: https://www.vjmap.com/en/guide/webmap.html
  same(convertCoord(center,"wgs84","gcj02"),{lat:39.91640428150164,lon:116.41024449916938});
  same(convertCoord(center,"gcj02","bd09"),{lat:39.92133699351021,lon:116.41036949371029});
  for (const crs of ["bd09","gcj02","wgs84"] as const) {
    same(convertCoord(convertCoord(center,"wgs84",crs),crs,"wgs84"),center);
  }
  const outside={lat:-33.6,lon:151};
  same(convertCoord(outside,"wgs84","gcj02"),outside);
  assert.ok(Number.isNaN(convertCoord({lat:NaN,lon:1},"wgs84","bd09").lat));
});

test("rotated projection, panning and pointer anchored zoom keep geometry aligned",()=>{
  const p=mapProjection(view,640,360);
  const ahead=p.project({...center,lon:center.lon+.005});
  close(ahead.x,320);
  assert.ok(ahead.y<180);
  const target={lat:center.lat-.003,lon:center.lon+.005};
  const loc=p.project(target);
  same(p.unproject(loc.x,loc.y),target);
  const moved=mapProjection(p.pan(120,-44),640,360).project(target);
  close(moved.x,loc.x+120);close(moved.y,loc.y-44);
  const zoomed=mapProjection(p.zoomAt(1.45,loc.x,loc.y),640,360);
  same(zoomed.unproject(loc.x,loc.y),target);
  assert.ok(zoomed.metersPerPixel<p.metersPerPixel);
  assert.equal(p.zoomAt(-99).zoom,0);
  assert.equal(p.zoomAt(99).zoom,22);
});

test("fit skips invalid coordinates and uses the small extent across the date line",()=>{
  assert.equal(fitMap([],500,250),null);
  assert.equal(fitMap([{lat:91,lon:1}],500,250),null);
  assert.equal(fitMap([center],0,150),null);
  const single=fitMap([center],640,300)!;
  same(single,center);
  assert.ok(Number.isFinite(single.zoom));
  const route=[{lat:1,lon:179.9,t:10},{lat:1,lon:-179.9,t:20}];
  const fit=fitMap(route,800,500)!;
  close(Math.abs(fit.lon),180);
  const p=mapProjection(fit,800,500);
  close(p.project(route[0]).x,36);
  close(p.project(route[1]).x,764);
  assert.equal(nearestTrackTime(route,p,400,250),15);
});

test("display reduction preserves both sides of gaps, singletons and precise source hit tests",()=>{
  const p=mapProjection(view,800,500);
  const times=[100,110,900,920,980,1000,1234];
  const points=[0,.1,.6,10,10.1,10.5,12].map((dx,i)=>({
    ...p.unproject(400+dx,250), t:times[i], breakBefore:i===3 || i===6,
  }));
  assert.deepEqual(simplifyTrack(points,view.zoom),[0,2,3,5,6]);
  assert.deepEqual(simplifyTrack(points,view.zoom+5),[0,1,2,3,4,5,6]);
  assert.deepEqual(simplifyTrack([],9),[]);
  assert.equal(nearestTrackIndex(points,p,400.1,250),1);
  assert.equal(nearestTrackTime(points,p,400.35,250),505);
  assert.equal(nearestTrackTime(points,p,405,250,1),null);
  assert.equal(nearestTrackIndex(points,p,0,0),-1);
  assert.equal(nearestTrackHit([],p,400,250),null);
  assert.equal(nearestTrackTime(points,p,412,250),1234);
});

test("when the route doubles back, use the pass near the current playback time",()=>{
  const p=mapProjection(view,400,300);
  const points=[80,200,300,200,80].map((x,i)=>({...p.unproject(x,150),t:i*1e9}));
  assert.equal(nearestTrackIndex(points,p,200,150,12,4),3);
  assert.equal(nearestTrackIndex(points,p,200,150,12,0),1);
  const gap=[points[0],{...points[1],lat:NaN},points[2]];
  assert.equal(nearestTrackTime(gap,p,200,150,2),null);
});
