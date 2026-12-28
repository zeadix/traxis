import { xvpPages, xvpPageCount } from "../xvpSequence";
import { spatialReader } from "./spatialRead";
import { mcapOrigin, prepareMcapWindow } from "../convertClient";
import { ensurePack } from "../loader";
import { loadXvModule } from "../wasm";
import { xvpDataSource, type DataSource } from "../datasource";
import type { ReviewEvent } from "../EventTrack";
import { series, type Channel } from "../review";
import { t, getLang, localWords } from "../i18n";
import { locatePack } from "../sparsePack";
import { xFetch } from "../xfetch";
import words from "./eventWords.json";
import { AuditLimit, auditWindows, matchGroups, ruleGroups, ruleOf, signalRuns, timingAudit, type ScanRequest, type Audit } from "./eventAudit";

// Each MCAP page belongs only to this scan. Do not publish it or let
// navigation and deferred UI queries retain it via the active resolver.
export async function* pages(ds:DataSource, channels:Channel[], signal:AbortSignal) {
  const sequence=xvpPages(ds.info,signal);
  if (sequence) {
    let page=0;
    const total=xvpPageCount(ds.info);
    for await (const loaded of sequence) {
      signal.throwIfAborted();
      const current=xvpDataSource(loaded.pkg,loaded.info.url,loaded.packPaths,loaded.info,
        path=>ensurePack(loaded,loaded.info.url,path),{lazy:loaded.pkg.block_lazy===true});
      const channels=JSON.parse(current.channels_json()) as Channel[];
      yield {ds:current,channels,page:++page,total};
    }
    return;
  }
  const source = mcapOrigin(ds.info);
  if (!source) {
    yield {ds, channels, page:1, total:1};
    return;
  }
  const mod = await loadXvModule();
  for (let index = 0;;) {
    signal.throwIfAborted();
    const cursor = await prepareMcapWindow(source,{index},signal);
    const window = cursor.info;
    if (!window || window.first!==index || window.next<=index) throw new Error(t("local.invalid"));
    const loaded = cursor.open(mod.XvpPackage);
    try {
      const current = xvpDataSource(loaded.pkg,cursor.base,loaded.packPaths,loaded.info);
      const channels = JSON.parse(current.channels_json()) as Channel[];
      yield {ds:current,channels,page:window.next,total:window.total};
    } finally {
      (loaded.pkg as {free?:()=>void}).free?.();
    }
    if (window.next>=window.total) break;
    index = window.next;
  }
}

// Bound each query, keep equal timestamps on the same side of a boundary.
// Pad reads before filtering because epoch ns are rounded by the JS API.
async function* samples(ds:DataSource, channel:Channel, path:string, signal:AbortSignal) {
  const track = channel.trackId;
  const {startNs,endNs} = ds.info;
  if (channel.kind==="video" && track!=null && track>=0) {
    const first=ds.frame_first(track), end=first+ds.frame_count(track);
    for (let i=first;i<end;i+=4096) {
      signal.throwIfAborted();
      const times = Array.from({length:Math.min(end-i,4096)},(_,j)=>ds.frame_pts(i+j));
      yield {times,values:[]};
    }
    return;
  }
  const stats = (from:number,to:number) => {
    const raw=ds.channel_window_stats_json?.(channel.id,from,to);
    return raw && JSON.parse(raw);
  };
  for await (const {from,to} of auditWindows(startNs,endNs,stats,signal)) {
    const left = Math.max(0,from-4096), right=to+4096;
    const result=await series(ds,channel.id,left,right,path);
    signal.throwIfAborted();
    const times:number[]=[], values:(number|null)[]=[];
    for (let i=0;i<result.times.length;i++) {
      const at=result.times[i];
      if ((from!==startNs && at<from) || (to!==endNs && at>=to)) continue;
      times.push(at);
      values.push(result.values[i]);
    }
    yield {times,values};
  }
}

// On local non-sparse XVP an uncached series implicitly loads every pack for
// that channel. Check actual entry lengths first and share the same budget
// across repeat scans. Do not change the playback package's sparse settings.
const denseBytes = new WeakMap<object,number>();
export async function prepareDense(ds:DataSource, id:number, signal:AbortSignal) {
  if (!ds.ensurePack || !ds.pack_paths_for_channels || ds.queryReady || ds.isDerivedChannel?.(id)) return;
  const paths=JSON.parse(ds.pack_paths_for_channels(new Uint16Array([id]))) as string[];
  for (const path of paths) {
    signal.throwIfAborted();
    if (ds.has_pack(path)) continue;
    const target=locatePack(ds,ds.baseUrl,path);
    const n=target.len??(await xFetch(target.url,{method:"HEAD",signal})).length;
    signal.throwIfAborted();
    if (ds.has_pack(path)) continue;
    const used=denseBytes.get(ds.info)??0;
    if (n===null || n<=0 || !Number.isSafeInteger(n) || used+n>128*1024*1024) throw new AuditLimit();
    denseBytes.set(ds.info,used+n);
    try {
      await ds.ensurePack(path);
    } catch (e) {
      denseBytes.set(ds.info,(denseBytes.get(ds.info)??n)-n);
      throw e;
    }
  }
}

