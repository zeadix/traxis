import type { DataSource } from "../datasource";
import { auditWindows, AuditLimit } from "./eventAudit.ts";

export type QueryRow = { t:number; ns:string; size:number; base64?:string; value?:unknown };
type Wire = {messages:(Omit<QueryRow,"ns"|"t"> & {t:string|number})[]; total?:number};
const encoder=new TextEncoder();
const decoder=new TextDecoder("utf-8",{fatal:true});
export class UnsupportedQuery extends Error {}
export function bytesOf(row:QueryRow) {
  if (row.base64===undefined) return encoder.encode(JSON.stringify(row.value));
  const text=atob(row.base64);
  const bytes=new Uint8Array(text.length);
  for (let i=0;i<text.length;i++) bytes[i]=text.charCodeAt(i);
  return bytes;
}
export function contentOf(row:QueryRow) {
  if (row.base64===undefined) return JSON.stringify(row.value)??"null";
  try {
    const text=decoder.decode(bytesOf(row));
    if (!text.includes("\0")) return text;
  } catch { /* Preserve binary data rather than replacing invalid UTF-8. */ }
  return "base64:"+row.base64;
}

export function recordLine(row:QueryRow, start:number, format:"csv"|"jsonl") {
  const text=contentOf(row);
  const rel=Number(BigInt(row.ns)-BigInt(Math.trunc(start)))/1e9;
  if (format==="csv") {
    const cell=/[",\n\r]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text;
    return [row.ns,rel.toFixed(9),row.size,cell].join(",")+"\n";
  }
  // Keep integer literals intact, including large IDs in JSON payloads.
  let data:string;
  try { JSON.parse(text); data=text.replace(/[\r\n]/g,""); }
  catch { data=JSON.stringify(text); }
  return '{"t":'+row.ns+',"tRel":'+rel+',"size":'+row.size+',"data":'+data+'}\n';
}

// XVP returns early at limit, so its matched/total values are not final.
// A complete read always has fewer than limit rows. Split inclusive windows,
// excluding the shared *exact* nanosecond on the right at epoch precision.
export async function* queryBatches(ds:DataSource,id:number,start:number,end:number,expr:string,signal:AbortSignal) {
  let last=performance.now();
  async function read(a:number,b:number,limit:number,filter=expr) {
    signal.throwIfAborted();
    if (performance.now()-last>10) {
      await new Promise<void>(resolve=>setTimeout(resolve,0));
      signal.throwIfAborted();
      last=performance.now();
    }
    const args=[id,a,b,filter,limit] as const;
    const raw=ds.queryReady?await ds.queryReady("query_messages",[...args]):ds.query_messages?.(...args);
    signal.throwIfAborted();
    if (typeof raw!=="string") throw new UnsupportedQuery();
    if (raw.length>96*1024*1024) throw new AuditLimit();
    // The WASM wire format has flat rows; never rewrite extension payloads.
    const parsed=JSON.parse(raw.startsWith('{"total":') ? raw.replace(/"t":(\d+),"size":/g,'"t":"$1","size":') : raw) as Wire;
    if (filter.trim() && parsed.total===undefined) throw new UnsupportedQuery();
    return parsed;
  }
  const stats=(a:number,b:number)=>{
    const raw=ds.channel_window_stats_json?.(id,a,b);
    return raw && JSON.parse(raw);
  };
  const low=Math.max(0,Math.floor(start)), high=Math.floor(end);
  const windows=auditWindows(low,high,stats,signal,{messages:2048,bytes:4*1024*1024});
  for await (const win of windows) {
    const stack=[{a:win.from,b:win.to,skip:win.from!==low,limit:2049}];
    while (stack.length) {
      const {a,b,skip,limit}=stack.pop()!;
      const batch=await read(a,b,limit);
      if (batch.messages.length>=limit) {
        const first=Number(batch.messages[0].t);
        const repeated=first===Number(batch.messages.at(-1)!.t);
        const mid=repeated && first>a && first<b ? first : a+Math.floor((b-a)/2);
        if (mid>a && mid<b && (!repeated || first===mid || limit===65537)) {
          const step=Number.isSafeInteger(mid)?1:0;
          stack.push({a:mid+step,b,skip:!step,limit:2049},{a,b:mid,skip,limit:2049});
        } else {
          // Never seek to lastTime+1: a single timestamp may span many pages.
          if (limit>=65537) throw new AuditLimit();
          const grown=Math.min(limit*2-1,65537);
          const n=batch.messages.reduce((s,r)=>s+(r.size??0),0);
          if (n>32*1024*1024) throw new AuditLimit();
          stack.push({a,b,skip,limit:grown});
        }
        continue;
      }
      const rows:QueryRow[]=[];
      let dropped=0;
      for (const m of batch.messages) {
        const ns=String(m.t);
        if (!/^\d+$/.test(ns)) throw new UnsupportedQuery();
        if (skip && BigInt(ns)===BigInt(a)) { dropped++; continue; }
        rows.push({...m,t:Number(ns),ns,size:m.size??encoder.encode(JSON.stringify(m.value)).length});
      }
      // The overlap can also contain non-matching records.
      const shared=skip && expr.trim() ? (await read(a,a,65537,"")).messages.length : dropped;
      if (shared>=65537) throw new AuditLimit();
      yield {rows,total:(batch.total??batch.messages.length)-shared};
    }
  }
}
