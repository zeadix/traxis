import type { DataSource } from "../datasource";
import type { Channel } from "../review";
import type { ReviewEvent } from "../EventTrack";
import { transformsOf } from "../ros/transformTree";
import { parseCameraCalibration } from "../scene/camera";
import { bytesOf, queryBatches, type QueryRow } from "./queryStream";
import { validCalibration, calibrationIntervals, transformIntervals } from "./spatialAudit";
import { AuditLimit, type ScanRequest } from "./eventAudit";
import type words from "./eventWords.json";

const calibration=(ch:Channel)=>/camera_?(?:info|calibration|paramsbev)/i.test(ch.topic+" "+ch.schemaName);
const tf=(ch:Channel)=>/(?:^|\/)tf(?:_static)?$|frame_?transforms?$/i.test(ch.topic) ||
  /(?:Frame_?Transforms?|TFMessage|TransformStamped)$/i.test(ch.schemaName??"");

async function valueOf(ds:DataSource,ch:Channel,row:QueryRow,camera:boolean,signal:AbortSignal) {
  if (row.base64===undefined) return row.value;
  const bytes=bytesOf(row);
  if (/json/i.test(ch.encoding)) return JSON.parse(new TextDecoder().decode(bytes));
  if (/^(ros1|cdr)$/i.test(ch.encoding) && ds.ros_decode_message) {
    // Never attribute a neighboring message to this sample. At Unix epoch
    // the nearest representable JS time can precede the actual timestamp.
    const time=BigInt(row.t)<BigInt(row.ns)?row.t+2**(Math.floor(Math.log2(row.t))-52):row.t;
    const raw=String(ds.queryReady?await ds.queryReady("ros_decode_message",[ch.id,time]):ds.ros_decode_message(ch.id,time));
    signal.throwIfAborted();
    if (raw.match(/"t":(\d+),"size":/)?.[1]!==row.ns) throw new Error(ch.topic);
    return JSON.parse(raw).value;
  }
  if (camera) return parseCameraCalibration(bytes);
  throw new Error(ch.topic);
}
export function spatialReader(channels:Channel[],health:ScanRequest["health"],w:typeof words.en,emit:(e:ReviewEvent)=>void) {
  const edges:Parameters<typeof transformIntervals>[0]=[];
  const cameras=new Map<string,Parameters<typeof calibrationIntervals>[0]>();
  const failed=new Set<string>();
  let budget=200000;
  let start=Infinity,end=-Infinity;
  let hasTf=false,hasCamera=false;
  const images=channels.some(c=>c.kind==="video" || c.kind==="image");
  const spatial=channels.some(c=>/pointcloud|laserscan|posearray/i.test(c.topic+" "+c.schemaName));
  return {
    async read(ds:DataSource,ch:Channel,signal:AbortSignal) {
      const camera=calibration(ch);
      if (!camera && !tf(ch)) return;
      const {startNs,endNs}=ds.info;
      const key=camera?ch.topic:"TF";
      if (camera) {
        hasCamera=true;
        if (!cameras.has(key)) cameras.set(key,[]);
      } else hasTf=true;
      if (failed.has(key)) return;
      const fixed=/(?:^|\/)tf_static$/i.test(ch.topic);
      try {
        let previous:string|undefined;
        for await (const batch of queryBatches(ds,ch.id,Math.max(0,startNs-4096),endNs+4096,"",signal)) {
          for (const row of batch.rows) {
            signal.throwIfAborted();
            if (previous===row.ns && row.base64!==undefined && /^(ros1|cdr)$/i.test(ch.encoding)) throw new Error(key);
            previous=row.ns;
            const value=await valueOf(ds,ch,row,camera,signal);
            if (camera) {
              if (--budget<0) throw new AuditLimit();
              cameras.get(key)!.push({at:row.t,valid:validCalibration(value)});
            } else {
              const list=value?.frameTransforms??value?.transforms??[value];
              if (!Array.isArray(list)) throw new Error(key);
              const transforms=list.map(item=>({...item,
                parent_frame_id:item?.parent_frame_id??item?.parent?.frame_id??item?.parent,
                child_frame_id:item?.child_frame_id??item?.child?.frame_id??item?.child}));
              const valid=transformsOf({transforms},row.t,true);
              if (valid.length!==list.length) throw new Error(key);
              for (const {parent,child} of valid) {
                if (--budget<0 || parent.length>512 || child.length>512) throw new AuditLimit();
                edges.push({at:row.t,parent,child,fixed});
              }
            }
          }
        }
      } catch (e) {
        failed.add(key);
        throw e;
      }
    },
    page(ds:DataSource) {start=Math.min(start,ds.info.startNs); end=Math.max(end,ds.info.endNs);},
    finish() {
      if (!Number.isFinite(start)) return;
      const {fixed,target,ageMs}=health??{fixed:"",target:"",ageMs:1000};
      const all=(label:string)=>emit({from:start,at:start,to:end,kind:"health",clock:"log",label});
      if (images && !hasCamera) all(w.missingCamera);
      if (spatial && !hasTf && !fixed) all(w.missingTF);
      for (const [topic,rows] of cameras) {
        if (!failed.has(topic)) calibrationIntervals(rows,topic,start,end,w,emit);
      }
      if (!failed.has("TF")) transformIntervals(edges,start,end,ageMs*1e6,fixed,target,w,emit);
    }
  };
}