type Line = {t:number;level?:string;text:string};
// log_messages returns adjacent blocks, sometimes including messages after
// the cursor. Account by timestamp AND occurrence, not by the log text.
async function logs(ds:DataSource,ch:Channel,times:number[],signal:AbortSignal,emit:(e:ReviewEvent)=>void) {
  const pending = new Map<number,number>();
  for (const time of times) pending.set(time,(pending.get(time)??0)+1);
  const argsFor = (time:number)=>[ch.id,time,4096] as const;
  for (const time of pending.keys()) {
    signal.throwIfAborted();
    const args = argsFor(time);
    const raw = ds.queryReady ? await ds.queryReady("log_messages",[...args]) : ds.log_messages?.(...args);
    if (!raw) return false;
    const {messages} = JSON.parse(String(raw)) as {messages:Line[]};
    for (const m of messages) {
      const n = pending.get(m.t);
      if (!n) continue;
      if (n===1) pending.delete(m.t);
      else pending.set(m.t,n-1);
      if (m.level ? !/^(?:warn(?:ing)?|error|fatal)$/i.test(m.level) : !/\b(warn(?:ing)?|error|fatal)\b/i.test(m.text)) continue;
      emit({kind:"log",from:m.t,at:m.t,original:m.t,clock:"log",label:ch.topic+" · "+m.text.slice(0,1024)});
    }
    if (pending.has(time)) return false;
    await pause();
  }
  return !pending.size;
}

const pause = () => new Promise<void>(resolve=>setTimeout(resolve,0));
const LIMIT = 10000;
export async function scanEvents(source:DataSource, channels:Channel[], request:ScanRequest,
  signal:AbortSignal, progress:(n:number)=>void):Promise<Audit> {
  const result: Audit = {request,events:[],total:0,inspected:0,incomplete:[]};
  const incomplete = new Set<string>();
  const emit = (e:ReviewEvent)=>{
    result.total++;
    if (result.events.length<LIMIT) result.events.push(e);
  };
  const w=localWords(words[getLang()]);
  const spatial=request.rules.length ? undefined : spatialReader(channels,request.health,w,emit);
  if (request.rules.length && !ruleGroups(request.rules,request.combine)) throw Error(t("local.invalid"));
  const and=request.rules.some((r,i)=>i && (r.join??request.combine)==="and");
  const rules = request.rules.map(({id,text})=>{
    const rule=ruleOf(text), channel=channels.find(c=>c.id===id);
    if (!rule || !channel) throw new Error(t("local.invalid"));
    const rows: ReviewEvent[]=[];
    const runs=signalRuns(rule,channel.topic+" · "+text,e=>{
      if (!and) emit(e);
      else if (rows.length<LIMIT) rows.push(e);
      else incomplete.add(channel.topic);
    });
    return {id,path:rule.name,runs,rows,matched:false,channel};
  });
  const clocks = new Map<number,ReturnType<typeof timingAudit>>();
  let lastYield = performance.now();
  for await (const part of pages(source,channels,signal)) {
    const ds=part.ds;
    spatial?.page(ds);
    for (const ch of part.channels) {
      signal.throwIfAborted();
      if (ch.trackId===-1 && ds.kind==="xvp" && !ds.isDerivedChannel?.(ch.id)) continue;
      const selected = rules.filter(r=>r.id===ch.id);
      if (rules.length && !selected.length) continue;
      const video = ch.kind==="video" && ch.trackId!=null && ch.trackId>=0;
      if (!clocks.has(ch.id)) clocks.set(ch.id,timingAudit((at,type,delta)=>{
        const name = t(type==="gap"?"lab.gap":type==="duplicate"?"lab.duplicate":"lab.reverse");
        emit({from:at,at,original:at,kind:"health",clock:video?"PTS":"log",
          label:ch.topic+" · "+name+" · "+(delta/1e6).toFixed(3)+" ms"});
      }));
      const wantsLogs = !rules.length && (ch.recommendedPanel==="log" ||
        /(?:^|[./])(?:log|logs|rosout|rosout_agg)$/i.test(ch.topic) || /(?:^|[./])Log$/.test(ch.schemaName??""));
      for (const r of selected.length ? selected : [undefined]) {
        try {
          if (!video) await prepareDense(ds,ch.id,signal);
          try {
            await spatial?.read(ds,ch,signal);
          } catch (error) {
            signal.throwIfAborted();
            if (error instanceof AuditLimit) incomplete.add(w.budget);
            incomplete.add(ch.topic);
          }
          for await (const batch of samples(ds,ch,r?.path??"__size",signal)) {
            result.inspected += batch.times.length;
            if (r) {
              if (batch.values.some(v=>typeof v==="number")) r.matched=true;
              r.runs.read(batch);
            } else {
              clocks.get(ch.id)!(batch.times);
              if (wantsLogs && !(await logs(ds,ch,batch.times,signal,emit))) incomplete.add(ch.topic);
            }
            if (performance.now()-lastYield>=12) {
              await pause();
              signal.throwIfAborted();
              lastYield=performance.now();
            }
          }
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof AuditLimit) incomplete.add(localWords(words[getLang()]).budget);
          r?.runs.finish();
          incomplete.add(ch.topic);
        }
      }
    }
    progress(part.page/part.total);
  }
  signal.throwIfAborted();
  for (const rule of rules) {
    rule.runs.finish();
    if (!rule.matched) incomplete.add(rule.channel.topic+" · "+rule.path);
  }
  if (and) matchGroups(request,rules.map(r=>r.rows),emit,()=>incomplete.add(w.cap),LIMIT);
  try {
    spatial?.finish();
  } catch (e) {
    if (e instanceof AuditLimit) incomplete.add(w.budget);
    else throw e;
  }
  result.incomplete=[...incomplete];
  result.events.sort((a,b)=>a.at-b.at);
  return result;
}
