import {useMemo,useState} from "react";
import type {DataSource} from "../datasource";
import {PANEL_LABEL,type ChannelLike,type WorkspaceLayoutV2} from "../panels/registry";
import {singleWorkspace} from "../dock/workspaces";
import {t} from "../i18n";
import {Button} from "../ui/Button";
import {TopicSelect} from "../ui/TopicSelect";
import {devices,profiles,profileTypes} from "./signals";
import {read} from "./read";
import {identifyUrdf} from "./robot/topology";
import {str} from "../robot/robotData";
import {isProId} from "./catalog";
import DeviceCover from "../start/DeviceCover";
import {profileName,label} from "./labels";
import {suggestedLayout} from "./recommend";
import "./pro.css";

export default function Recommend({ds,channels,at,layout,apply}:{ds:DataSource;channels:ChannelLike[];at:number;
    layout:WorkspaceLayoutV2;apply:(next:WorkspaceLayoutV2,id:string)=>void}){
  const [choice,setChoice]=useState("");
  const [override,setOverride]=useState("");
  const [hidden,dismiss]=useState(false);
  const [expanded,expand]=useState(false);
  const declarations=useMemo(()=>channels.filter(c=>/\/(robot_description|heartbeat|sportmodestate)$/i.test(c.topic)),[channels]);
  const probe=declarations.map(c=>{
    try{return ds.latest_log_time?.(c.id,at)??0;}catch{return -1;}
  }).join(",");
  const found=useMemo(()=>devices(channels,c=>read(ds,c,at)?.value??{}).map(group=>{
    const descriptions=group.channels.filter(c=>/\/robot_description$/.test(c.topic));
    if(descriptions.length!==1||group.channels.some(c=>c.schemaName?.startsWith("traxis.pro.")))return group;
    const msg=read(ds,descriptions[0],at)?.value;
    const xml=str(msg?.data??msg?.urdf??msg?.robot_description);
    if(!xml)return group;
    const {profile,evidence}=identifyUrdf(xml);
    return profile?{...group,profile,types:profileTypes(profile),evidence:["URDF",...evidence,...group.evidence]}:group;
  }),[channels,ds,probe]);
  const suggested=found.find(device=>device.types.length);
  const device=found.find(g=>g.id===choice)??suggested;
  if(!device||hidden||layout.layoutEntry?.startsWith("device:")||layout.layoutEntry?.startsWith("local:"))return null;
  const profile=override||device.profile;
  const types=profileTypes(profile);
  const entry=suggestedLayout({...device,profile,types},singleWorkspace(layout));
  return <div className="pr-recommend" data-device-suggestion={profile}>
    <div><Button size="sm" icon="compass" variant="ghost" aria-expanded={expanded} onClick={()=>expand(!expanded)}>
      {label("recommend")} · {entry.name}
    </Button>
    <span>{entry.saved.inner.windows.scene3d && t(PANEL_LABEL.scene3d)+" · "}{types.map(k=>t(PANEL_LABEL[k])).join(" · ")}</span>
    <Button size="sm" onClick={()=>expand(!expanded)}>{label("evidence")}</Button>
    <Button size="sm" disabled={!types.length} data-device-apply="" onClick={()=>apply(entry.saved,entry.id)}>{label("apply")}</Button>
    <Button size="sm" icon="close" variant="ghost" aria-label={label("dismiss")} onClick={()=>dismiss(true)}/>
    </div>
    {expanded&&<div className="pr-evidence">
      {isProId(profile)&&<span className="pr-shape" title={label("preview")}><DeviceCover id={profile}/></span>}
      <TopicSelect className="xv-select" aria-label={label("device")} value={device.id}
        onChange={e=>{setChoice(e.target.value);setOverride("");}}>
        {found.map(g=><option value={g.id} key={g.id}>{g.id}</option>)}
      </TopicSelect>
      <TopicSelect className="xv-select" aria-label={label("model")} value={profile} onChange={e=>setOverride(e.target.value)}>
        {!profile&&<option value="">{label("unknown")}</option>}
        {Object.keys(profiles).map(p=><option key={p} value={p}>{profileName(p)}</option>)}
      </TopicSelect>
      <code>{device.evidence.join(" · ")}<br/>{device.channels.flatMap(c=>c.paths??[]).slice(0,14).join(" · ")}</code>
    </div>}
  </div>;
}
