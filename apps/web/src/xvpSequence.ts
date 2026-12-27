import { getLang, localWords } from "./i18n";
import { openXvpBundle, openXvpDirPackage, type LoadedPackage, type PackageInfo } from "./loader";
import { loadXvModule } from "./wasm";
import { setResolver } from "./xfetch";
import { boundedBody } from "./rangeResponse";
import { mcapParts } from "./mcapSequence";
import { readLocalBytes, type McapPosition, type McapWindow } from "./remoteMcap";
import words from "./timeline/sequenceWords.json";

const owners = new WeakMap<PackageInfo,XvpSequence>();
const MAX_FILES = 256;
let session = 0;
type Part = {url:string; start:bigint; end:bigint; fingerprint:string};
type Page = {loaded:LoadedPackage; info:McapWindow; key:string};
type Channel = {id:number; count:number; topic:string; encoding:string; trackId:number; kind:string; schemaName:string; paths:string[]};
const error = (reason:keyof typeof words.en) => new Error(localWords(words[getLang()])[reason]);
function release(loaded:LoadedPackage) {
  (loaded.pkg as {free?:()=>void}).free?.();
}

async function manifest(url:string,signal:AbortSignal) {
  const base = new URL(url,location.href);
  if (!/^https?:$/.test(base.protocol) || base.username || base.password) throw error("manifest");
  const res = await fetch(base,{signal,redirect:"error",credentials:"omit",cache:"no-store"});
  if (!res.ok || !res.body) throw error("manifest");
  const doc = JSON.parse(new TextDecoder().decode(await boundedBody(res.body,128*1024)));
  if (doc?.format!=="traxis-sequence/1" || !Array.isArray(doc.segments) ||
      !doc.segments.length || doc.segments.length>MAX_FILES) throw error("manifest");
  const urls:string[] = doc.segments.map((path:unknown)=>{
    if (typeof path!=="string" || !path || /[?#\\:]/.test(path) || path.startsWith("/")) throw error("manifest");
    const child = new URL(path,base);
    if (child.origin!==base.origin || !child.pathname.startsWith(new URL(".",base).pathname) ||
        /%(?:2e|2f|5c|25)/i.test(child.pathname) || !/(\.xvp|\/)$/i.test(child.pathname)) throw error("manifest");
    return child.href.replace(/\/$/,"");
  });
  if (new Set(urls).size!==urls.length) throw error("overlap");
  return urls;
}

function local(files:readonly File[]) {
  const base = "local:sequence/"+(++session)+"/";
  const table = new Map(files.map((file,i)=>[base+i+".xvp",file]));
  setResolver(async (url,init)=>{
    const file=table.get(url);
    if (!file) return null;
    const suffix = /^bytes=-(\d+)$/.exec(init.rangeHeader??"");
    const start = suffix ? Math.max(0,file.size-Number(suffix[1])) : init.range?.[0]??0;
    const end = Math.min(file.size,(init.range?.[1]??Infinity)+1);
    if(start>=end) return null;
    return {
      ok:true, status:init.rangeHeader?206:200, length:end-start, networkBytes:0,
      contentRange:init.rangeHeader?"bytes "+start+"-"+(end-1)+"/"+file.size:"",
      arrayBuffer:async()=>init.method==="HEAD"?new ArrayBuffer(0):
        (await readLocalBytes(file.slice(start,end),init.signal??new AbortController().signal)).buffer,
    };
  });
  return {urls:[...table.keys()],clear:()=>table.clear()};
}

async function read(url:string,signal:AbortSignal) {
  const mod = loadXvModule();
  if (/\.xvp$/i.test(url)) {
    const bundle=await openXvpBundle(url,mod,signal);
    if (bundle) return bundle;
    if (url.startsWith("local:")) throw error("manifest");
  }
  return openXvpDirPackage(url,(await mod).XvpPackage,signal);
}

function describe(loaded:LoadedPackage) {
  const bytes=loaded.indexBytes!;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const start=view.getBigUint64(20,true),end=view.getBigUint64(28,true);
  const channels:Channel[]=JSON.parse(loaded.pkg.channels_json());
  const schema=JSON.stringify(channels.sort((a,b)=>a.id-b.id).map(c=>
    [c.id,c.topic,c.trackId,c.kind,c.encoding,c.schemaName,c.paths]));
  // Detect replacement between the initial scan and revisiting this index.
  let h=2166136261;
  for(const byte of bytes) h=Math.imul(h^byte,16777619);
  return {start,end,schema,channels,fingerprint:[start,end,bytes.length,h].join("/")};
}

export class XvpSequence {
  private parts:Part[]=[];
  private schema?:string;
  private counts=new Map<number,number>();
  private warm?:{index:number;controller:AbortController;promise:Promise<LoadedPackage|undefined>};
  private lifetime=new AbortController();
  private key="";
  private clearFiles?:()=>void;
  private single?:LoadedPackage;
  get count(){return this.parts.length;}

  static async open(source:string|File,signal:AbortSignal) {
    const xs=new XvpSequence();
    const files=typeof source==="string"?null:mcapParts(source)??[source];
    if(files && files.length>MAX_FILES) throw error("manifest");
    const localFiles=files?local(files):undefined;
    xs.clearFiles=localFiles?.clear;
    const urls=localFiles?.urls??await manifest(String(source),signal);
    const identity=files?JSON.stringify(files.map(f=>[f.name,f.size,f.lastModified])):String(source);
    try {
      for(const url of urls) {
        signal.throwIfAborted();
        const loaded=await read(url,signal);
        try {
          const {start,end,schema,channels,fingerprint}=describe(loaded);
          if (end<start) throw error("manifest");
          if (xs.schema!==undefined && schema!==xs.schema) throw error("xvpChannels");
          xs.schema=schema;
          for(const c of channels) xs.counts.set(c.id,(xs.counts.get(c.id)??0)+c.count);
          xs.parts.push({url,start,end,fingerprint});
          if(urls.length===1) xs.single=loaded;
        } finally { if(xs.single!==loaded) release(loaded); }
      }
      xs.parts.sort((a,b)=>a.start<b.start?-1:a.start>b.start?1:0);
      if (xs.parts.some((p,i)=>i>0 && p.start<=xs.parts[i-1].end)) throw error("overlap");
      const key=identity+xs.parts.map(p=>p.fingerprint).join(",");
      // Stable across reopens, independent of the order in the file picker.
      let a=0,b=0;
      for (let i=0;i<key.length;i++) {a=Math.imul(a^key.charCodeAt(i),16777619); b=Math.imul(b,31)+key.charCodeAt(i);}
      xs.key=files?"mem:local/xvp-"+(a>>>0).toString(36)+"-"+(b>>>0).toString(36):String(source);
      return xs;
    } catch(e) { xs.dispose(); throw e; }
  }

  private async load(i:number,signal:AbortSignal) {
    this.lifetime.signal.throwIfAborted();
    const p=this.parts[i];
    if(!p) throw error("manifest");
    const loaded=await read(p.url,signal);
    try {
      signal.throwIfAborted();
      this.lifetime.signal.throwIfAborted();
      const d=describe(loaded);
      if(d.fingerprint!==p.fingerprint || this.schema!==d.schema) throw error("xvpChannels");
      return loaded;
    } catch(e) {release(loaded);throw e;}
  }

  prime(index:number) {
    if(this.warm?.index===index || this.lifetime.signal.aborted)return;
    this.cancel();
    const controller=new AbortController();
    this.warm={index,controller,promise:this.load(index,controller.signal).catch(()=>undefined)};
  }
  cancel() {
    const warm=this.warm;
    this.warm=undefined;
    warm?.controller.abort();
    void warm?.promise.then(p=>{if(p)release(p);});
  }
  dispose() {
    this.lifetime.abort();
    this.cancel();
    this.clearFiles?.();
    if(this.single)release(this.single);
    this.single=undefined;
  }

  async openPage(position:McapPosition,signal:AbortSignal):Promise<Page> {
    const origin=this.parts[0].start, end=this.parts[this.count-1].end;
    const seconds=(ns:bigint)=>Number(ns-origin)/1e9;
    const index="index" in position ? position.index :
      this.parts.reduce((last,p,i)=>seconds(p.start)<=position.seconds?i:last,0);
    signal.throwIfAborted();
    const warm=this.warm?.index===index?this.warm:undefined;
    if(warm)this.warm=undefined;
    else this.cancel();
    const cancel=()=>warm?.controller.abort();
    signal.addEventListener("abort",cancel,{once:true});
    try {
      const loaded=this.single ?? await warm?.promise ?? await this.load(index,signal);
      this.single=undefined;
      if(signal.aborted || this.lifetime.signal.aborted) {
        release(loaded);signal.throwIfAborted();this.lifetime.signal.throwIfAborted();
      }
      const p=this.parts[index];
      const info:McapWindow={xvp:true,originNs:Number(origin),endNs:Number(end),fromNs:Number(p.start),toNs:Number(p.end),
        nextNs:Number(this.parts[index+1]?.start??end),first:index,next:index+1,total:this.count,
        from:seconds(p.start),to:seconds(p.end),duration:seconds(end),sourceSize:0,received:0,
        counts:this.counts,schemas:new Map()};
      owners.set(loaded.info,this);
      return {loaded,info,key:this.key};
    } finally { signal.removeEventListener("abort",cancel); }
  }
  async *pages(signal:AbortSignal) {
    for(let i=0;i<this.count;i++) {
      const loaded=await this.load(i,signal);
      try {yield loaded;} finally {release(loaded);}
    }
  }
}

export const xvpPages=(info:PackageInfo,signal:AbortSignal)=>owners.get(info)?.pages(signal);
export const xvpPageCount=(info:PackageInfo)=>owners.get(info)?.count??1;
