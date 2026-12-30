// Fixed, reviewed public assets only. A remote catalog can describe a sample
// but cannot choose what this downloader fetches, writes, reads or deletes.
import digests from "./sampleDigests.json" with {type:"json"};
import robots from "../showcase/robotDigests.json" with {type:"json"};
import {boundedBody} from "../rangeResponse.ts";
import type {ByteRequest,XResponse} from "../xfetch.ts";

const site="https://traxis.zeadix.com";
const store="samples";
const byId=new Map(Object.entries(digests));
type FileInfo={path:string;bytes:number;sha256:string};
type Entry={revision:string;path:string;files:FileInfo[]};
type Stored={revision:string;prefix?:string;files:Record<string,Blob>};
type Resource={id:string;entry:Entry;file?:FileInfo};
export type State="absent"|"ready"|"damaged"|"blocked";
export type CloudSample={id:string;url:string;revision?:string};

function approved(id:string,revision?:string){
  if((id==="arm"||id==="amr") && robots[id].revision===revision)return robots[id];
  return byId.get(id);
}

function versionPrefix(url:string) {
  return url.startsWith(site+"/") ? /^\/samples\/v\/[a-f0-9]{64}(?=\/)/.exec(url.slice(site.length))?.[0]??"" : "";
}
export function sampleInfo(sample:CloudSample){
  const entry=approved(sample.id,sample.revision);
  if(!entry||site+versionPrefix(sample.url)+entry.path!==sample.url)return;
  const bytes=entry.files.reduce((n,f)=>n+f.bytes,0);
  return {bytes,revision:entry.revision,canSave:sample.revision===entry.revision};
}

function resource(url:string):Resource|undefined {
  const base=site+versionPrefix(url);
  for(const [id,entry] of byId){
    const root=base+entry.path;
    if(url===root||url.startsWith(root+"/")){
      return {id,entry,file:entry.files.find(file=>base+file.path===url)};
    }
  }
}

export function isSampleRoot(url:string) {
  const found=resource(url);
  return !!found && site+versionPrefix(url)+found.entry.path===url;
}

// These samples total less than 12 MiB. One record per sample gives an
// atomic commit after checking every digest, including layouts and URDF.
function disk(id:string,op:"read"|"write"|"delete",data?:Stored,signal?:AbortSignal){
  return new Promise<Stored|undefined>((resolve,reject)=>{
    const request=indexedDB.open("traxis.public-samples",1);
    let failed=false;
    request.onblocked=()=>{failed=true;reject(Error("Offline storage blocked"));};
    request.onupgradeneeded=()=>request.result.createObjectStore(store);
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const db=request.result;
      if(failed){db.close();return;}
      try{
        signal?.throwIfAborted();
        const tx=db.transaction(store,op==="read"?"readonly":"readwrite");
        const cancel=()=>{try{tx.abort();}catch{/* Already committed. */}};
        const release=()=>signal?.removeEventListener("abort",cancel);
        const s=tx.objectStore(store);
        const query=op==="read"?s.get(id):op==="write"?s.put(data,id):s.delete(id);
        signal?.addEventListener("abort",cancel,{once:true});
        tx.oncomplete=()=>{release();resolve(op==="read"?query.result:undefined);};
        tx.onabort=()=>{release();reject(tx.error??Error("Offline storage aborted"));};
      }catch(error){reject(error);}
      finally{db.close();}
    };
  });
}

async function matches(bytes:ArrayBuffer,file:FileInfo){
  if(bytes.byteLength!==file.bytes)return false;
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  return Array.from(digest,b=>b.toString(16).padStart(2,"0")).join("")===file.sha256;
}

