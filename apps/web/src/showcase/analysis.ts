import type {ChannelLike,PanelInstance,WorkspaceLayout} from "../panels/registry";
import {demoInner,isDrivingDemo} from "../telemetry/projects.ts";
import type {MosaicNode} from "../dock/types";

type Tree=MosaicNode<string>;
const split=(direction:"column"|"row",first:Tree,second:Tree,ratio=50):Tree=>({
  type:"split",direction,children:[first,second],splitPercentages:[ratio,100-ratio],
});

// Keep the everyday layout intact. Analysis views reuse the exact source IDs
// and fields of this recording, so exported selections still point to the data.
const plots:Record<string,[string,string[],string[]]>={
  aeb:["/aeb/state",["brake_command_pct","brake_pct"],["lead_distance_m","closing_mps"]],
  regen:["/battery_state",["thermal_spread_c","cell_spread_mv"],["power_kw","recovered_wh"]],
  can:["/can/state",["speed_mps","command_speed_mps"],["brake_pct"]],
  quadruped:["/quadruped/state",["missed_contacts"],["rr_force_n"]],
  biped:["/biped/state",["com_lateral_m","cop_lateral_m","lateral_correction_m"],["left_force","right_force"]],
  "quad-flight":["/quad-flight/state",["altitude_m","target_alt_m"],["altitude_error_m"]],
  "harbor-ais":["/harbor-ais/state",["received_targets","valid_targets"],["rudder_deg","target_rudder_deg"]],
  arm:["/arm/tracking",["target_rad","feedback_rad"],["error_rad"]],
  amr:["/amr/tracking",["deviation_m"],[]],
  drive:["/vehicle/state",["speed_kph"],["steering_deg"]],
};
export function hasAnalysis(id:string,channels:ChannelLike[]) {
  if(isDrivingDemo(id))return channels.some(c=>c.topic==="/"+id+"/state") &&
    channels.some(c=>c.schemaName==="traxis.demo.DrivingState");
  return id==="fusion" || id==="lidar" ||
    (Object.hasOwn(plots,id)&&channels.some(c=>c.topic===plots[id][0]));
}
export function analysisView(id:string,channels:ChannelLike[],base:WorkspaceLayout):WorkspaceLayout|undefined {
  const channel=(topic:string)=>channels.find(c=>c.topic===topic)?.id;
  if(!hasAnalysis(id,channels))return;
  if(isDrivingDemo(id))return demoInner(id,1,channels);
  if(id==="fusion") {
    const {image,demoCockpit}=demoInner("fusion",1,channels).windows;
    const make=(key:string,title:string,topic:string)=>({...image,id:key,title,
      settings:{...image.settings,calibChannel:channel(topic)}});
    return {version:1,tree:split("column",split("row","original","shift"),"demoCockpit",72),windows:{
      demoCockpit,
      original:make("original","A · Δcx = 0 px","/cameras/front/camera_info"),
      shift:make("shift","B · Δcx = +42 px","/exercise/front/shifted_info"),
    }};
  }
  if(id==="lidar") {
    const near=channel("/lidar/bumper");
    if(near===undefined)return;
    const make=(key:string,index:number,sceneChannels:number[])=>{
      const scene=demoInner("lidar",index,channels).windows.scene3d;
      return {...scene,id:key,bindId:sceneChannels[0],settings:{...scene.settings,sceneChannels,
        initialView:{yaw:-2.95,pitch:.65,dist:12,target:[6,0,.4]}}};
    };
    const roof=channel("/lidar/points");
    if(roof===undefined)return;
    const {demoCockpit}=demoInner("lidar",0,channels).windows;
    return {version:1,tree:split("row",split("column","fused","demoCockpit",71),split("column","roof","near"),58),windows:{
      demoCockpit,
      fused:make("fused",0,[roof,near]),near:make("near",0,[near]),roof:make("roof",1,[roof]),
    }};
  }
  const [topic,a,b]=plots[id],bindId=channel(topic)!;
  const chart=(id:string,paths:string[]):PanelInstance=>({id,type:"plot",bindId,settings:{
    series:paths.map(path=>({channelId:bindId,path,filter:""})),
  }});
  const windows:WorkspaceLayout["windows"]={first:chart("first",a)};
  if(b.length)windows.second=chart("second",b);
  const original=Object.values(base.windows).find(w=>w.type==="scene3d");
  if(original)windows.scene={...original,id:"scene"};
  else windows.scene={id:"scene",type:"raw",bindId};
  const detail:PanelInstance= id==="drive"?{id:"detail",type:"health",bindId:null}
    : id==="can"?{id:"detail",type:"table",bindId:channel("/can/rx")??null}
    : {id:"detail",type:"raw",bindId};
  windows.detail=detail;
  const instrument:Record<string,PanelInstance["type"]>={
    arm:"joints",amr:"demoChassis",quadruped:"proR1",biped:"proR1","quad-flight":"proC3","harbor-ais":"proM2",
  };
  const type=instrument[id]??"demoCockpit";
  const device=Object.values(base.windows).find(w=>w.type===type);
  if(device)windows.device={...device,id:"device",settings:type==="demoCockpit"
    ?{...device.settings,steeringFocus:true}:device.settings};
  const detailRow=device ? split("row","device","detail",48) : "detail";
  return {version:1,windows,tree:split("row",split("column","scene",detailRow,59),
    b.length?split("column","first","second"):"first",48)};
}
