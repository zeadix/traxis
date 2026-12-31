import type { DataSource } from "../../datasource";
import type { MosaicNode } from "../../dock/types";
import { TelemetrySource } from "../../telemetry/source.ts";
import { labels } from "../../telemetry/labels.ts";
import type { ChannelLike, PanelInstance, PanelType, WorkspaceLayout } from "../../panels/registry";
import { addGps } from "./gps.ts";

export type LabId = "sequence" | "gps-recovery" | "protocols" | "acoustics";

class LabSource extends TelemetrySource {
  override channels_json() {
    const channels=JSON.parse(super.channels_json()) as ChannelLike[];
    for (const ch of channels) if (ch.encoding==="wav") ch.kind=ch.recommendedPanel="audio";
    return JSON.stringify(channels);
  }
}

// The sequence goes through the indexed MCAP reader, never a merged JSON copy.
export async function openLab(id:Exclude<LabId,"sequence">, url:string, signal:AbortSignal):Promise<DataSource> {
  signal.throwIfAborted();
  const ds = new LabSource(url);
  switch (id) {
    case "gps-recovery": addGps(ds); break;
    case "protocols": await (await import("./protocols.ts")).addProtocols(ds,signal); break;
    case "acoustics": await (await import("./acoustics.ts")).addAcoustics(ds,signal); break;
    default: throw Error("Unsupported example");
  }
  signal.throwIfAborted();
  if (ds.rejectedCount || !ds.message_count()) throw Error(labels().deviceError);
  ds.finish();
  return ds;
}

type Tree = MosaicNode<string>;
const row = (a:Tree,b:Tree,left:number):Tree => ({type:"split",direction:"row",children:[a,b],splitPercentages:[left,100-left]});
const column = (a:Tree,b:Tree,top:number):Tree => ({type:"split",direction:"column",children:[a,b],splitPercentages:[top,100-top]});

export function labLayout(id:LabId,channels:ChannelLike[],_tracks:number[]=[]):WorkspaceLayout {
  const windows:WorkspaceLayout["windows"]={};
  const ch = (topic:string) => channels.find(c=>c.topic===topic);
  function panel(type:PanelType, topic?:string, settings?:PanelInstance["settings"]) {
    const key = "lab-"+id+"-"+type+"-"+Object.keys(windows).length;
    windows[key] = {id:key,type,bindId:topic ? ch(topic)?.id??null : null,settings};
    return key;
  }
  function plot(...fields:[string,string][]) {
    const series=fields.flatMap(([topic,path])=>{
      const source=ch(topic);
      return source ? [{channelId:source.id,path,filter:""}] : [];
    });
    return panel("plot",undefined,{series});
  }
  function map(primary:string,...extra:string[]) {
    return panel("map",primary,{mapPrimary:{topic:primary},mapBase:"none",
      mapExtra:extra.map(topic=>({topic,channel:ch(topic)?.id}))});
  }
  let tree:Tree;
  if (id==="gps-recovery") {
    const fix="/fleet/alpha/gps/fix";
    tree=row(column(map(fix,"/fleet/alpha/route","/fleet/bravo/gps/fix"),
      panel("demoCockpit","/fleet/alpha/vehicle/state",{singleTopic:true,steeringFocus:true}),67),
      column(plot([fix,"accuracy"],[fix,"cross_track_m"]),
        column(panel("states",fix,{pa:"status.status"}),panel("raw",fix,{view:"text"}),37),38),61);
  } else if (id==="protocols") {
    const bus="/can0/dbc/Motion_291", attitude="/sys_1/mavlink/ATTITUDE", vessel="/vessel/nmea/GPRMC";
    const mapping=Object.fromEntries(["speed_kph","steering_deg","throttle_pct","brake_pct"].map(key=>[key,{
      path:"signals."+key,topic:bus,schema:"dbc.Motion",encoding:"json",
    }]));
    tree=column({type:"split",direction:"row",children:[
      panel("demoCockpit",bus,{mapping}),panel("proA1",attitude),panel("proM1",vessel),
    ],splitPercentages:[34,33,33]},row(
      plot([bus,"signals.speed_kph"],[attitude,"roll_deg"],[vessel,"cog_deg"]),panel("raw",bus,{view:"text"}),62),57);
  } else if (id==="acoustics") {
    const motor="/motor/condition";
    tree=row(column(panel("image","/bearing/image"),panel("audio","/motor/microphone"),68),
      column(plot([motor,"vibration_mm_s"],[motor,"current_a"]),
      column(panel("states",motor,{pa:"impact"}),
        {type:"tabs",tabs:[panel("proC2",motor,{singleTopic:true,mapping:{current:{topic:motor,path:"current_a",schema:"traxis.demo.Condition",encoding:"json"}}}),
          panel("raw",motor,{view:"text"})],activeTabIndex:0},36),38),58);
  } else {
    const motion="/vehicle/motion";
    tree=row(column(panel("demoCockpit",motion),plot([motion,"speed_kph"],[motion,"brake_pct"]),58),
      column(panel("states",motion,{pa:"segment"}),panel("raw",motion,{view:"text"}),39),58);
  }
  return {version:1,windows,tree};
}
