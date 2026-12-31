import type {ChannelLike as Channel, PanelType, PanelInstance} from "../panels/registry";
import {deviceProfile, isPro, isProId, proProjects} from "./catalog.ts";
import {obj, list, num} from "../robot/robotData.ts";
import type {Signals} from "./types";

export const extraTypes = ["demoCockpit","demoWheels","demoTracking","demoBattery","demoCells","demoMotor","demoChassis"] as const;
export const availableType=(type:string)=>isPro(type)||extraTypes.some(item=>item===type);
export const fields: Record<string,string[]> = {
  C2:["motors","name","velocity","effort","motor_state","rpm","current","temp","command","fault","body","feet","heading_deg","pitch_deg","roll_deg"],
  demoCockpit:["speed_kph","steering_deg","throttle_pct","brake_pct","tire_angle_rad","gear","turn"],
  demoWheels:["wheel_speed_kph","pressure_kpa","tire_angle_rad","door_open","brake_pct","turn"],
  demoTracking:["target_speed_kph","actual_speed_kph","target_brake_pct","brake_pct","target_wheel_angle_deg","wheel_angle_deg"],
  demoMotor:["rpm","torque_nm","power_kw","current","voltage"],
  demoBattery:["percentage","voltage","current","temperature","cell_voltage","cell_temperature","power_kw"],
  demoCells:["cell_voltage","cell_temperature"],
  demoChassis:["wheel_speed_rpm","wheel_ids","steering_deg","twist.twist.linear.x","twist.twist.linear.y","twist.twist.angular.z"]
};
export type Device = {id:string; channels:Channel[]; profile:string; evidence:string[]; types:PanelType[]; conflict?:boolean};
export function usable(ch:Channel) {
  return !["image","video","pointcloud","audio"].includes(ch.kind??"") &&
    !/\/(?:Image|CompressedImage|PointCloud2|LaserScan|TFMessage|OccupancyGrid)$/.test(ch.schemaName??"");
}
// Keep the path before a protocol root, including any fleet namespace.
// An unrecognised subtree stays separate until a topic is chosen explicitly.
export function scope(ch: Channel) {
  const parts = ch.topic.trim().split("/").filter(Boolean);
  const root = parts.findIndex(part=>/^(fmu|mavros|ap|mavlink|nmea|n2k|ais|signalk|dbc|left|right|sensors|vehicle|imu|gps|navigation|environment|steering|propulsion)$/i.test(part));
  return "/"+parts.slice(0,root>=0?root:-1).join("/");
}

