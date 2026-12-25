import type { Channel } from "../review";
import type { DeviceSample, DeviceShape } from "./device";
import type { Signals } from "../pro/types";
import { fix, object, offset, rad, valid, type XYZ } from "../pro/nav/navigation.ts";
import { standardPosition } from "./spatial.ts";
import { accent, ball, highlight, path, pose } from "./robotWorldPrimitives.ts";

type Lookup=(ch:Channel,at:number)=>DeviceSample|undefined;

// Match the full system/component namespace and an unambiguous instance.
// A log from another autopilot is not a fallback for a missing pose.
export function flightShape(channel:Channel,channels:Channel[],now:DeviceSample,history:DeviceSample[],
    lookup:Lookup):DeviceShape|undefined {
  if(!standardPosition(channel))return;
  const px4=channel.schemaName==="ulog.vehicle_local_position";
  const global=channel.schemaName==="mavlink.GLOBAL_POSITION_INT";
  const base=channel.topic.slice(0,channel.topic.lastIndexOf("/")+1);
  function sibling(name:string,maxAge:number){
    const match=channels.filter(ch=>ch.topic===base+name && ch.schemaName===(px4?"ulog.":"mavlink.")+name);
    if(match.length!==1)return;
    const sample=lookup(match[0],now.ns);
    if(!sample || sample.ns>now.ns || now.ns-sample.ns>maxAge)return;
    const v=sample.value;
    if(v.source_clock==="sequence" || v.source_clock==="adjacent" ||
      v.source_clock!==now.value.source_clock)return;
    if(!px4 && (v.system!==now.value.system || v.component!==now.value.component))return;
    return sample;
  }
  const ref=global?sibling("HOME_POSITION",Infinity):undefined;
  const home=fix(object(ref?.value.home));
  function position(s:Signals):XYZ|undefined {
    if(global){
      const xy=offset(home,fix(s));
      if(xy && valid(s.relative_alt_m))return [...xy,s.relative_alt_m];
      return;
    }
    if(px4?(s.xy_valid!==true || s.z_valid!==true):s.frame!=="NED")return;
    if(valid(s.x) && valid(s.y) && valid(s.z))return [s.y,s.x,-s.z];
  }
  const center=position(now.value);
  if(!center)return;
  const previous:XYZ[]=[center];
  for(const h of history){
    if(ref && h.ns<ref.ns)break;
    if(px4 && ["xy_reset_counter","z_reset_counter","ref_timestamp"].some(k=>h.value[k]!==now.value[k]))break;
    const point=position(h.value);
    if(!point)break;
    previous.push(point);
  }
  const attitude=px4?sibling("vehicle_attitude",250e6):
    [sibling("ATTITUDE_QUATERNION",250e6),sibling("ATTITUDE",250e6)]
      .filter((s):s is DeviceSample=>!!s).sort((a,b)=>b.ns-a.ns)[0];
  const {heading_deg:yaw,roll_deg:roll,pitch_deg:pitch}=attitude?.value??{};
  const rpy:XYZ|undefined=valid(roll)&&valid(pitch)&&valid(yaw)?[roll*rad,-pitch*rad,(90-yaw)*rad]:undefined;
  // Neither vehicle category nor airframe dimensions can be inferred from
  // position. Render an orientation marker, or just a fix if attitude is stale.
  const origin:XYZ=[0,0,0];
  const min=center.slice(),max=center.slice();
  for(const point of previous)for(let i=0;i<3;i++){
    min[i]=Math.min(min[i],point[i]);max[i]=Math.max(max[i],point[i]);
  }
  const overview=min.map((v,i)=>(v+max[i])/2) as XYZ;
  const extent=Math.hypot(...max.map((v,i)=>v-overview[i]));
  return {frame:"ENU",origin,rpy,picks:[],mode:"attitude",entity:{
    spheres:[ball(origin,.24,highlight)],
    arrows:rpy?[{pose:pose(origin),shaft_length:.84,shaft_diameter:.08,head_length:.32,head_diameter:.31,color:accent}]:[],
    lines:rpy?[path([[0,-.5,0],[0,.5,0]],accent),path([[0,0,0],[0,0,.33]],highlight)]:[],
  },world:{kind:"air",center,heading:rpy?Number(yaw):undefined,height:center[2],distance:8,overview,extent,
    layers:{trail:previous.length>1?[{lines:[path(previous,accent,false,"path")]}]:[],
      ...(home?{targets:[{spheres:[ball(origin,.3,highlight)],texts:[{pose:pose([0,0,.45]),text:"H",color:highlight}]}]}:{})}}};
}
