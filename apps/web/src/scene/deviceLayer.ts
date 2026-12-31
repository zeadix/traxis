import type {DataSource} from "../datasource";
import type {Channel} from "../review";
import {read} from "../pro/read";
import {navWorld} from "./navWorld";
import {originalIds,isDrivingDemo} from "../telemetry/projects";
import {roadShape} from "./roadWorld";
import {SpatialHistory, standardPosition, bodyScale, spatialLayers, type SpatialOptions, type SpatialWorld} from "./spatial";
import {flightShape} from "./flightPose";
import {identity,rigid,compose} from "../robot/kinematics";
import {pickLink} from "../robot/robotScene";
import {rpyToQuat} from "../ros/urdf";
import {deviceShape,RotorMotion,type DeviceSample,type DeviceShape} from "./device";
import {parseSceneUpdate,type ParsedScene,type FrameXform,type ParseVisibility} from "./parse";
import type {ScenePaint} from "./appearance";

type Vec = [number,number,number];
export type BodyReplacement = (shape:DeviceShape,transform:FrameXform,sample:DeviceSample)=>ParsedScene|null|undefined;
export type DeviceStatus={mode:DeviceShape["mode"]|"missing"|"solo"|"loading"|"failed";frame:string;ids:string[];rpm?:number;
  kind?:SpatialWorld["kind"]; height?:number; scale?:number; synthetic?:boolean; available?:number; attitudeMissing?:boolean;};


export class DeviceLayer {
  private motion=new RotorMotion();
  private history=new SpatialHistory<DeviceSample>();
  private targets:Parameters<typeof pickLink>[0]=[];
  private source?:DataSource;
  private channel?:number;
  private current?:{time:number;logTime?:number;sample:DeviceSample};

  clear(){
    this.motion.clear();
    this.history.clear();
    this.targets=[];
    this.source=undefined;
    this.channel=undefined;
    this.current=undefined;
  }

  pick(mvp:Float32Array,x:number,y:number){
    return this.targets.length?pickLink(this.targets,mvp,x,y):undefined;
  }

  build(ds:DataSource,channel:Channel,t:number,selected:string,vis:ParseVisibility,
      renderStyle?:ScenePaint,logTime?:number,options:SpatialOptions={view:"follow",hidden:[]},channels:Channel[]=[], replace?:BodyReplacement){
    if(this.source!==ds || this.channel!==channel.id)this.clear();
    this.source=ds;
    this.channel=channel.id;
    const cached=this.current;
    const sample=cached && cached.time===t && cached.logTime===logTime ? cached.sample : read(ds,channel,t);
    if(!sample || t-sample.ns>2e9){this.clear();return;}
    this.current={time:t,logTime,sample};
    const type=sample.value.deviceType;
    const legs=sample.value.feet || sample.value.foot_position_body;
    const arm=type==="mobile-pick" || type==="bimanual" || type==="force";
    const standard=standardPosition(channel);
    const history=this.history.past(sample.ns,at=>read(ds,channel,at),
      legs?10e6:arm?40e6:100e6, legs?1.25e9:arm?8e9:30e9, standard?500e6:250e6);
    let shape:DeviceShape|undefined;
    if(standard){
      shape=flightShape(channel,channels,sample,history,(ch,at)=>read(ds,ch,at));
    }else if(typeof type==="string" && (originalIds.some(id=>id===type)||isDrivingDemo(type))){
      shape=roadShape(sample,history,selected);
    }else{
      shape=deviceShape(sample,history,selected,this.motion,true);
      if(shape && shape.mode!=="robot")shape.world=navWorld(sample,history);
    }
    if(!shape){this.clear();return;}
    const world=shape.world;
    const scale=bodyScale(world,options.view);
    const origin=shape.origin??[0,0,0];
    const center=world?.center??origin;
    let transform=identity;
    let rotation=identity.m;
    if(shape.rpy || center!==origin || scale!==1){
      const pivot=rigid(center,rpyToQuat(shape.rpy??[0,0,0]));
      rotation=pivot.m;
      if(scale!==1)pivot.m=pivot.m.map(v=>v*scale);
      transform=compose(pivot,{...identity,t:[-origin[0],-origin[1],-origin[2]]});
    }
    // The moving model is the only scaled frame. All measured geometry,
    // sensor footprints and historical positions stay at metric scale.
    const body=replace?.(shape,transform,sample);
    const entities=body!==undefined?[]:[{...shape.entity,frame_id:"__device",data:sample.value} as typeof shape.entity];
    let available=0;
    if(world)for(const [i,key] of spatialLayers.entries()){
      const group=world.layers[key];
      if(!group)continue;
      available|=1<<i;
      if(!options.hidden.includes(key))entities.push(...group);
    }
    const scene=parseSceneUpdate({entities},id=>id==="__device"?transform:identity,vis,undefined,renderStyle);
    const visible=shape.mode==="robot"?vis.spheres!==false:vis.cubes!==false;
    const picks=visible && body===undefined?shape.picks:[];
    this.targets=picks.map(({id,center,radius:r})=>({
      joint:id,pose:{...compose(transform,{...identity,t:center}),m:rotation},
      min:[-r*scale,-r*scale,-r*scale] as Vec,max:[r*scale,r*scale,r*scale] as Vec,
    }));
    const status:DeviceStatus={mode:shape.mode,frame:shape.frame,ids:picks.map(p=>p.id),rpm:shape.rpm,
      kind:world?.kind,height:world?.height==null?undefined:Math.round(world.height*10)/10,
      scale,synthetic:world?.synthetic,available,attitudeMissing:standard && !shape.rpy};
    return {scene,status,world,body,target:shape.origin};
  }
}
