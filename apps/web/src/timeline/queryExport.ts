import type { DataSource } from "../datasource";
import type { Channel } from "../review";
import { getLang, localWords, t } from "../i18n";
import words from "./queryWords.json";
import { pages, prepareDense } from "./scanEvents";
import { AuditLimit } from "./eventAudit";
import { contentOf, queryBatches, recordLine, UnsupportedQuery } from "./queryStream";

export type QueryPreview={t:number;size:number;preview:string|null};
export type Stats={total:number;matched:number;bytes:number};
type Options={ds:DataSource;channels:Channel[];id:number;expr:string;t0:number;t1:number;signal:AbortSignal;
  progress:(n:number)=>void;save?:{format:"csv"|"jsonl";expected:Stats}};

function download(name:string,blob:Blob,cleanup?:()=>void) {
  const anchor=document.createElement("a");
  anchor.href=URL.createObjectURL(blob);
  anchor.download=name;
  anchor.click();
  setTimeout(()=>{ URL.revokeObjectURL(anchor.href); cleanup?.(); },30000);
}

async function output(name:string,large:boolean,signal:AbortSignal) {
  const picker=(window as Window&{showSaveFilePicker?:(o:{suggestedName:string})=>Promise<FileSystemFileHandle>}).showSaveFilePicker;
  let writer:FileSystemWritableFileStream|undefined, temp:FileSystemFileHandle|undefined;
  let cleanup=()=>{};
  if (large && picker) {
    const file=await picker.call(window,{suggestedName:name});
    signal.throwIfAborted();
    writer=await file.createWritable();
  } else if (large && navigator.storage?.getDirectory) {
    const dir=await navigator.storage.getDirectory();
    const key="query-"+crypto.randomUUID();
    temp=await dir.getFileHandle(key,{create:true});
    cleanup=()=>{void dir.removeEntry(key).catch(()=>{});};
    try { writer=await temp.createWritable(); } catch(e) { cleanup(); throw e; }
  }
  const parts:Blob[]=[];
  let size=0;
  return {
    async write(chunk:string) {
      signal.throwIfAborted();
      if (writer) return writer.write(chunk);
      const blob=new Blob([chunk]);
      size+=blob.size;
      if (size>64*1024*1024) throw new Error(localWords(words[getLang()]).blobCap);
      parts.push(blob);
    },
    async finish() {
      signal.throwIfAborted();
      if (writer) await writer.close();
      if (temp) {
        const file=await temp.getFile();
        signal.throwIfAborted();
        download(name,file,cleanup);
      } else if (!writer) download(name,new Blob(parts,{type:"text/plain;charset=utf-8"}));
    },
    async abort() { try { await writer?.abort(); } catch { /* closed */ } finally { cleanup(); } },
  };
}

// Count without retaining payloads, then re-read for export. Keep only the
// first 500 previews. Wait for each write, so slow disks apply backpressure.
export async function queryResult({ds,channels,id,expr,t0,t1,signal,progress,save}:Options) {
  const w=localWords(words[getLang()]);
  const topic=channels.find(c=>c.id===id)?.topic??"";
  const name="xv-query-"+(topic.split("/").pop()||"export").replace(/[^\p{L}\d._-]/gu,"_");
  const out=save && await output(name+"."+save.format,save.expected.bytes>4*1024*1024,signal);
  const rows:QueryPreview[]=[];
  const stats:Stats={total:0,matched:0,bytes:0};
  try {
    if (out && save) {
      const header=save.format==="jsonl"? JSON.stringify({type:"xv-query-export",channel:topic,query:expr,t0,t1,count:save.expected.matched}):
        [t("query.csvHeader"),t("query.csvChannel",{topic}),t("query.csvExpr",{expr:expr||t("query.all")}),
          t("query.csvTimeWindow",{t0s:(t0/1e9).toFixed(3),t1s:(t1/1e9).toFixed(3),ns0:t0,ns1:t1}),
          t("query.csvTimeNote"),"t,tRel_s,size,content"].map(s=>s.replace(/[\r\n]/g," ")).join("\n");
      await out.write(header+"\n");
    }
    for await (const part of pages(ds,channels,signal)) {
      if (!part.channels.some(c=>c.id===id && c.topic===topic)) continue;
      const source=part.ds;
      await prepareDense(source,id,signal);
      const a=t0<=ds.info.startNs?Math.max(0,source.info.startNs-4096):t0;
      const b=t1>=ds.info.endNs?source.info.endNs+4096:t1;
      for await (const batch of queryBatches(source,id,a,b,expr,signal)) {
        stats.total+=batch.total;
        stats.matched+=batch.rows.length;
        let chunk="";
        for (const row of batch.rows) {
          stats.bytes+=row.size+100;
          if (save && out) {
            chunk+=recordLine(row,t0,save.format);
            if (chunk.length>256*1024) { await out.write(chunk); chunk=""; }
          } else if (rows.length<500) {
            const text=contentOf(row);
            rows.push({t:row.t,size:row.size,preview:text.length>160?text.slice(0,160)+"…":text});
          }
        }
        if (chunk && out) await out.write(chunk);
        progress(stats.matched);
      }
    }
    signal.throwIfAborted();
    if (save && (stats.matched!==save.expected.matched || stats.total!==save.expected.total ||
      stats.bytes!==save.expected.bytes)) throw new Error(w.changed);
    await out?.finish();
    return {stats,rows};
  } catch (e) {
    await out?.abort();
    if (e instanceof AuditLimit) throw new Error(w.limit);
    if (e instanceof UnsupportedQuery) throw new Error(w.unsupported);
    throw e;
  }
}
