import { mapProjection, validCoord, type MapView } from "./geo.ts";

export type TileKind = "none" | "standard" | "dark" | "satellite" | "custom" | "local";
export interface TileOptions {
  kind: TileKind;
  reuse?:boolean;
  template?: string;
  files?: Map<string, File>;
  opacity?: number;
  labels?: string;
}
export interface TileStatus { drawn: number; pending: number; failed: number; invalid: boolean }

const streets="https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const imagery="https://gibs.earthdata.nasa.gov/wmts/epsg3857/std/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpg";
export function tileCredit(kind:TileKind) {
  if (kind==="standard" || kind==="dark") return "© OpenStreetMap contributors";
  if (kind==="satellite") return "NASA GIBS · Blue Marble";
  return "";
}
export function tileCreditUrl(kind:TileKind) {
  if (kind==="standard" || kind==="dark") return "https://www.openstreetmap.org/copyright";
  if (kind==="satellite") return "https://www.earthdata.nasa.gov/data/tools/gibs";
  return "";
}

/** Directory handles stay in memory. Never turn a missing local tile into
 * a network fallback, or use a relative file name as a remote URL. */
export function localTiles(files: FileList | readonly File[]) {
  const index=new Map<string,File>();
  for (const file of Array.from(files)) {
    const parts=/(?:^|\/)(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.(?:png|jpe?g|webp|avif)$/i
      .exec((file.webkitRelativePath || file.name).replaceAll("\\","/"));
    if (!parts) continue;
    const [,z,x,y]=parts.map(Number);
    if (z<=22 && x<2**z && y<2**z) index.set([z,x,y].join("/"),file);
  }
  return index;
}

export function validTileTemplate(template:string) {
  if (!["{z}","{x}","{y}"].every(key=>template.includes(key))) return false;
  const probe=template.replaceAll(/{[zxy]}/g,"0");
  if (/[{}]/.test(probe)) return false;
  try {
    const url=new URL(probe,globalThis.location?.href);
    return ["http:","https:"].includes(url.protocol) && !url.username && !url.password;
  } catch {return false;}
}

type Source=string|File;
type Listener=()=>void;
interface Tile {
  users:Set<Listener>;
  controller?:AbortController;
  bitmap?:ImageBitmap;
  retryAt?:number;
  noStore?:boolean;
  idleOwner?:Listener;
}

// Deduplicate image decoding and fetches across panels. A file's identity,
// not its name, determines the cache key when two directories share a path.
const cache=new Map<Source,Tile>();
const queue=new Set<Source>();
const concurrency=6, maxIdleBytes=32*1024*1024, maxIdleEntries=128;
let active=0;
function trim() {
  let idleBytes=0;
  const idle:Source[]=[];
  for (const [key,tile] of cache) {
    if (tile.users.size) continue;
    idle.push(key);
    if (tile.bitmap) idleBytes+=tile.bitmap.width*tile.bitmap.height*4;
  }
  const purge=idle.length===cache.size;
  for (let i=0;i<idle.length;i++) {
    if (!purge && idleBytes<=maxIdleBytes && idle.length-i<=maxIdleEntries) break;
    const bitmap=cache.get(idle[i])?.bitmap;
    if (bitmap) {
      idleBytes-=bitmap.width*bitmap.height*4;
      bitmap.close();
    }
    cache.delete(idle[i]);
  }
}

async function decode(key:Source,signal:AbortSignal,entry:Tile) {
  let blob: Blob;
  if (typeof key==="string") {
    const response=await fetch(key,{signal,credentials:"omit",referrerPolicy:"strict-origin",redirect:"error"});
    if (!response.ok || Number(response.headers.get("Content-Length"))>8*1024*1024) throw Error();
    entry.noStore=/\b(?:private|no-store|no-cache|max-age\s*=\s*0)\b/i.test(response.headers.get("Cache-Control")??"");
    blob=await response.blob();
  } else blob=key;
  if (signal.aborted || blob.size>8*1024*1024) throw Error();
  const bitmap=await createImageBitmap(blob);
  if (signal.aborted || !bitmap.width || !bitmap.height || bitmap.width>1024 || bitmap.height>1024) {
    bitmap.close();
    throw Error();
  }
  return bitmap;
}

function pump() {
  for (const key of queue) {
    if (active>=concurrency) break;
    queue.delete(key);
    const entry=cache.get(key);
    if (!entry?.users.size) continue;
    const controller=new AbortController();
    entry.controller=controller;
    active++;
    void decode(key,controller.signal,entry).then(bitmap=>{
      if (controller.signal.aborted) bitmap.close();
      else entry.bitmap=bitmap;
    },()=>{entry.retryAt=Date.now()+30_000;}).finally(()=>{
      active--;
      entry.controller=undefined;
      pump();
      if (!controller.signal.aborted) for (const notify of [...entry.users]) notify();
    });
  }
}

function acquire(key:Source,notify:Listener) {
  let entry=cache.get(key);
  if (!entry) {
    entry={users:new Set()};
    queue.add(key);
  } else {
    cache.delete(key); // refresh LRU
    if (entry.retryAt && entry.retryAt<=Date.now()) {
      entry.retryAt=undefined;
      queue.add(key);
    }
  }
  entry.idleOwner=undefined;
  entry.users.add(notify);
  cache.set(key,entry);
  return entry;
}
function release(key:Source,notify:Listener,reuse:boolean) {
  const entry=cache.get(key);
  if (!entry?.users.delete(notify) || entry.users.size) return;
  // Never retain token-bearing URLs or private/no-store responses off screen.
  const sensitive=typeof key==="string"&&(key.includes("?")||key.startsWith("https://t0.tianditu.gov.cn/"));
  if (!reuse || !entry.bitmap || entry.noStore || sensitive || entry.controller || queue.has(key)) {
    queue.delete(key);
    entry.controller?.abort();
    entry.bitmap?.close();
    cache.delete(key);
  } else entry.idleOwner=notify;
}

const levels=new WeakMap<Map<string,File>,number[]>();
function localLevel(files: Map<string,File>,zoom:number) {
  let available=levels.get(files);
  if (!available) {
    const unique=new Set<number>();
    for (const key of files.keys()) unique.add(Number(key.slice(0,key.indexOf("/"))));
    available=[...unique].sort((a,b)=>b-a);
    levels.set(files,available);
  }
  return available.find(z=>z<=zoom) ?? available.at(-1) ?? zoom;
}

/** The caller owns network consent. Use kind=none until a user selects a
 * network source, including when opening an imported layout. */
export class TileLayer {
  private visible=new Set<Source>();
  private redraw?: Listener;
  private readonly notify=()=>this.redraw?.();
  private scope?:string|Map<string,File>;
  private update(keys:Set<Source>,scope?:string|Map<string,File>) {
    const reuse=scope!==undefined&&scope===this.scope;
    // Release this panel's idle entries immediately when replacing the file
    // directory, opting out or closing. Other panels keep their visible tiles.
    if(!reuse&&this.scope!==undefined){
      for(const [key,tile] of cache)if(tile.idleOwner===this.notify){
        tile.bitmap?.close();
        cache.delete(key);
      }
    }
    this.scope=scope;
    let released=false;
    for (const old of this.visible) if (!keys.has(old)) {
      release(old,this.notify,reuse&&keys.size>0);
      released=true;
    }
    this.visible=keys;
    if (released) trim();
    pump();
  }
  dispose() {
    this.redraw=undefined;
    this.update(new Set());
  }
  draw(ctx:CanvasRenderingContext2D, view:MapView, width:number, height:number, options:TileOptions, redraw:Listener):TileStatus {
    const {kind,files,opacity=1}=options;
    const template=kind==="standard" || kind==="dark" ? streets : kind==="satellite" ? imagery : options.template?.trim();
    const status={drawn:0,pending:0,failed:0,invalid:false};
    if (kind==="none" || !(opacity>0) || !(width>0 && height>0)) {
      this.dispose();
      return status;
    }
    const local=kind==="local";
    if (!validCoord(view) || ![width,height,view.zoom,view.bearing].every(Number.isFinite) ||
        (local ? !files?.size : !template || !validTileTemplate(template))) {
      this.dispose();
      return {...status,invalid:true};
    }
    this.redraw=redraw;
    const keys=new Set<Source>();
    const p=mapProjection(view,width,height);
    const corners=[[0,0],[width,0],[width,height],[0,height]].map(([x,y])=>p.mercatorAt(x,y));
    const xs=corners.map(pt=>pt.x), ys=corners.map(pt=>pt.y);
    const maxZoom=options.labels ? 18 : kind==="satellite" ? 8 : kind==="custom" || local ? 22 : 19;
    const requested=Math.floor(Math.max(options.labels?1:0, Math.min(maxZoom,view.zoom)));
    let z=local ? localLevel(files!,requested) : requested;
    const range=(zoom:number)=>{
      const n=2**zoom;
      return {
        n, x0:Math.floor(Math.min(...xs)*n), x1:Math.ceil(Math.max(...xs)*n)-1,
        y0:Math.max(0,Math.floor(Math.min(...ys)*n)), y1:Math.min(n-1,Math.ceil(Math.max(...ys)*n)-1),
      };
    };
    let bounds=range(z);
    // Bound work at extreme window sizes, retaining exact projected scale.
    while ((bounds.x1-bounds.x0+1)*(bounds.y1-bounds.y0+1)>160) {
      const lower=local ? localLevel(files!,z-1) : z-1;
      if (!z || lower>=z) {
        this.dispose();
        return {...status,failed:1};
      }
      z=lower;
      bounds=range(z);
    }
    const {n,x0,x1,y0,y1}=bounds;
    const side=p.size/n;
    const c=Math.cos(p.rotation),s=Math.sin(p.rotation);
    const half=side*(Math.abs(c)+Math.abs(s))/2;
    ctx.save();
    try {
      ctx.translate(width/2,height/2);
      ctx.rotate(-p.rotation);
      ctx.globalAlpha*=Math.min(1,opacity);
      if (kind==="dark") ctx.filter="invert(95%) hue-rotate(180deg) saturate(60%)";
      for (let col=x0;col<=x1;col++) for (let row=y0;row<=y1;row++) {
        const dx=(col-p.centerX*n)*side,dy=(row-p.centerY*n)*side;
        const cx=dx+side/2,cy=dy+side/2;
        // No offscreen prefetch at the corners of a rotated map.
        if (Math.abs(c*cx+s*cy)>=width/2+half || Math.abs(c*cy-s*cx)>=height/2+half) continue;
        const x=((col%n)+n)%n;
        const key=local ? files!.get([z,x,row].join("/")) :
          template!.replaceAll("{z}",String(z)).replaceAll("{x}",String(x)).replaceAll("{y}",String(row));
        if (!key) {status.failed++; continue;}
        const sources:Source[]=[key];
        if(options.labels)sources.push(options.labels.replaceAll("{z}",String(z)).replaceAll("{x}",String(x)).replaceAll("{y}",String(row)));
        for(const source of sources){
          keys.add(source);
          const tile=acquire(source,this.notify);
          if (tile.bitmap) {
            ctx.drawImage(tile.bitmap,dx,dy,side+.4,side+.4);
            status.drawn++;
          } else if (tile.retryAt) status.failed++;
          else status.pending++;
        }
      }
    } finally {
      ctx.restore();
      this.update(keys,options.reuse===false?undefined:local?files:template);
    }
    return status;
  }
}
