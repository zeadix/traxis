import type {ChannelLike,WorkspaceLayoutV2} from "../panels/registry";
import {t} from "../i18n";
import {standardPosition} from "../scene/spatial";
import {preset} from "./catalog";
import {devices, profileTypes, type Device} from "./signals";
import {fieldsRule, profileRule} from "./deviceRules";
import {profileName} from "./labels";

export function deviceTitle(profile:string) {
  return profile==="humanoid"?t("pro.H"):profileName(profile);
}
export function suggestedLayout(g:Device,base:WorkspaceLayoutV2){
  const id="device:"+g.profile+":"+g.id;
  const name=deviceTitle(g.profile)+" · "+g.id;
  const inner=preset(g.types,g.id,null);
  for (const panel of Object.values(inner.windows)) {
    const rule = fieldsRule(g.id, panel.type, g.channels);
    if (rule.status === "match") panel.settings = {...panel.settings, mapping:rule.fields};
  }
  if(inner.tree && ["flight","quad-flight","fixed-wing"].includes(g.profile)){
    const positions=g.channels.filter(standardPosition);
    const local=positions.filter(c=>c.schemaName!=="mavlink.GLOBAL_POSITION_INT");
    const home=g.channels.filter(c=>c.schemaName==="mavlink.HOME_POSITION");
    const eligible=local.length?local:positions.filter(c=>home.length===1 &&
      c.topic.replace(/GLOBAL_POSITION_INT$/,"HOME_POSITION")===home[0].topic);
    if(eligible.length===1){
      const bindId=eligible[0].id;
      inner.windows.scene3d={type:"scene3d",id:"scene3d",bindId,settings:{sceneChannels:[bindId],visibility:{car:false}}};
      inner.tree={type:"split",direction:"row",children:["scene3d",inner.tree],splitPercentages:[42,58]};
    }
  }
  return {id,name,saved:{...base,inner,layoutEntry:id}};
}
export function withProfileRule(device: Device) {
  const saved = profileRule(device.id, device.channels);
  const types = saved.value ? profileTypes(saved.value) : [];
  return { saved, device: saved.value && types.length ? {...device, profile:saved.value, types} : device };
}

export function suggestions(channels:ChannelLike[],base:WorkspaceLayoutV2){
  return devices(channels).map(group => withProfileRule(group).device)
    .filter(group=>group.types.length).map(group=>suggestedLayout(group,base));
}
