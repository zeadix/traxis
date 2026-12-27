import type {RecorderTopic} from "./recorderBudget";
export type Codec = "raw"|"jpeg"|"h264"|"hevc";
export type Policy={codec:Codec; width?:number; height?:number; fps?:number; bitrate?:number;
  quality?:number; gop?:number; crf?:number; encoder?:string; keepOriginal?:boolean};
export type Policies=Record<string,Policy>;
export type Estimate={storageRate?:number|null;rate:number|null;remainingSeconds:number|null;
  cameras:Record<string,{encoder:string; width:number; height:number; fps?:number; rate:number|null}>};

export const presets: Record<"raw"|"hd"|"balanced"|"long"|"frame",Policy>={
  raw:{codec:"raw"},
  hd:{codec:"h264",width:1920,height:1080,fps:30,bitrate:6000,gop:1,encoder:"auto"},
  balanced:{codec:"h264",width:1280,height:720,fps:15,bitrate:2000,gop:1,encoder:"auto"},
  long:{codec:"h264",width:960,height:540,fps:10,bitrate:1000,gop:1,encoder:"auto"},
  frame:{codec:"jpeg",width:0,height:0,fps:0,quality:90},
};

export function compatibleEncoders(codec:Codec,encoders:string[]) {
  if(codec==="raw")return [];
  if(codec==="jpeg")return encoders.filter(name=>name==="mjpeg");
  return encoders.filter(name=>name===(codec==="hevc"?"libx265":"libx264") || name.startsWith(codec+"_"));
}

export function applyCameraPreset(channels:RecorderTopic[], previous:Policies, value:Policy):Policies{
  const next={...previous};
  for(const t of channels){
    if(value.codec==="raw")delete next[t.name];
    else if(t.image?.transcodable)next[t.name]={...value};
  }
  return next;
}

export function selectedPolicies(policies:Policies,selected:string[]):Policies{
  return Object.fromEntries(Object.entries(policies).filter(([topic,p])=>
    p.codec!=="raw" && (selected.length===0 || selected.includes(topic))));
}

export function policyError(policies:Policies,channels:RecorderTopic[],supported:string[],encoders:string[]){
  for(const [name,p] of Object.entries(policies)){
    const source=channels.find(t=>t.name===name);
    const choices=compatibleEncoders(p.codec,encoders);
    if(!source?.image?.transcodable || !supported.includes(p.codec) || !choices.length ||
      (p.encoder && p.encoder!=="auto" && !choices.includes(p.encoder)))return name;
    for (const [v,min,max,fractional] of [
      [p.width,0,16384,false],[p.height,0,16384,false],[p.fps,0,240,true],[p.bitrate,1,500000,false],
      [p.quality,1,100,false],[p.gop,.1,10,true],[p.crf,0,51,false],
    ] as const){
      if(v!==undefined && (!Number.isFinite(v)||v<min||v>max||(!fractional&&!Number.isInteger(v)))) return name;
    }
    const {width,height}=source.image;
    const scale=Math.min(1,(p.width||width)/width,(p.height||height)/height);
    if(!(width*scale>=2 && height*scale>=2) || (p.fps && p.fps<0.1))return name;
    if(p.bitrate!=null && p.crf!=null)return name;
  }
  return null;
}
