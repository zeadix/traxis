import type {DataSource} from "../datasource";
import type {ExtDataSource} from "../extensions/extDataSource";
import {lastScan, scanPeriodNs, streetState} from "./lidarCity.ts";
import {color, fields, frameId, lidarFrame, stride, type Scan} from "./lidarFrame.ts";
import {labels} from "./labels.ts";
import {bumperScan} from "./blindZone.ts";
import {frameCache} from "./frameCache.ts";

export function scanCache(signal:AbortSignal) {
  return frameCache<Scan>(signal,()=>new Worker(new URL("./lidar.worker.ts",import.meta.url),{type:"module"}),lidarFrame);
}

export function addLidar(ds:ExtDataSource & DataSource, signal:AbortSignal, stateTopic:string) {
  const topic = "/lidar/points";
  // Keep the indexed JSON messages small and inspectable. Each one identifies
  // a complete reproducible scan, including its timebase and field layout.
  for (let index=0;index<=lastScan;index++) {
    const time = index*scanPeriodNs;
    const descriptor = {synthetic:true, scan:index, frame_id:frameId, point_stride:stride,
      fields:fields.map(f=>f.name), stamp_ns:time};
    if (!ds.ingestJson(topic,"traxis.demo.PointCloud",time,descriptor) ||
        !ds.ingestJson(stateTopic,"traxis.demo.StreetState",time,streetState(index))) {
      throw new Error(labels().deviceError);
    }
  }

  const id = ds.channelIdOf(topic);
  const cache = scanCache(signal);
  ds.samplePeriodNs = scanPeriodNs;
  ds.prewarm = cache.prewarm;
  ds.preparedCloud = (channel,time)=>{
    if (channel!==id) return;
    const scan = cache.read(time);
    if (!scan) return;
    const {bytes,decoded} = scan;
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    return {frameId,...color,decoded:{...decoded,fields:{fields,view,base:i=>i*stride}}};
  };
}

export function openLidar(ds:ExtDataSource & DataSource, signal:AbortSignal):DataSource {
  addLidar(ds,signal,"/lidar/state");
  const topic="/lidar/bumper";
  for(let i=0;i<=lastScan;i++) {
    if(!ds.ingestJson(topic,"traxis.demo.PointCloud",i*scanPeriodNs,{
      synthetic:true,frame_id:frameId,stamp_ns:i*scanPeriodNs,scan:i,beams:16,range_m:16,
    }))throw Error(labels().deviceError);
  }
  const secondary=ds.channelIdOf(topic);
  let cached:ReturnType<typeof bumperScan>,last=-1;
  const roof=ds.preparedCloud!;
  ds.preparedCloud=(id,time)=>{
    if(id!==secondary)return roof(id,time);
    if(signal.aborted)return;
    const frame=Math.floor(time/scanPeriodNs);
    if(frame!==last){cached=bumperScan(frame);last=frame;}
    return cached;
  };
  signal.addEventListener("abort",()=>{cached=undefined;},{once:true});
  ds.finish();
  return ds;
}
