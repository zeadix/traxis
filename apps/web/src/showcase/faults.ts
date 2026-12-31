import type {ChannelLike,WorkspaceLayout} from "../panels/registry";
import {TelemetrySource} from "../telemetry/source.ts";
import {openFusion} from "../telemetry/fusion.ts";
import {streetState} from "../telemetry/lidarCity.ts";
import {demoInner} from "../telemetry/projects.ts";
import {labels} from "../telemetry/labels.ts";

const stamp=(ns:number)=>({sec:Math.floor(ns/1e9),nanosec:ns%1e9});
const lidarLost=(ns:number)=> ns>=15e9 && ns<18e9;
const tfLost=(ns:number)=> ns>=20e9 && ns<23e9;
const skew=(ns:number)=> ns>=5e9 && ns<12e9 ? 120_000_000+Math.floor((ns-5e9)/1e8)*1_000_000 : 0;

class Incident extends TelemetrySource {
  override ingestJson(topic:string,schema:string,ns:number,value:unknown,size?:number) {
    if(topic==="/lidar/points" && lidarLost(ns)) return true;
    // The camera clock lags the recording clock. The actual exposure stays on the scene clock.
    if(schema==="traxis.demo.CameraImage" || topic==="/lidar/points") {
      const drift=topic==="/cameras/front/image"?skew(ns):0;
      const time=ns-drift;
      return super.ingestJson(topic,schema,ns,{...(value as object),header:{stamp:stamp(time)},stamp_ns:time,delay_ms:drift/1e6});
    }
    return super.ingestJson(topic,schema,ns,value,size);
  }
}

export function incident(url:string,signal:AbortSignal) {
  signal.throwIfAborted();
  const ds=new Incident(url);
  const send=(topic:string,schema:string,ns:number,value:unknown)=>{
    if(!ds.ingestJson(topic,schema,ns,value))throw Error(labels().deviceError);
  };
  for (let tick=0;tick<=300;tick++) {
    const ns=tick*100_000_000;
    const state=streetState(tick);
    const {distance_m:x}=state;
    const header={stamp:stamp(ns)};
    const lost=ns>=10e9 && ns<16e9;
    const can=ns>=25e9 && ns<29e9;
    const fault=can?"CAN":tfLost(ns)?"TF":lidarLost(ns)?"LIDAR":lost?"GPS":skew(ns)?"CAMERA":"OK";
    send("/gps/fix","sensor_msgs/msg/NavSatFix",ns,lost ?
      {header,status:{status:-1}} : {header,status:{status:2},latitude:31.21,longitude:121.48+x/95290,altitude:8});
    if(!tfLost(ns))send("/tf","foxglove.FrameTransforms",ns,{transforms:[
      {timestamp:{sec:header.stamp.sec,nsec:header.stamp.nanosec},parent_frame_id:"map",child_frame_id:"base_link",
        translation:{x,y:0,z:0},rotation:{x:0,y:0,z:0,w:1}},
    ]});
    send("/can/speed","traxis.VehicleSpeed",ns,{header,speed_mps:can?67:state.speed_mps,valid:!can});
    send("/status","traxis.SensorState",ns,{header,fault,camera_skew_ms:skew(ns)/1e6});
    if (tick%10===0) send("/diagnostics","diagnostic_msgs/msg/DiagnosticArray",ns,{header,
      status:[["CAMERA",!!skew(ns)],["GPS",lost],["LIDAR",lidarLost(ns)],["TF",tfLost(ns)],["CAN",can]].map(
        ([name,active])=>({name,level:active?2:0,message:active?"ERROR":"OK",hardware_id:name,values:[]}))});
  }
  const log=[
    [0,"OK"],[5,"CAMERA_CLOCK_DRIFT"],[10,"GPS_INVALID"],[12,"CAMERA_OK"],[15,"LIDAR_GAP"],[16,"GPS_OK"],
    [18,"LIDAR_OK"],[20,"TF_TIMEOUT"],[23,"TF_OK"],[25,"CAN_OUT_OF_RANGE"],[29,"SYSTEM_OK"],
  ] as const;
  for(const [at,msg] of log)send("/rosout","rosgraph_msgs/Log",at*1e9,{level:msg.endsWith("OK")?1:3,msg,name:"sensors"});
  const source=openFusion(ds,signal);
  const cloud=source.preparedCloud!;
  source.preparedCloud=(id,ns)=>lidarLost(ns)?undefined:cloud(id,ns);
  return source;
}

export function incidentLayout(channels:ChannelLike[]):WorkspaceLayout {
  const {windows:{scene3d,demoCockpit}}=demoInner("fusion",1,channels);
  const bind=(topic:string)=>channels.find(c=>c.topic===topic)?.id??null;
  const series=[["/can/speed","speed_mps"],["/fusion/state","speed_mps"],["/status","camera_skew_ms"]]
    .map(([topic,path])=>({channelId:bind(topic),path,filter:""}));
  return {version:1,windows:{
    scene3d,demoCockpit,health:{id:"health",type:"health",bindId:null},
    map:{id:"map",type:"map",bindId:bind("/gps/fix")},
    events:{id:"events",type:"log",bindId:bind("/rosout")},
    diagnostics:{id:"diagnostics",type:"diagnostics",bindId:bind("/diagnostics")},
    states:{id:"states",type:"states",bindId:bind("/status"),settings:{pa:"fault"}},
    plot:{id:"plot",type:"plot",bindId:null,settings:{series}},
  },tree:{type:"split",direction:"row",splitPercentages:[49,51],children:[
    {type:"split",direction:"column",splitPercentages:[62,38],children:[
      {type:"tabs",tabs:["scene3d","map"],activeTabIndex:0},
      {type:"split",direction:"row",splitPercentages:[38,62],children:["demoCockpit","plot"]}]},
    {type:"split",direction:"column",splitPercentages:[57,43],children:[
      "health",{type:"tabs",tabs:["events","diagnostics","states"],activeTabIndex:0}]}
  ]}};
}
