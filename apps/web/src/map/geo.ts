/** Geographic coordinates in degrees. Bearings are clockwise from north.
 * Screen projection and interaction distances are in CSS pixels. */
export type CoordSystem = "wgs84" | "gcj02" | "bd09";
export interface LatLon { lat: number; lon: number }
export interface MapView extends LatLon { zoom: number; bearing: number }
export interface TrackPosition extends LatLon { breakBefore?: boolean }
export interface TimedPosition extends TrackPosition { t: number }

const RAD = Math.PI / 180;
const EARTH = 6378137;
const MAX_LAT = Math.atan(Math.sinh(Math.PI)) / RAD;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const mapZoom = (zoom: number) => clamp(zoom, 0, 22);
export const worldSize = (zoom: number) => 256 * 2 ** mapZoom(zoom);
const wrapped = (x: number) => x - Math.round(x);
const worldX = (lon: number) => lon / 360 + .5;
const worldY = (lat: number) => .5 - Math.asinh(Math.tan(clamp(lat, -MAX_LAT, MAX_LAT) * RAD)) / (2 * Math.PI);
function degrees(x: number, y: number): LatLon {
  return {lon: (x - Math.floor(x) - .5) * 360, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * clamp(y, 0, 1)))) / RAD};
}
export function validCoord({lat, lon}: LatLon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

// GCJ-02 is an approximate display transform, not a survey correction. Do not
// infer the input datum from coordinates. Keep raw values in the data source.
function toGcj(p: LatLon): LatLon {
  if (p.lon < 72.004 || p.lon > 137.8347 || p.lat < .8293 || p.lat > 55.8271) return p;
  const x = p.lon - 105, y = p.lat - 35;
  const wave = (t: number) => Math.sin(Math.PI * t) * 2 / 3;
  const ripple = 20 * (wave(6*x) + wave(2*x));
  const root = Math.sqrt(Math.abs(x));
  const dy = -100 + 2*x + 3*y + .2*y*y + .1*x*y + .2*root + ripple
    + 20*wave(y) + 40*wave(y/3) + 160*wave(y/12) + 320*wave(y/30);
  const dx = 300 + x + 2*y + .1*x*x + .1*x*y + .1*root + ripple
    + 20*wave(x) + 40*wave(x/3) + 150*wave(x/12) + 300*wave(x/30);
  const a = 6378245, e2 = .006693421622965943;
  const phi = p.lat*RAD, q = 1-e2*Math.sin(phi)**2;
  const normal = a / Math.sqrt(q), meridian = normal * (1-e2) / q;
  return {lat:p.lat+dy/(meridian*RAD), lon:p.lon+dx/(normal*Math.cos(phi)*RAD)};
}

function toBd({lat, lon}: LatLon): LatLon {
  const k = 3000*RAD;
  const r = Math.hypot(lon, lat) + .00002*Math.sin(k*lat);
  const theta = Math.atan2(lat,lon) + .000003*Math.cos(k*lon);
  return {lat:r*Math.sin(theta)+.006, lon:r*Math.cos(theta)+.0065};
}

function inverse(target: LatLon, forward: (p:LatLon)=>LatLon) {
  let {lat,lon}=target;
  for (let i=0;i<8;i++) {
    const value=forward({lat,lon});
    const dy=target.lat-value.lat, dx=target.lon-value.lon;
    lat+=dy;
    lon+=dx;
    if (Math.abs(dx)+Math.abs(dy)<1e-10) break;
  }
  return {lat,lon};
}

export function convertCoord(point: LatLon, from: CoordSystem, to: CoordSystem): LatLon {
  if (from===to || !validCoord(point)) return point;
  const gcj = from==="wgs84" ? toGcj(point) : from==="bd09" ? inverse(point,toBd) : point;
  return to==="wgs84" ? inverse(gcj,toGcj) : to==="bd09" ? toBd(gcj) : gcj;
}

/** Fit the smaller wrapped extent, including routes spanning the date line. */
export function fitMap(points: readonly LatLon[], width: number, height: number, padding=36): MapView|null {
  let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity;
  for (const p of points) {
    if (!validCoord(p)) continue;
    const x=worldX(p.lon), y=worldY(p.lat);
    left=Math.min(left,x); right=Math.max(right,x);
    top=Math.min(top,y); bottom=Math.max(bottom,y);
  }
  if (!Number.isFinite(left) || !(width>0 && height>0)) return null;
  if (right-left>.5) {
    // Only wrap when this produces a tighter view.
    let a=Infinity,b=-Infinity;
    for (const p of points) if (validCoord(p)) {
      const x=wrapped(worldX(p.lon));
      a=Math.min(a,x); b=Math.max(b,x);
    }
    if (b-a<right-left) { left=a; right=b; }
  }
  const span=Math.min(Math.max(width*.25,width-2*padding)/(right-left),Math.max(height*.25,height-2*padding)/(bottom-top));
  return {...degrees((left+right)/2,(top+bottom)/2),zoom:mapZoom(Math.min(19,Math.log2(span/256))),bearing:0};
}

export function mapProjection(view: MapView, width: number, height: number) {
  const size=worldSize(view.zoom), centerX=worldX(view.lon), centerY=worldY(view.lat);
  const rotation=view.bearing*RAD, c=Math.cos(rotation), s=Math.sin(rotation);
  const mercatorAt=(x:number,y:number)=>{
    const u=(x-width/2)/size, v=(y-height/2)/size;
    return {x:centerX+c*u-s*v, y:centerY+s*u+c*v};
  };
  function unproject(x:number, y:number) {
    const p=mercatorAt(x,y);
    return degrees(p.x,p.y);
  }
  function project(p: LatLon) {
    const dx=wrapped(worldX(p.lon)-centerX)*size, dy=(worldY(p.lat)-centerY)*size;
    return {x:width/2+c*dx+s*dy, y:height/2-s*dx+c*dy};
  }
  function pan(dx:number,dy:number):MapView {
    return {...view,...unproject(width/2-dx,height/2-dy)};
  }
  function zoomAt(delta:number,x=width/2,y=height/2):MapView {
    const zoom=mapZoom(view.zoom+delta);
    const p=mercatorAt(x,y), ratio=size/worldSize(zoom);
    return {...view,zoom,...degrees(p.x+(centerX-p.x)*ratio,p.y+(centerY-p.y)*ratio)};
  }
  return {project,unproject,pan,zoomAt,mercatorAt,size,rotation,centerX,centerY,
    metersPerPixel:2*Math.PI*EARTH*Math.cos(clamp(view.lat,-MAX_LAT,MAX_LAT)*RAD)/size};
}
export type MapProjection = ReturnType<typeof mapProjection>;

/** Radial distance reduction in projected pixels. Keep both endpoints of
 * every connected run. The source array remains intact for seek and analysis. */
export function simplifyTrack(points: readonly TrackPosition[], zoom: number, tolerance=1):number[] {
  const result:number[]=[];
  const threshold=(Math.max(0,tolerance)/worldSize(zoom))**2;
  let last=-1,x=0,y=0;
  for (let i=0;i<points.length;i++) {
    const p=points[i];
    const valid=validCoord(p);
    if (p.breakBefore || !valid) {
      if (last!==-1 && last<i-1) result.push(i-1);
      last=-1;
      if (!valid) continue;
    }
    const u=worldX(p.lon),v=worldY(p.lat);
    if (last!==-1 && wrapped(u-x)**2+(v-y)**2<threshold) continue;
    last=i; x=u; y=v;
    result.push(i);
  }
  if (last!==-1 && last<points.length-1) result.push(points.length-1);
  return result;
}

export interface TrackHit { t:number; index:number; distance:number }

/** Hit-test the original polyline, not its display LOD. Equal-distance
 * crossings and stops prefer the pass near the current playhead. */
export function nearestTrackHit(points:readonly TimedPosition[], projection:MapProjection,
  x:number,y:number,radius=12,preferredIndex=0):TrackHit|null {
  const pos=projection.mercatorAt(x,y);
  let bestDist=(radius/projection.size)**2, bestIndex=-1, bestTime=0;
  let previousX=0,previousY=0,connected=false;
  for (let i=0;i<points.length;i++) {
    const p=points[i];
    if (!validCoord(p) || !Number.isFinite(p.t)) {connected=false;continue;}
    const px=wrapped(worldX(p.lon)-pos.x), py=worldY(p.lat)-pos.y;
    const edge=connected && !p.breakBefore;
    const dx=edge?wrapped(previousX-px):0, dy=edge?previousY-py:0;
    const len=dx*dx+dy*dy;
    const f=len>0?clamp(-(px*dx+py*dy)/len,0,1):0;
    const d=(px+f*dx)**2+(py+f*dy)**2;
    const index=f>.5?i-1:i;
    if (d<bestDist || d===bestDist && (bestIndex<0 || Math.abs(index-preferredIndex)<Math.abs(bestIndex-preferredIndex))) {
      bestIndex=index;
      bestDist=d;
      bestTime=f>0 ? p.t+Math.round((points[i-1].t-p.t)*f) : p.t;
    }
    previousX=px; previousY=py; connected=true;
  }
  return bestIndex<0 ? null : {index:bestIndex,t:bestTime,distance:Math.sqrt(bestDist)*projection.size};
}
export function nearestTrackIndex(...args:Parameters<typeof nearestTrackHit>) {
  return nearestTrackHit(...args)?.index ?? -1;
}
export function nearestTrackTime(...args:Parameters<typeof nearestTrackHit>) {
  return nearestTrackHit(...args)?.t ?? null;
}
