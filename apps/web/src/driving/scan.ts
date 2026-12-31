import type {DataSource} from "../datasource";
import type {ChannelLike} from "../panels/registry";
import {queryBatches,type QueryRow} from "../timeline/queryStream";
import {prepareDense} from "../timeline/scanEvents";
import {AuditLimit} from "../timeline/eventAudit";
import type {History} from "./history";
import type {Profile} from "./mapping";

export interface Source {
  ds:DataSource;
  pool:ChannelLike[];
  profile?:Profile;
  age:number;
}

// One outstanding request per worker. Never transfer a view into a live WASM heap.
export class Reader {
  private worker=new Worker(new URL("./payload.worker.ts",import.meta.url),{type:"module"});
  private reject?:()=>void;
  private closed=false;
  close(){
    this.closed=true;
    this.reject?.();
    this.worker.terminate();
  }
  request<T>(data:object) {
    return new Promise<T>((resolve,reject)=>{
      if(this.closed)return reject(new Error("disposed"));
      this.reject=()=>reject(new Error("decoder"));
      this.worker.onerror=this.worker.onmessageerror=this.reject;
      this.worker.onmessage=e=>{
        if(e.data.error)this.reject?.();else resolve(e.data.value);
        this.reject=undefined;
      };
      this.worker.postMessage(data);
    });
  }
  init({ds,pool,profile,age}:Source){
    const schemas:Record<number,Uint8Array>={};
    for(const ch of pool){
      if(ch.encoding.toLowerCase()==="json")continue;
      const schema=ds.target_schema?.(ch.id);
      if(schema?.length)schemas[ch.id]=schema.slice();
    }
    return this.request({op:"init",schemas,channels:pool,profile,age});
  }
}

async function* channelRows(ds:DataSource,id:number,signal:AbortSignal) {
  const {startNs,endNs}=ds.info;
  await prepareDense(ds,id,signal);
  for await (const batch of queryBatches(ds,id,Math.max(0,startNs-4096),endNs+4096,"",signal))
    yield* batch.rows;
}

// Merge streams by original integer log time. A duplicate timestamp is not
// collapsed: two reports on the same clock tick may include a short override.
async function scan(source:Source,signal:AbortSignal) {
  const {ds,pool}=source;
  const worker=new Reader();
  const stop=()=>worker.close();
  signal.addEventListener("abort",stop,{once:true});
  try {
    await worker.init(source);
    let partial=false, count=0, bytes=0, last=0n;
    const batch:{index:number;row:QueryRow}[]=[];
    async function flush(){
      if(!batch.length)return true;
      const keep=await worker.request<boolean>({op:"batch",rows:batch});
      batch.length=0;
      return keep;
    }
    try{
      const streams=pool.map(c=>channelRows(ds,c.id,signal));
      const cursors:IteratorResult<QueryRow>[]=[];
      for(const stream of streams)cursors.push(await stream.next());
      let batchBytes=0;
      while(true){
        signal.throwIfAborted();
        let index=-1;
        for(let i=0;i<cursors.length;i++){
          if(!cursors[i].done&&(index===-1||BigInt(cursors[i].value.ns)<BigInt(cursors[index].value.ns)))index=i;
        }
        if(index===-1)break;
        const row:QueryRow=cursors[index].value;
        if(++count>250000||(bytes+=row.size)>128*1024*1024){partial=true;break;}
        batch.push({index,row});
        last=BigInt(row.ns);
        batchBytes+=row.size;
        if(batch.length>=128||batchBytes>=1024*1024){
          if(!await flush()){partial=true;break;}
          batchBytes=0;
        }
        cursors[index]=await streams[index].next();
      }
    }catch(error){
      if(!(error instanceof AuditLimit))throw error;
      partial=true;
    }
    if(!await flush())partial=true;
    const result=await worker.request<History>({op:"finish",end:partial?last:BigInt(Math.trunc(ds.info.endNs))});
    result.partial ||= partial;
    return result;
  }finally{
    signal.removeEventListener("abort",stop);
    worker.close();
  }
}

type Job={users:number;abort:AbortController;promise:Promise<History>};
const pending=new WeakMap<object,Map<string,Job>>();
export function acquireHistory(source:Source) {
  const id=source.ds.info;
  let tasks=pending.get(id);
  if(!tasks){tasks=new Map();pending.set(id,tasks);}
  const key=JSON.stringify([source.pool.map(c=>[c.id,c.topic,c.schemaName,c.encoding]),source.profile,source.age]);
  let job=tasks.get(key);
  if(!job){
    const abort=new AbortController();
    job={users:0,abort,promise:scan(source,abort.signal)};
    tasks.set(key,job);
  }
  job.users++;
  return {promise:job.promise,release(){
    if(!--job.users){
      tasks.delete(key);
      job.abort.abort();
    }
  }};
}
