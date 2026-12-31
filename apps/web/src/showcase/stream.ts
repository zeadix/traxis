import type { ChannelLike, WorkspaceLayout } from "../panels/registry";
import digests from "./streamDigests.json" with {type:"json"};

export const streamLevels = ["light", "standard", "smooth", "stress"] as const;
export type StreamLevel = typeof streamLevels[number];
export const streamBytes: Record<StreamLevel,number> = {
  light:digests.light.bytes, standard:digests.standard.bytes, smooth:digests.smooth.bytes, stress:digests.stress.bytes,
};

export const streamLabels: Record<StreamLevel,string> = {
  light:"4 × 720p15", standard:"9 × 1080p15", smooth:"9 × 1080p30", stress:"9 × 1080p15 + 100k",
};

function localStreams() {
  const preview = typeof location !== "undefined" && location.protocol==="http:" &&
    ["localhost","127.0.0.1","[::1]"].includes(location.hostname);
  return import.meta.env?.DEV || preview;
}

// The 30 fps bundle is local until separately reviewed and published to R2.
export function streamChoices(local = localStreams()) {
  return streamLevels.filter(level=>local || level!=="smooth");
}

/** Resolve only named bundles. Never derive a host from a URL parameter. */
export function streamUrl(level: StreamLevel) {
  if (!streamLevels.includes(level)) throw Error("Unknown stream profile");
  const dir = localStreams() ? "/showcase" : "https://traxis.zeadix.com/samples";
  return dir + "/stream-" + level + ".xvp";
}

/** 0: fusion view. 1: full camera wall. 2: sensor timing beside live frame timing. */
export function streamLayout(channels:ChannelLike[], index=0): WorkspaceLayout {
  const id=(topic:string)=>channels.find(c=>c.topic===topic)?.id ?? null;
  const windows: WorkspaceLayout["windows"] = {};
  const cameras=channels.filter(c=>c.kind==="video");
  const count=cameras.length;
  // The converter assigns track numbers by rate. Order by the optical axis instead.
  const directions = count===9 ? [
    "front_left","front","front_right","left","roof","right","rear_left","rear","rear_right",
  ] : ["front","rear","left","right"];
  const rows=directions.flatMap(name=>{
    const camera=cameras.find(c=>c.topic==="/sensors/cameras/"+name+"/raw_image");
    if(camera?.trackId==null || camera.trackId<0)return [];
    const key="v"+camera.trackId;
    return [{id:key,key,topic:camera.topic}];
  });
  windows.wall={id:"wall",type:"wall",bindId:null,settings:{
    fit:"contain",quality:"original",showName:true,showRate:true,showDelta:true,showTimestamp:index===2,streamReadout:true,
    wallPlan:{auto:true,primary:false,rows,grid:count===4?"2x2":count===9?"3x3":"auto"},
  }};
  if(index===1)return {version:1,windows,tree:"wall"};
  if(index===2) {
    windows.health={id:"health",type:"health",bindId:null};
    return {version:1,windows,tree:{type:"split",direction:"row",children:["wall","health"],splitPercentages:[65,35]}};
  }
  const sceneChannels=["/planning/scene/objects","/map/lane_lines","/sensors/lidar/points"].map(id).filter(n=>n!==null);
  windows.scene3d={id:"scene3d",type:"scene3d",bindId:sceneChannels[0]??null,settings:{
    sceneChannels,robotFixedFrame:"base_link",initialView:{yaw:-2.75,pitch:.58,dist:32,target:[5,0,1]},
    sceneStyle:{preset:"wireframe",cloud:{mode:"field",field:"intensity",palette:"icefire",min:0,max:255,size:1.5}},
  }};
  const state=id("/vehicle/state");
  windows.plot={id:"plot",type:"plot",bindId:state,settings:{
    series:state===null?[]:["speed_mps","front_distance_m"].map(path=>({channelId:state,path,filter:""})),
  }};
  return {version:1,windows,tree:{type:"split",direction:"row",splitPercentages:[60,40],children:[
    "wall",{type:"split",direction:"column",children:["scene3d","plot"],splitPercentages:[68,32]},
  ]}};
}
