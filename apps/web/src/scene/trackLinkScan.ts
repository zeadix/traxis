import type { DataSource } from "../datasource";
import type { Channel } from "../review";
import { AuditLimit } from "../timeline/eventAudit";
import { bytesOf, queryBatches, type QueryRow } from "../timeline/queryStream";
import { pages, prepareDense } from "../timeline/scanEvents";
import type { ObjectRef } from "./parse";
import { findTarget, targetCurve, targetNumber, type GeoBinding, type SignalBinding, type TargetTrack } from "./trackLinks";

const capRows=50000;
const capBytes=64*1024*1024;
const maxMessage=4*1024*1024;
const decoder=new TextDecoder("utf-8",{fatal:true});
export const targetSource=(ds:DataSource)=>ds.recordingIdentity ?? ds.info ?? ds;

async function decoded(ds:DataSource, channel:Channel, row:QueryRow):Promise<unknown> {
  if (row.size > maxMessage) throw new AuditLimit();
  if (row.base64 === undefined) return row.value;
  if (channel.encoding.toLowerCase()==="json") return JSON.parse(decoder.decode(bytesOf(row)));
  const args=[channel.id,row.t];
  const raw=ds.queryReady ? await ds.queryReady("ros_decode_message",args) : ds.ros_decode_message?.(channel.id,row.t);
  if (typeof raw!=="string" || raw.length>maxMessage*4) throw new AuditLimit();
  // The available decoder addresses a message by time. Never use a neighboring message.
  if (raw.match(/"t":(\d+),"size":/)?.[1]!==row.ns) throw new Error("timestamp");
  return (JSON.parse(raw) as {value:unknown}).value;
}

export async function scanTargetLinks(source:DataSource, channels:Channel[], object:ObjectRef,
  geo:GeoBinding|undefined, signalField:SignalBinding|undefined, maxGap:number,
  signal:AbortSignal):Promise<TargetTrack> {
  const report:TargetTrack={object,source:targetSource(source),route:[],gapNs:maxGap,incomplete:false,ambiguous:0,startNs:Infinity,endNs:-Infinity};
  const times:number[]=[], values:(number|null)[]=[];
  let bytes=0,messages=0,lastPosition:number|undefined,lastSignal:number|undefined, split=true;
  const seen=new Map<string,bigint>();
  const topics=new Set([geo?.topic,signalField?.topic].filter((topic):topic is string=>!!topic));
  try {
    outer: for await(const page of pages(source,channels,signal)){
      const {ds}=page;
      for(const topic of topics){
        const ch=page.channels.find(c=>c.topic===topic);
        if(!ch){report.incomplete=true;continue;}
        const encoding=ch.encoding.toLowerCase();
        if(!["json","cdr","ros1"].includes(encoding) && ds.kind!=="ext"){
          report.incomplete=true;
          continue;
        }
        await prepareDense(ds,ch.id,signal);
        let pending:QueryRow|undefined,duplicates=false;
        const consume=async(row:QueryRow,duplicate:boolean)=>{
          const before=seen.get(topic);
          const stamp=BigInt(row.ns);
          if(before!==undefined && stamp<=before){
            if(stamp===before) report.incomplete=true;
            return;
          }
          seen.set(topic,stamp);
          report.startNs=Math.min(report.startNs,row.t);
          report.endNs=Math.max(report.endNs,row.t);
          let value:unknown;
          if(duplicate) report.ambiguous++;
          else {
            try {value=await decoded(ds,ch,row);}
            catch(error) {if(signal.aborted) throw error;report.incomplete=true;}
          }
          if(geo?.topic===topic){
            const match=findTarget(value,geo,geo.matchId||object.id);
            if(match.ambiguous) report.ambiguous++;
            if(match.invalid && value!==undefined) report.incomplete=true;
            const lat=targetNumber(match.value,geo.lat),lon=targetNumber(match.value,geo.lon);
            if(lat===null||lon===null||Math.abs(lat)>90||Math.abs(lon)>180) {
              if(!split && report.route.length) report.route[report.route.length-1].invalidAfter=row.t;
              split=true;
            } else if(lastPosition===undefined||row.t>lastPosition) {
              report.route.push({t:row.t,stampNs:row.ns,lat,lon,breakBefore:split||lastPosition===undefined||row.t-lastPosition>maxGap});
              split=false;
              lastPosition=row.t;
            } else {
              split=true;
              report.ambiguous++;
            }
          }
          if(signalField?.topic===topic){
            const match=findTarget(value,signalField,signalField.matchId||object.id);
            if(match.ambiguous) report.ambiguous++;
            if(match.invalid && value!==undefined) report.incomplete=true;
            if(lastSignal===row.t){
              values[values.length-1]=null;
              report.ambiguous++;
              return;
            }
            if(lastSignal!==undefined && row.t-lastSignal>maxGap && values.at(-1)!==null){
              times.push(lastSignal+Math.floor((row.t-lastSignal)/2));values.push(null);
            }
            times.push(row.t);
            values.push(targetNumber(match.value,signalField.value));
            lastSignal=row.t;
          }
        };
        for await(const batch of queryBatches(ds,ch.id,ds.info.startNs,ds.info.endNs,"",signal)){
          for(const row of batch.rows){
            signal.throwIfAborted();
            if(++messages>capRows || (bytes+=row.size)>capBytes){
              if(pending) await consume(pending,duplicates);
              report.incomplete=true;
              break outer;
            }
            if(pending?.ns===row.ns){duplicates=true;continue;}
            if(pending) await consume(pending,duplicates);
            pending=row;duplicates=false;
          }
        }
        if(pending) await consume(pending,duplicates);
      }
    }
  } catch(error) {
    if(!(error instanceof AuditLimit)) throw error;
    report.incomplete=true;
  }
  if(!Number.isFinite(report.startNs)){report.startNs=source.info.startNs;report.endNs=source.info.endNs;}
  if(signalField) report.curve=targetCurve(signalField.topic,signalField.value,times,values);
  return report;
}
