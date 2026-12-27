import {videoConfig} from "../codec-config.ts";
import {transformsOf,transformSnapshot,type Edge} from "../ros/transformTree.ts";

export type VideoSample = {key:boolean; ptsNs:number; configBase64?:string};
type Packet = {pts:number; bytes:Uint8Array; key:number};
type Track = {id:number; config:Uint8Array; frames:Packet[]; first:number; bytes:number};
type Pose = {time:number; edge:Edge; fixed:boolean};
const MAX_VIDEO = 256 * 1024 * 1024;

function checkNals(bytes:Uint8Array, avc:boolean, config:boolean) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const types=new Set<number>();
  for(let i=0;i<bytes.length;){
    const size=view.getUint32(i,true);
    i+=4;
    if(size<(avc?1:2)||i+size>bytes.length) throw RangeError("invalid NAL size");
    const type=avc ? bytes[i]&31 : (bytes[i]>>1)&63;
    if(config && size>65535) throw RangeError("invalid video configuration");
    types.add(type);
    i+=size;
  }
  if(!config && ![...types].some(t=>avc?t>=1&&t<=5:t<=31)) throw Error("missing picture");
  if(config && !(avc?[7,8]:[32,33,34]).every(t=>types.has(t))) throw Error("missing parameter sets");
  return avc?types.has(5):[16,17,18,19,20,21].some(t=>types.has(t));
}

// Tracks have their own decode order. Concatenate once at finish so the
// player sees the same global frame offsets as for a native XVP package.
export class RecordingMedia {
  private tracks=new Map<number,Track>();
  private frames:Packet[]=[];
  private bytes=0;
  private poses=new Map<number,Map<string,Pose[]>>();
  get count(){return this.tracks.size;}
  get usage(){return this.bytes;}
  get limit(){return MAX_VIDEO;}
  add(id:number, encoding:string, sample:VideoSample, bytes:Uint8Array){
    const prior=this.tracks.get(id);
    const avc=encoding==="xvp-avc";
    if(!avc&&encoding!=="xvp-hevc") return false;
    if(this.bytes+bytes.length>MAX_VIDEO || !bytes.length || !Number.isFinite(sample.ptsNs) ||
       typeof sample.key!=="boolean" || sample.ptsNs<0 || (prior && (sample.ptsNs<=prior.frames.at(-1)!.pts ||
       sample.configBase64!==undefined))) return false;
    try{
      if(checkNals(bytes,avc,false)!==sample.key) return false;
      let track=prior;
      if(!track){
        if(!sample.key || !sample.configBase64 || sample.configBase64.length>131072 || this.tracks.size>=64) return false;
        const config=Uint8Array.from(atob(sample.configBase64),c=>c.charCodeAt(0));
        checkNals(config,avc,true);
        if(videoConfig(config).codec.startsWith("avc")!==avc) return false;
        track={id,config,frames:[],first:0,bytes:0};
        this.tracks.set(id,track);
      }
      const key=sample.key?track.frames.length:track.frames.at(-1)!.key;
      track.frames.push({pts:sample.ptsNs,key,bytes});
      this.bytes+=bytes.length;
      track.bytes+=bytes.length;
      return true;
    } catch {return false;}
  }
  finish(){
    this.frames=[];
    for(const track of this.tracks.values()){
      track.first=this.frames.length;
      for(const frame of track.frames) this.frames.push(frame);
    }
  }
  has(id:number){return this.tracks.has(id);}
  info(){
    return [...this.tracks.values()].map(({id,frames,bytes})=>{
      const duration=frames.at(-1)!.pts-frames[0].pts;
      return {kind:"video", id, frames:frames.length, bitrate:duration>0?Math.round(bytes*8e9/duration):0};
    });
  }
  first(id:number){return this.tracks.get(id)?.first??0;}
  length(id:number){return this.tracks.get(id)?.frames.length??0;}
  pts(i:number){return this.frames[i]?.pts??0;}
  key(i:number){
    for(const track of this.tracks.values()){
      const frame=track.frames[i-track.first];
      if(frame) return track.first+frame.key;
    }
    return -1;
  }
  frame(id:number,i:number){return this.tracks.get(id)?.frames[i-this.first(id)]?.bytes.slice()??new Uint8Array();}
  config(id:number){return this.tracks.get(id)?.config.slice()??new Uint8Array();}
  seek(time:number){
    const hits:Record<number,number>={};
    for(const track of this.tracks.values()){
      const i=latest(track.frames,time,f=>f.pts);
      if(i>=0)hits[track.id]=track.first+i;
    }
    return JSON.stringify(hits);
  }
  transform(id:number,topic:string,time:number,value:unknown){
    const fixed=/(^|\/)tf_static$/.test(topic);
    const children=this.poses.get(id)??new Map<string,Pose[]>();
    for(const edge of transformsOf(value,time,true)){
      const list=children.get(edge.child)??[];
      list.push({time,edge,fixed});
      children.set(edge.child,list);
    }
    if(children.size)this.poses.set(id,children);
  }
  snapshot(ids:Uint16Array,time:number,root:string){
    const merged=new Map<string,Edge>();
    for(const id of ids)for(const [child,list] of this.poses.get(id)??[]){
      for(let i=latest(list,time,row=>row.time);i>=0;--i){
        const {edge,fixed}=list[i];
        if(!fixed && edge.stamp>time)continue;
        if(!merged.has(child)||merged.get(child)!.stamp<=edge.stamp)
          merged.set(child,fixed?{...edge,stamp:time}:edge);
        break;
      }
    }
    return transformSnapshot(merged,time,root);
  }
}

function latest<T>(rows:T[], time:number, read:(entry:T)=>number){
  let lo=0,hi=rows.length;
  while(lo<hi){
    const m=(lo+hi)>>>1;
    if(read(rows[m])<=time)lo=m+1;else hi=m;
  }
  return lo-1;
}
