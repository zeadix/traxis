export interface CameraInfo {
  width:number; height:number; format:string; transcodable:boolean;
}
export interface RecorderTopic {
  name:string; type:string; hz:number; rate?:number; image?:CameraInfo;
  selected?:number; filtered?:number; committed?:number; dropped?:number; encoded?:number; skipped?:number; outputBytes?:number;
}
export interface RecorderStats {
  archiveShared?:boolean|null; archiveFree?:number|null; archiveOutstanding?:number;
  selectedRate?:number; remainingSeconds?:number|null; bufferSeconds?:number;
  preSeconds?:number; bufferLimit?:number; committed?:number; committedBytes?:number;
  reordered?:number; snapshots?:number; error?:string;
}
export function recordingBudget(topics:RecorderTopic[], selected:string[], free:number, stats:RecorderStats, active:boolean, reserve=0) {
  const channels=topics.filter(t=>!selected.length||selected.includes(t.name));
  const rate=active && stats.selectedRate!=null ? stats.selectedRate :
    channels.every(t=>t.rate!=null)?channels.reduce((total,t)=>total+(t.rate??0),0):0;
  let available:number|null=free;
  if(stats.archiveShared!==undefined){
    const outstanding=stats.archiveOutstanding??0;
    available=stats.archiveShared==null||stats.archiveFree==null?null:stats.archiveShared?
      (free-outstanding)/2:Math.min(free,stats.archiveFree-reserve-outstanding);
  }
  const seconds=available!=null && rate>0 && Number.isFinite(rate)? Math.max(0,available)/rate:null;
  const memory=rate>0 && stats.bufferLimit!=null? stats.bufferLimit/rate:null;
  return {
    rate,
    remaining:active && stats.remainingSeconds!==undefined?stats.remainingSeconds:seconds,
    seconds:memory===null?null:Math.min(stats.preSeconds??Infinity,memory),
    short:memory!==null && stats.preSeconds!=null && memory<stats.preSeconds,
  };
}
