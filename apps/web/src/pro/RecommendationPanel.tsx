import {useEffect,useMemo,useState} from "react";
import type {DataSource} from "../datasource";
import {PANEL_LABEL,type ChannelLike,type WorkspaceLayoutV2} from "../panels/registry";
import {singleWorkspace} from "../dock/workspaces";
import {t} from "../i18n";
import {Button} from "../ui/Button";
import {TopicSelect} from "../ui/TopicSelect";
import {devices,profiles,profileTypes,scope} from "./signals";
import {read} from "./read";
import {identifyUrdf} from "./robot/topology";
import {str} from "../robot/robotData";
import {isProId} from "./catalog";
import DeviceCover from "../start/DeviceCover";
import {profileName,label} from "./labels";
import {suggestedLayout,withProfileRule} from "./recommend";
import {deviceRulesChanged,fieldsRule,saveProfileRule} from "./deviceRules";
import "./pro.css";

export default function Recommend({ds,channels,at,layout,apply}:{ds:DataSource;channels:ChannelLike[];at:number;
    layout:WorkspaceLayoutV2;apply:(next:WorkspaceLayoutV2,id:string)=>void}){
  const [choice,setChoice]=useState("");
  const [override,setOverride]=useState("");
  const [hidden,dismiss]=useState(false);
  const [expanded,expand]=useState(false);
  const [ruleRevision, reviseRule] = useState(0);
  const [ruleError, setRuleError] = useState(false);
  useEffect(() => {
    setChoice(""); setOverride(""); dismiss(false); expand(false); setRuleError(false);
  }, [ds]);
  useEffect(() => {
    const refresh = () => reviseRule(rev=>rev+1);
    window.addEventListener(deviceRulesChanged,refresh);
    window.addEventListener("storage",refresh);
    return () => {
      window.removeEventListener(deviceRulesChanged,refresh);
      window.removeEventListener("storage",refresh);
    };
  }, []);
  const declarations=useMemo(()=>channels.filter(c=>/\/(robot_description|heartbeat|sportmodestate)$/i.test(c.topic) && (!choice||scope(c)===choice))
    .slice(0,32),[channels,choice]);
  const probe=declarations.map(c=>{
    try{return ds.latest_log_time?.(c.id,at)??0;}catch{return -1;}
  }).join(",");
  const inferred=useMemo(()=>{
    const allowed = new Set(declarations);
    return devices(channels,c=>allowed.has(c) ? read(ds,c,at)?.value??{} : {}).map(group=>{
      const descriptions=group.channels.filter(c=>/\/robot_description$/.test(c.topic));
      if(group.conflict || descriptions.length!==1 || !allowed.has(descriptions[0]) ||
          group.channels.some(c=>c.schemaName?.startsWith("traxis.pro.")))return group;
      const msg=read(ds,descriptions[0],at)?.value;
      const xml=str(msg?.data??msg?.urdf??msg?.robot_description);
      if(!xml)return group;
      const {profile,evidence}=identifyUrdf(xml);
      if(profile && group.profile && profile!==group.profile && /HEARTBEAT\.type/.test(group.evidence[0])) {
        return {...group,profile:"",types:[],conflict:true,evidence:["URDF",...evidence,...group.evidence]};
      }
      return profile?{...group,profile,types:profileTypes(profile),evidence:["URDF",...evidence,...group.evidence]}:group;
    });
  },[channels,declarations,ds,probe]);
  const found=useMemo(()=>inferred.map(withProfileRule),[inferred,ruleRevision]);
  const result=found.find(row=>row.device.id===choice)??found.find(row=>row.device.types.length)??found[0];
  const device=result?.device;
  const profile=override||device?.profile||"";
  const [types,entry,fields]=useMemo(()=>{
    const types=profileTypes(profile);
    return [types,
      device&&types.length?suggestedLayout({...device,profile,types},singleWorkspace(layout)):undefined,
      device?types.map(type=>fieldsRule(device.id,type,device.channels)):[],
    ] as const;
  },[device,profile,layout,ruleRevision]);
  if(!device||hidden||layout.layoutEntry?.startsWith("device:")||layout.layoutEntry?.startsWith("local:"))return null;
  const writeProfile = (remove = false) => {
    const success = saveProfileRule(device.id,device.channels,remove ? undefined : profile);
    setRuleError(!success);
    if (success) setOverride("");
  };
  return <div className="pr-recommend" data-device-suggestion={profile}>
    <div><Button size="sm" icon="compass" variant="ghost" aria-expanded={expanded} onClick={()=>expand(!expanded)}>
      {label("recommend")} · {entry?.name??profileName(profile)+" · "+device.id}
    </Button>
    <span>{entry?.saved.inner.windows.scene3d && t(PANEL_LABEL.scene3d)+" · "}{types.map(k=>t(PANEL_LABEL[k])).join(" · ")}</span>
    <Button size="sm" onClick={()=>expand(!expanded)}>{label("evidence")}</Button>
    <Button size="sm" disabled={!entry} data-device-apply="" onClick={()=>entry&&apply(entry.saved,entry.id)}>{label("apply")}</Button>
    <Button size="sm" icon="close" variant="ghost" aria-label={label("dismiss")} onClick={()=>dismiss(true)}/>
    </div>
    {expanded&&<div className="pr-evidence">
      {isProId(profile)&&<span className="pr-shape" title={label("preview")}><DeviceCover id={profile}/></span>}
      <TopicSelect className="xv-select" aria-label={label("device")} value={device.id}
      onChange={e=>{setChoice(e.target.value);setOverride("");setRuleError(false);}}>
        {found.map(({device:g})=><option value={g.id} key={g.id}>{g.id}</option>)}
      </TopicSelect>
      <TopicSelect className="xv-select" aria-label={label("model")} value={profile} onChange={e=>setOverride(e.target.value)}>
        {!profile&&<option value="">{label("unknown")}</option>}
        {Object.keys(profiles).map(p=><option key={p} value={p}>{profileName(p)}</option>)}
      </TopicSelect>
      <Button size="sm" disabled={!types.length} onClick={()=>writeProfile()}>{label("saveProfileRule")}</Button>
      <Button size="sm" disabled={result.saved.status==="missing"} onClick={()=>writeProfile(true)}>{label("forgetRule")}</Button>
      <code>{device.evidence.join(" · ")}<br/>{device.channels.flatMap(c=>c.paths??[]).slice(0,14).join(" · ")}</code>
      {device.conflict&&<small>{label("conflictingProfiles")}</small>}
      {result.saved.status==="match"&&<small role="status">{label("profileRuleActive")}</small>}
      {fields.some(rule=>rule.status==="match")&&<small role="status">{label("fieldsRuleReady")}</small>}
      {(result.saved.status==="stale"||fields.some(rule=>rule.status==="stale"))&&<small role="status">{label("stale")}</small>}
      {ruleError&&<small role="status">{label("ruleWriteFailed")}</small>}
    </div>}
  </div>;
}
