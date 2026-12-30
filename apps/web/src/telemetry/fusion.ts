import type {DataSource,PreparedImage} from "../datasource";
import type {ExtDataSource} from "../extensions/extDataSource";
import {cameras} from "./cityRig.ts";
import {drawCityCamera} from "./cityCamera.ts";
import {addFusionGeometry, type FusionOptions} from "./fusionGeometry.ts";
import {frameCache} from "./frameCache.ts";
import {addLidar} from "./lidar.ts";
import {lastScan,scanPeriodNs} from "./lidarCity.ts";
import {labels} from "./labels.ts";

type Exposure = {index:number; images:Uint8Array<ArrayBuffer>[]};
const encoder=new TextEncoder();

// Used only for forced reads and WebViews without an offscreen JPEG encoder.
// A single scratch surface is sufficient because all four captures are synchronous.
function drawExposure(index:number):Exposure {
  const canvas=document.createElement("canvas");
  const images=cameras.map(c=>{
    canvas.width=c.width;
    canvas.height=c.height;
    const ctx=canvas.getContext("2d",{alpha:false});
    if (!ctx) throw new Error(labels().deviceError);
    drawCityCamera(ctx,index,c);
    const jpeg=canvas.toDataURL("image/jpeg",.91);
    return Uint8Array.from(atob(jpeg.slice(jpeg.indexOf(",")+1)),char=>char.charCodeAt(0));
  });
  return {index,images};
}

export function openFusion(ds:ExtDataSource & DataSource,signal:AbortSignal,options:FusionOptions={}):DataSource {
  const start=options.startNs??0;
  const sources=new Map<number,number>();
  for (const [i,c] of cameras.entries()) {
    const topic="/cameras/"+c.name+"/image";
    for (let index=0;index<=lastScan;index++) {
      const stamp=start+index*scanPeriodNs;
      if (!ds.ingestJson(topic,"traxis.demo.CameraImage",stamp,{
        synthetic:true,scan:index,stamp_ns:stamp,frame_id:c.name+"_optical",
        format:"jpeg",width:c.width,height:c.height,
      })) throw new Error(labels().deviceError);
    }
    sources.set(ds.channelIdOf(topic)!,i);
  }
  ds.snapshotTopics = ["/perception/objects"];
  addFusionGeometry(ds,options);
  if(options.cloud!==false) addLidar(ds,signal,"/fusion/state");
  ds.finish();

  const prepareCloud=ds.prewarm;
  const shotFor=(channel:number,view:number,frame:Exposure)=>{
    const bytes=frame.images[view], c=cameras[view];
    const info={channel,topic:"/cameras/"+c.name+"/image",frameId:c.name+"_optical",t:start+frame.index*scanPeriodNs,
      width:c.width,height:c.height,format:"jpeg",pixelEncoding:null,size:bytes.byteLength};
    return {info,bytes};
  };
  // Four independent asynchronous <img> swaps can expose different timestamps
  // in a single paint. Decode the group before publishing the shared clock.
  type Group={shots:Map<number,PreparedImage>; ready:boolean; wait:Promise<void>; cancel:()=>void};
  const ahead=2;
  const groups=new Map<number,Group>();
  let visible=-1, wanted=-1;
  const release=(index:number)=>{
    const group=groups.get(index);
    groups.delete(index);
    if (!group) return;
    group.cancel();
    group.shots.forEach(({image})=>{
      const url=image.src;
      if (!group.ready) image.removeAttribute("src");
      URL.revokeObjectURL(url);
    });
    group.shots.clear();
  };
  signal.addEventListener("abort",()=>{for(const index of groups.keys())release(index);},{once:true});
  const decode=async (frame:Exposure,group:Group)=>{
    try {
      for (const [id,view] of sources) {
        const {bytes,info}=shotFor(id,view,frame);
        const image=new Image();
        image.src=URL.createObjectURL(new Blob([bytes],{type:"image/jpeg"}));
        group.shots.set(id,{image,info});
      }
      await Promise.all(Array.from(group.shots.values(),({image})=>image.decode()));
      group.ready=true;
    } catch {
      // The byte path below handles unavailable decoders and reports failures.
      if (groups.get(frame.index)===group) release(frame.index);
    }
  };
  const queue=(frame:Exposure)=>{
    if (typeof Image==="undefined" || frame.index<wanted || frame.index>wanted+ahead) return;
    const existing=groups.get(frame.index);
    if (existing) return existing.wait;
    let cancel!:()=>void;
    const wait=new Promise<void>(resolve=>{cancel=resolve;});
    const group:Group={shots:new Map(),ready:false,wait,cancel};
    groups.set(frame.index,group);
    // A late decoder must never hold an obsolete seek or a cancelled open.
    void decode(frame,group).finally(cancel);
    return group.wait;
  };
  const cache=frameCache<Exposure>(signal,()=>new Worker(
    new URL("./cityCamera.worker.ts",import.meta.url),{type:"module"}),drawExposure,queue,ahead);
  const prepareImages=async (time:number)=>{
    if (signal.aborted || time<0 || !Number.isFinite(time)) return;
    const index=wanted=Math.min(lastScan,Math.floor(time/scanPeriodNs));
    // Retain the last presented set during seeks and predecode two sets ahead.
    for(const key of groups.keys()) if(key!==visible && (key<index || key>index+ahead)) release(key);
    await cache.prewarm(time);
    if (signal.aborted || wanted!==index || typeof Image==="undefined") return;
    const frame=cache.read(time);
    if (frame) await queue(frame);
    if (wanted===index && groups.get(index)?.ready) visible=index;
  };
  ds.prewarm=async time=>{await Promise.all([prepareCloud?.(time),prepareImages(time-start)]);};
  ds.preparedImage=(channel,ns)=>{
    const group=groups.get(Math.floor((ns-start)/scanPeriodNs));
    return group?.ready ? group.shots.get(channel) : undefined;
  };
  const image=(channel:number,ns:number)=>{
    const view=sources.get(channel);
    if (view===undefined) return;
    const frame=cache.read(ns-start);
    return frame && shotFor(channel,view,frame);
  };
  // Use the same packed image and projection paths as a recorded source,
  // including wall captures, zoom, overlays and the single-camera inspector.
  ds.image_message_bytes=(channel,ns)=>{
    const shot=image(channel,ns);
    if (!shot) return new Uint8Array();
    const header=encoder.encode(JSON.stringify(shot.info));
    const packed=new Uint8Array(4+header.length+shot.bytes.length);
    new DataView(packed.buffer).setUint32(0,header.length,true);
    packed.set(header,4);
    packed.set(shot.bytes,4+header.length);
    return packed;
  };
  ds.image_message=(channel,ns)=>{
    const shot=image(channel,ns);
    if (!shot) return "";
    let binary="";
    for(let i=0;i<shot.bytes.length;i+=8192) binary+=String.fromCharCode(...shot.bytes.subarray(i,i+8192));
    return JSON.stringify({...shot.info,base64:btoa(binary)});
  };
  return ds;
}
