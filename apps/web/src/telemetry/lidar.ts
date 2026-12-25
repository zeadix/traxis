import type {DataSource} from "../datasource";
import type {ExtDataSource} from "../extensions/extDataSource";
import {lastScan, scanPeriodNs, streetState} from "./lidarCity.ts";
import {color, fields, frameId, lidarFrame, stride, type Scan} from "./lidarFrame.ts";
import {labels} from "./labels.ts";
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
  ds.finish();
  return ds;
}