export const profiles = {
  legs:["proR1","proR2","proR3","proC2"], flight:["proA1","proA2","proA3","proC4"],
  quadruped:["proR1","proR2","proR4","proR3"], humanoid:["proR4","proR1","proR2","proC2"],
  biped:["proR4","proR2","proR1","proR3"],
  "wheel-leg":["proR5","proR1","proC2"],hexapod:["proR1","proR2","proR3","proR4"],
  tracked:["proR5","proC2"], wheeled:["demoChassis","proC2"],
  bimanual:["proR6","proR7","proC2"],"mobile-pick":["proR8","proC2","proR7"],
  "quad-flight":["proA1","proA2","proA3","proC3"],"fixed-wing":["proA1","proA2","proA3","proC4"],
  usv:["proM1","proM2","proM4","proC4"],"harbor-ais":["proM3","proM1","proM4"],
  underwater:["proM4","proM5","proC2"],vehicle:["demoCockpit","demoWheels","demoTracking"],
  energy:["demoBattery","demoCells","demoMotor","proC2"], motors:["proC2","proC1"],
} satisfies Record<string,PanelType[]>;
export function profileTypes(name:string):PanelType[]{
  return Object.hasOwn(profiles,name)?profiles[name as keyof typeof profiles]:[];
}
export function heartbeat(value:Signals) {
  if(num(value.autopilot)==null || value.autopilot===8)return "";
  const t=num(value.type);
  if(t===11)return "usv";
  if(t===12)return "underwater";
  if(t===10)return "wheeled";
  if(t===1)return "fixed-wing";
  if(t===2)return "quad-flight";
  if(t!=null && [3,4,13,14,15,19,20,21,22,29,35].includes(t))return "flight";
  return "";
}
export function devices(channels:Channel[], lookup?:(ch:Channel)=>Signals) {
  const groups=new Map<string,Device>();
  for(const c of channels.filter(usable)){
    const id=scope(c);
    const g=groups.get(id)??{id,channels:[] as Channel[],types:[],profile:"",evidence:[]};
    g.channels.push(c);
    groups.set(id,g);
  }
  for(const g of groups.values()){
    const names=g.channels.map(c=>c.topic+" "+(c.schemaName??"")).join(" ");
    const keys=new Set(g.channels.flatMap(c=>c.paths??[]));
    const has=(key:string)=>keys.has(key)||[...keys].some(path=>path.startsWith(key+"."));
    const typed = g.channels.flatMap(channel => {
      const name = channel.schemaName;
      if (!name?.startsWith("traxis.pro.")) return [];
      const id = name.slice(11);
      return isProId(id) ? [deviceProfile(id)] : [];
    });
    const beats=g.channels.filter(c=>/mavlink[./]HEARTBEAT/i.test(c.schemaName+" "+c.topic));
    const beat=lookup && beats.length===1 ? heartbeat(lookup(beats[0])) : "";
    const declarations = [...new Set([...typed, ...(beat ? [beat] : [])])];
    g.conflict = declarations.length > 1 || beats.length > 1;
    const declared = g.conflict ? "" : declarations[0];
    let profile=declared;
    if(!profile && !g.conflict && !beats.length){
      if((/\/balance\b/.test(names)&&/joint_states/.test(names))||
        has("left_contact")&&has("right_contact")&&has("center_of_mass"))profile="humanoid";
      else if(/SportModeState|sportmodestate/i.test(names)||has("feet")||has("foot_force")||has("foot_force_N")){
        profile="legs";
        const sources=g.channels.filter(c=>/SportModeState/i.test(c.schemaName??"")||
          c.paths?.some(p=>/^(feet|foot_force|foot_force_N)(\.|$)/.test(p)));
        const state=lookup&&sources.length===1?lookup(sources[0]):{};
        const ids=list(state.feet).map(v=>obj(v).id);
        if(ids.length && ids.every(id=>typeof id==="string"&&id) && new Set(ids).size===ids.length){
          if(ids.length===4)profile=list(state.feet).every(v=>num(obj(v).rpm)!=null)?"wheel-leg":"quadruped";
          if(ids.length===6)profile="hexapod";
        }else if(/SportModeState/i.test(names)&&list(state.foot_position_body).length===12&&list(state.foot_force).length===4)profile="quadruped";
      }
      else if(/ais\.Targets|\/ais\/targets/i.test(names)||has("targets")&&has("cog_deg"))profile="harbor-ais";
      else if(has("sonar")&&!has("cog_deg"))profile="underwater";
      else if(/nmea2000\.|nmea\.|signalk/i.test(names)||has("rudder_deg")||has("stw_mps"))profile="usv";
      else if(/px4_msgs|ulog\.|mavros|\/fmu\/out\//i.test(names)||has("airspeed_mps")&&has("roll_deg"))profile="flight";
      else if(has("speed_kph")&&(has("brake_pct")||has("steering_deg")))profile="vehicle";
      else if(has("arms")||/\/left\/tool_pose\b/.test(names)&&/\/right\/tool_pose\b/.test(names))profile="bimanual";
      else if(has("mobile"))profile="mobile-pick";
      else if(has("motors"))profile="motors";
      else if(has("wheel_speed_rpm")||has("twist.twist.linear")&&/Odometry/.test(names))profile="wheeled";
      else if(/BatteryState/.test(names)||has("percentage")&&has("voltage"))profile="energy";
    }
    g.profile=profile ?? "";
    g.types=profileTypes(g.profile);
    g.evidence=declared && beat ? ["HEARTBEAT.type",beats[0].topic] :
      g.channels.map(c=>c.topic+" · "+(c.schemaName||c.encoding)).slice(0,12);
  }
  return [...groups.values()];
}
export function channelsFor(win:PanelInstance,channels:Channel[],configuring=false){
  const settings=win.settings;
  if(settings?.unbound===true)return [];
  const groups=devices(channels);
  const chosen=win.bindId==null?undefined:channels.find(c=>c.id===win.bindId);
  if(win.bindId!=null&&!chosen)return [];
  // A nested member is bound to one exact schema. Never merge fields from
  // another device, even when a new layout puts a different channel at its ID.
  if(!configuring && settings?.deviceMember!=null)return chosen && usable(chosen)?[chosen]:[];
  if(chosen && settings?.singleTopic===true)return usable(chosen)?[chosen]:[];
  const pool=groups.filter(g=>g.types.includes(win.type));
  const preferred=chosen?scope(chosen):settings?.device;
  const group=typeof preferred==="string"?groups.find(g=>g.id===preferred):
    pool.length===1?pool[0]:groups.length===1?groups[0]:undefined;
  if(!group)return [];
  const incoming=group.channels.filter(c=>usable(c)&&!/robot_description|\/(?:tf|tf_static)$/.test(c.topic));
  if(configuring)return incoming;
  const state=incoming.find(c=>c.schemaName?.startsWith("traxis.pro."));
  const mapped=new Set(Object.values(obj(settings?.mapping)).map(m=>obj(m).topic));
  const kind=win.type.replace(/^pro/,"");
  const source=kind==="C2"?/motor|actuator|lowstate|battery|esc|joint_states?|drive|wheels|propulsion|engine|rpm/i:
    /^R[1-5]$/.test(kind)?/feet|foot|sport.?mode.?state|lowstate|leg|contact|wheel|pressure|balance|gait|support|chassis|torso|drive/i:
    /^R[6-8]$/.test(kind)?/tool|arm|tactile|grip|finger|hand|mobile|effector|grasp/i:
    kind.startsWith("demo")?/vehicle|battery|chassis|state|drive|motor|wheel|dbc|odom|speed|control/i:
    /fmu|mavlink|mavros|ulog|nmea|n2k|flight|signalk|mission|wind|gps|gnss|ais|sonar|ship|gimbal|rc_|vessel|propulsion|rudder|heading|airspeed|depth|altitude/i;
  return incoming.filter(c=>{
    if(c===chosen||mapped.has(c.topic))return true;
    if(state)return c===state;
    if(kind==="C2"&&/joint_commands?|joint_target/.test(c.topic))return false;
    return source.test(c.topic+" "+c.schemaName)||c.paths?.some(p=>source.test(p)||fields[kind]?.includes(p));
  });
}
export function pick(o:unknown,path:string) {
  if(!path || path.length>512)return;
  let item=o;
  for(const part of path.split(".")){
    if(!item || typeof item!=="object" || !Object.hasOwn(item,part))return;
    item=(item as Signals)[part];
  }
  return item;
}
export type ValueAt = {channel:Channel; value:Signals; ns:number};
export function memberRows(values:ValueAt[],config:unknown,primary:number|null):ValueAt[]{
  if(config==null)return values;
  const {topic,schema,encoding,arrayPath,idPath,id}=obj(config);
  if(values.length!==1 || typeof arrayPath!=="string" || !arrayPath ||
      typeof idPath!=="string" || !idPath || typeof id!=="string" || !id || id.length>256)return [];
  const row=values[0],source=row.channel;
  if(source.id!==primary || topic!==source.topic || schema!==(source.schemaName??"") || encoding!==source.encoding)return [];
  let found:Signals|undefined;
  for(const entry of list(pick(row.value,arrayPath))){
    const key=pick(entry,idPath);
    if((typeof key==="string" || Number.isSafeInteger(key)) && String(key)===id){
      if(found)return []; // Duplicate IDs are ambiguous, regardless of array order.
      found=obj(entry);
    }
  }
  return found?[{...row,value:found}]:[];
}

export function partMapping(raw:unknown){
  const entries=new Map<string,string>();
  if(typeof raw!=="string")return entries;
  for(const row of raw.trim().split("\n")){
    const [key,id,extra]=row.split("=").map(s=>s.trim());
    if(!key||!id||extra!=null||entries.has(key)||[...entries.values()].includes(id))return new Map<string,string>();
    entries.set(key,id);
  }
  return entries;
}
function applyParts(record:Signals,raw:unknown) {
  const ids=partMapping(raw);
  if(!ids.size)return;
  const rename=(id:unknown,i:number)=>ids.get(String(id??i))??id;
  for(const key of ["feet","motors","arms","fingers"]){
    if(!Array.isArray(record[key]))continue;
    record[key]=record[key].map((row,i)=>({...obj(row),id:rename(obj(row).id,i)}));
  }
  for(const key of ["name","foot_ids"])if(Array.isArray(record[key]))record[key]=record[key].map(rename);
  if(!record.foot_ids){
    const count=Math.max(...["foot_force","foot_force_N","contacts","planned_contacts"].map(key=>list(record[key]).length),
      Math.floor(list(record.foot_position_body).length/3));
    if(count&&count<=128)record.foot_ids=Array.from({length:count},(_,i)=>rename(undefined,i));
  }
}
export function merge(values:ValueAt[], settings:Signals, primary:number|null):Signals{
  const res:Signals=Object.create(null);
  const topics:Signals=Object.create(null);
  const owners=new Map<string,number>();
  const conflicts=new Set<string>();
  const ambiguousTopics=new Set<string>();
  for(const {value,channel} of values){
    if(Object.hasOwn(topics,channel.topic)||ambiguousTopics.has(channel.topic)){
      ambiguousTopics.add(channel.topic);
      delete topics[channel.topic];
    }
    else topics[channel.topic]=value;
    for(const key of Object.keys(value)){
      if(key.startsWith("$")||key==="__proto__")continue;
      if(owners.has(key)&&owners.get(key)!==channel.id){
        if(channel.id!==primary && owners.get(key)===primary)continue;
        if(channel.id!==primary){conflicts.add(key);delete res[key];continue;}
        conflicts.delete(key);
      }
      res[key]=value[key]; owners.set(key,channel.id);
    }
  }
  for(const [key,raw] of Object.entries(obj(settings.mapping))){
    if(key.startsWith("$")||key==="__proto__")continue;
    delete res[key];
    const map=obj(raw);
    if(typeof map.path!=="string")continue;
    const candidates=values.filter(({channel:c})=>c.topic===map.topic && (c.schemaName??"")===map.schema && c.encoding===map.encoding);
    if(candidates.length!==1)continue;
    const value=pick(candidates[0].value,map.path);
    const convert=(x:unknown)=>{
      if(typeof x!=="number")return x;
      return num(x*(num(map.scale)??1)+(num(map.offset)??0));
    };
    if(value!=null)res[key]=Array.isArray(value)?value.map(convert):convert(value);
    conflicts.delete(key);
  }
  if(values.length){
    applyParts(res,settings.partNames);
    res.$topics=topics;
    res.$mapped=Object.keys(obj(settings.mapping));
    const primaryChannel=values.find(row=>row.channel.id===primary)?.channel;
    res.$primary=primaryChannel?.topic;
    res.$primarySchema=primaryChannel?.schemaName;
    res.$conflicts=[...conflicts];
    res.$times=Object.fromEntries(values.filter(v=>!ambiguousTopics.has(v.channel.topic)).map(v=>[v.channel.topic,v.ns]));
  }
  return res;
}
export function motors(data:Signals){
  const entries=list(data.motors);
  if(entries.length)return entries.map(obj);
  const names=list(data.name);
  if(names.length)return names.map((id,i)=>{
    const speed=num(list(data.velocity)[i]);
    return {id, velocity:speed,effort:num(list(data.effort)[i])} as Signals;
  });
  const states=list(data.motor_state);
  if(states.length)return states.map((v,i)=>({id:String(i),velocity:num(obj(v).dq),effort:num(obj(v).tau_est),temp:num(obj(v).temperature)}) as Signals);
  if(num(data.rpm)!=null)return [{...data,id:"1"}];
  const propulsors = ["port","starboard","shaft","thruster"].filter(key=>num(data[key+"_rpm"])!=null);
  if(propulsors.length)return propulsors.map(id=>({id,rpm:data[id+"_rpm"]} as Signals));
  return [];
}
export function sampleGroup(id:string){return isProId(id)?proProjects[id].group:undefined;}

export type MemberChoice = {arrayPath:string; idPath:string; id:string; topic:string; schema:string; encoding:string};

/** Suggest only individually unique IDs. Never use a row number as a device
 * identity. A user-entered array/key pair also supports vendor-specific fields. */
export function memberChoices(row?:ValueAt,arrayPath="",idPath=""):MemberChoice[] {
  if(!row)return [];
  const choices:MemberChoice[]=[];
  let budget=16384;
  const scan=(path:string,entries:unknown[])=>{
    if(!path||path.length>512||!entries.length||entries.length>4096)return;
    const candidates=idPath?[idPath]:["id","device_id","deviceId","device.id","sysid","system_id","serial","serial_number","name"];
    for(const key of candidates){
      if(key.length>512||entries.length>budget)break;
      budget-=entries.length;
      const counts=new Map<string,number>();
      for(const entry of entries){
        const value=pick(entry,key);
        if(typeof value!=="string"&&!Number.isSafeInteger(value))continue;
        const id=String(value);
        if(!id||id.length>256||id.trim()!==id)continue;
        counts.set(id,(counts.get(id)??0)+1);
      }
      for(const [id,count] of counts){
        if(count!==1)continue;
        choices.push({arrayPath:path,idPath:key,id,topic:row.channel.topic,
          schema:row.channel.schemaName??"",encoding:row.channel.encoding});
        if(choices.length>=512)return;
      }
      if(counts.size)break; // Never sidestep a repeated ID by using a display name.
    }
  };
  const walk=(value:unknown,prefix:string,depth:number)=>{
    if(Array.isArray(value))return scan(prefix,value);
    if(depth>=5||!value||typeof value!=="object")return;
    for(const key in value){
      if(--budget<0||choices.length>=512)return;
      if(!Object.hasOwn(value,key)||!key||key.includes("."))continue;
      walk((value as Signals)[key],prefix?prefix+"."+key:key,depth+1);
    }
  };
  if(arrayPath)scan(arrayPath,list(pick(row.value,arrayPath)));
  else walk(row.value,"",0);
  return choices;
}

// Keep limb selections and event links scoped to the exact bound device.
export function memberGroup(group:string,raw:unknown) {
  const member=obj(raw);
  return raw?JSON.stringify([group,member.topic,member.schema,member.encoding,member.arrayPath,member.idPath,member.id]):group;
}
