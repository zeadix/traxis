import { localText, getLang } from "../../i18n";
import type { DataSource } from "../../datasource";
import type { PackageInfo } from "../../loader";
import { ExtDataSource } from "../../extensions/extDataSource";
import type { Reply } from "./import.worker";
import type { Reason, Report } from "./records";
import words from "./words.json";

function message(key:keyof typeof words) {
  return (getLang()==="zh" ? words[key][0] : localText(words[key][1]));
}

export function notices(report:Report) {
  const msgs=[];
  if (report.unclocked) msgs.push(message(report.clock==="sequence"?"sequence":"mixed"));
  if (report.skipped || report.unsupported) msgs.push(message("partial")
    .replace("{bad}",String(report.skipped)).replace("{unknown}",String(report.unsupported)));
  return msgs;
}

class ProtocolSource extends ExtDataSource implements DataSource {
  readonly block_lazy=false;
  readonly packPaths:string[]=[];
  video_frame_alone(){return new Uint8Array();}
  note_playhead(){}
  set_sparse_budget(){}
  sparse_budget_stats(){return '{"used":0,"budget":0,"evictedBytes":0,"evictedPages":0}';}
  get info():PackageInfo {
    return {url:this.baseUrl,startNs:this.start_time_ns(),endNs:Math.max(this.end_time_ns(),1),
      messageCount:this.message_count(),channelCount:this.channel_count(),trackCount:0,videoTracks:[]};
  }
}

export function openLog(url:string, file:File, dictionary:File|undefined, signal:AbortSignal,
  progress:(phase:"convert"|"open")=>void) {
  return new Promise<{ds:DataSource;report:Report}>((resolve,reject)=>{
    signal.throwIfAborted();
    const worker = new Worker(new URL("./import.worker.ts", import.meta.url),{type:"module"});
    const ds=new ProtocolSource(url);
    function stop() {
      signal.removeEventListener("abort",abort);
      worker.terminate();
    }
    function abort() {
      stop();
      reject(signal.reason);
    }
    function fail(reason:Reason) {
      stop();
      reject(new Error(message(Object.hasOwn(words,reason) ? reason : "invalid")));
    }
    signal.addEventListener("abort",abort,{once:true});
    worker.onerror=e=>{e.preventDefault();fail("invalid");};
    worker.onmessageerror=()=>fail("invalid");
    worker.onmessage=({data}:MessageEvent<Reply>)=>{
      if (signal.aborted) return;
      if ("error" in data) return fail(data.error);
      if ("progress" in data) return progress(data.progress);
      if ("batch" in data) {
        for (const {topic,schema,t,value,size} of data.batch) {
          if (!ds.ingestJson(topic,schema,t,value,size)) return fail("time");
        }
        worker.postMessage(null);
        return;
      }
      ds.finish();
      stop();
      resolve({ds,report:data.report});
    };
    try {worker.postMessage({file,dictionary});} catch {fail("invalid");}
  });
}