type Check={state:State;record?:Stored};
const checked=new Map<string,Promise<Check>>();
async function inspect(id:string):Promise<Check>{
  let data;
  try{data=await disk(id,"read");}catch{return {state:"blocked"};}
  if(data===undefined)return {state:"absent"};
  const entry=approved(id,data?.revision);
  if(!entry||data?.revision!==entry.revision)return {state:"damaged"};
  try{
    for(const file of entry.files){
      const blob=data.files?.[file.path];
      if(!(blob instanceof Blob) || blob.size!==file.bytes || !await matches(await blob.arrayBuffer(),file))
        return {state:"damaged"};
    }
    return {state:"ready",record:data};
  }catch{return {state:"damaged"};}
}

function load(id:string){
  let item=checked.get(id);
  if(!item){item=inspect(id);checked.set(id,item);}
  return item;
}

export async function sampleState(sample:CloudSample,verify=false):Promise<State>{
  const entry=byId.get(sample.id);
  if(!entry||!sampleInfo(sample))return "blocked";
  if(verify)checked.delete(sample.id);
  const {state,record}=await load(sample.id);
  const prefix=versionPrefix(sample.url);
  return record && prefix && record.prefix!==prefix ? "absent" : state;
}

export async function saveSample(sample:CloudSample,signal:AbortSignal,progress:(bytes:number)=>void){
  const entry=approved(sample.id,sample.revision);
  if(!entry||!sampleInfo(sample)?.canSave)throw Error("Unknown sample");
  const prefix=versionPrefix(sample.url);
  const files:Record<string,Blob>={};
  for(const file of entry.files){
    signal.throwIfAborted();
    const response=await fetch(site+prefix+file.path,{
      signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),credentials:"omit",cache:"no-store",redirect:"error",
    });
    if(response.status!==200||!response.body)throw Error("Missing sample file");
    const data=await boundedBody(response.body,file.bytes,progress,file.bytes);
    if(!await matches(data,file))throw Error("Sample integrity check failed");
    files[file.path]=new Blob([data]);
  }
  signal.throwIfAborted();
  await disk(sample.id,"write",{revision:entry.revision,prefix,files},signal);
  checked.delete(sample.id);
  return sampleState(sample);
}

export async function deleteSample(sample:CloudSample){
  if(!sampleInfo(sample))throw Error("Unknown sample");
  await disk(sample.id,"delete");
  checked.delete(sample.id);
}

const unavailable=(status:number):XResponse=>({ok:false,status,length:0,networkBytes:0,
  contentRange:"",arrayBuffer:async()=>new ArrayBuffer(0)});

// Read the same immutable record in the UI and the frame worker. Do not
// consult the ordinary opportunistic Range cache or hit the network for
// optional sidecars that are absent from the verified package.
export async function sampleResponse(url:string,init?:ByteRequest):Promise<XResponse|undefined>{
  const found=resource(url);
  if(!found)return;
  init?.signal?.throwIfAborted();
  const {record,state}=await load(found.id);
  init?.signal?.throwIfAborted();
  if(state==="damaged")throw Error("Offline sample integrity check failed");
  const prefix=versionPrefix(url);
  if(!record || prefix && record.prefix!==prefix)return;
  // The saved revision may differ from the one currently served at this
  // canonical path. Use its own lengths and validators for range responses.
  const file=approved(found.id,record.revision)?.files.find(f=>f.path===found.file?.path);
  if(!file)return unavailable(404);
  const blob=record.files[file.path];
  const range=init?.headers?.Range;
  let from=0,to=file.bytes-1;
  if(range){
    const match=/^bytes=(\d*)-(\d*)$/i.exec(range);
    if(match?.[1]){
      from=Number(match[1]);
      if(match[2])to=Number(match[2]);
    }else if(match?.[2])from=Math.max(0,file.bytes-Number(match[2]));
    else return unavailable(416);
    if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>to||to>=file.bytes)return unavailable(416);
  }
  return {ok:true,status:range?206:200,length:to-from+1,networkBytes:0,stored:true,validator:'"'+file.sha256+'"',
    contentRange:range?"bytes "+from+"-"+to+"/"+file.bytes:"",
    arrayBuffer:()=>init?.method==="HEAD"?Promise.resolve(new ArrayBuffer(0)):blob.slice(from,to+1).arrayBuffer()};
}
