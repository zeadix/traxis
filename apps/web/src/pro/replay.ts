import type {Version} from "../versions";
import type {PanelInstance,ChannelLike} from "../panels/registry";
import {obj} from "../robot/robotData.ts";

// A recording label is portable, unlike a session's numeric id. Ambiguous
// labels and unavailable sources must never fall through to the primary data.
export function comparison(versions:Version[], win:PanelInstance, primary:ChannelLike[]) {
  const name=win.settings?.reviewSource;
  if(typeof name!=="string"||!name)return {win,channels:primary,version:undefined,name:"",delta:0};
  const matches=versions.filter(v=>v.label===name);
  const version=matches.length===1?matches[0]:undefined;
  const channels=version?.channels??[];
  const selected=obj(win.settings?.reviewTopic);
  const candidates=channels.filter(c=>c.topic===selected.topic&&c.schemaName===selected.schemaName&&c.encoding===selected.encoding);
  const bindId=candidates.length===1?candidates[0].id:null;
  const unresolved=selected.topic!=null&&bindId===null;
  return {win:{...win,bindId,settings:unresolved?{...win.settings,unbound:true}:win.settings},
    channels,version,name,delta:Math.round((version?.offsetMs??0)*1e6)};
}
export function comparedTime(t:number, delta:number, start:number, end:number){
  const at=t-delta;
  return at>=start&&at<=end?at:undefined;
}
