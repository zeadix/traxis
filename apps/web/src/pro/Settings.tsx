import {useState} from "react";
import type {ChannelLike,PanelInstance} from "../panels/registry";
import {TopicSelect} from "../ui/TopicSelect";
import {Button} from "../ui/Button";
import {obj,num,str} from "../robot/robotData";
import {fields as robot} from "./robot/samples";
import {fields as nav} from "./nav/samples";
import {channelsFor,devices,fields,memberChoices,partMapping,scope,usable} from "./signals";
import {isProId} from "./catalog";
import DeviceCover from "../start/DeviceCover";
import {label as l,profileName,type Word} from "./labels";
import {fieldLabel} from "./fieldLabels";
import {comparison} from "./replay";
import {useDevices} from "./context";
import {confirmableFields,fieldsRule,saveFieldsRule} from "./deviceRules";
import "./pro.css";

type Props={win:PanelInstance; channels:ChannelLike[]; set:(k:string,v:unknown)=>void;bind:(id:number|null)=>void};
const keys:Record<string,string[]>={...fields,...nav,...robot};
const extras:Record<string,Word[]>={
  R1:["contactThresholdN","contactHysteresisN"],R2:["contactThresholdN","contactHysteresisN"],
  R3:["contactThresholdN","contactHysteresisN"],R5:["contactThresholdN","contactHysteresisN"],
  R4:["contactThresholdN","contactHysteresisN"], C3:["rcChannels","rcMin","rcMid","rcMax","rcDead"], M3:["aisExpiry"],
};
function MemberPicker({panel,channel,set}:{panel:string;channel:ChannelLike;set:Props["set"]}){
  const {readers}=useDevices();
  const [choices,update]=useState<ReturnType<typeof memberChoices>>();
  return <>
    <Button size="sm" type="button" data-discover-members="" onClick={event=>{
      const row=readers.get(panel)?.();
      if(!row||row.channel.id!==channel.id||row.channel.topic!==channel.topic||
        row.channel.schemaName!==channel.schemaName||row.channel.encoding!==channel.encoding)return update([]);
      const fields=new FormData(event.currentTarget.form!);
      update(memberChoices(row,String(fields.get("arrayPath")??"").trim(),String(fields.get("idPath")??"").trim()));
    }}>{l("inspectMembers")}</Button>
    {choices&&(!choices.length?<small role="status">{l("noMembers")}</small>:
      <TopicSelect className="xv-select" data-member-choice="" value="" aria-label={l("pickMember")} onChange={e=>{
        const choice=choices[Number(e.target.value)];
        if(choice&&e.target.value!=="")set("deviceMember",choice);
      }}>
        <option value="" disabled>{l("pickMember")} ({choices.length})</option>
        {choices.map((choice,i)=><option key={i} value={i} data-schema={choice.arrayPath+" · "+choice.idPath}
          data-topic={choice.id}>{choice.arrayPath} · {choice.idPath} = {choice.id}</option>)}
      </TopicSelect>)}
  </>;
}

export default function Settings({win:original,channels:main,set,bind}:Props){
  const {versions}=useDevices();
  const {win,channels,version,name}=comparison(versions,original,main);
  const kind=win.type.replace(/^pro/,"");
  const config=win.settings??{};
  const groups=devices(channels);
  const pool=channelsFor(win,channels,true);
  const selected=channels.find(c=>c.id===win.bindId);
  const device=selected?scope(selected):str(config.device);
  const mapping=obj(config.mapping);
  const model=str(config.bodyType);
  const group=groups.find(g=>g.id===(device||"/"))??(!device&&groups.length===1?groups[0]:undefined);
  const detected=group?.profile??"";
  const preview=model||detected;
  const [key,field]=useState("");
  const names=keys[kind]??[];
  const target=names.includes(key)?key:names[0];
  const [chosen,choose]=useState<number>();
  const [ruleNotice, setRuleNotice]=useState<Word>();
  const [, refreshRule]=useState(0);
  const saved=obj(mapping[target]);
  const source=pool.find(c=>c.id===chosen)??pool.find(c=>c.topic===saved.topic)??selected??pool[0];
  const member=obj(config.deviceMember);
  const ruleGroup=group&&!config.deviceMember&&!config.singleTopic&&!name?group:undefined;
  const rule=ruleGroup?fieldsRule(ruleGroup.id,win.type,ruleGroup.channels):undefined;
  const prefix=str(member.arrayPath)+".";
  const paths=member.arrayPath?[...new Set((source?.paths??[]).filter(p=>p.startsWith(prefix))
    .map(p=>p.slice(prefix.length).replace(/^\d+\./,"")))]:source?.paths??[];
  const invalid=Object.values(mapping).some(v=>{
    const m=obj(v);
    return !pool.some(c=>c.topic===m.topic&&(c.schemaName??"")===m.schema&&c.encoding===m.encoding);
  });
  return <div className="pr-settings">
    {(name||versions.length>0)&&<section className="xv-settings-section">
      <label>{l("recording")}
        <TopicSelect className="xv-select" aria-label={l("recording")} data-pro-recording="" value={name}
          onChange={e=>set("reviewSource",e.target.value||undefined)}>
          <option value="">{l("base")}</option>
          {name&&!version&&<option value={name} disabled>{name} · {l("noSource")}</option>}
          {versions.map(v=><option key={v.id} value={v.label} disabled={versions.some(other=>other.id!==v.id&&other.label===v.label)}>
            {v.label} · {v.offsetMs} ms
          </option>)}
        </TopicSelect>
      </label>
    </section>}
    {kind!=="C1"&&<section className="xv-settings-section">
      <label>{l("device")}
        <TopicSelect className="xv-select" aria-label={l("device")} value={device} onChange={e=>set("device",e.target.value||undefined)}>
          <option value="">{l("automatic")}</option>
          {groups.map(g=><option key={g.id} value={g.id}>{g.id} · {profileName(g.profile)}</option>)}
        </TopicSelect>
      </label>
      <label>{l("source")}
        <TopicSelect className="xv-select" aria-label={l("source")} value={win.bindId??""} onChange={e=>{
          const id=e.target.value===""?null:Number(e.target.value);
          if(!name)return bind(id);
          const ch=channels.find(c=>c.id===id);
          set("reviewTopic",ch?{topic:ch.topic,schemaName:ch.schemaName,encoding:ch.encoding}:undefined);
        }}>
          <option value="">{l("automatic")}</option>
          {channels.filter(usable).map(c=><option value={c.id} key={c.id}>{c.topic}</option>)}
        </TopicSelect>
      </label>
      <label className="pr-check"><input type="checkbox" disabled={!selected||!!config.deviceMember} checked={config.singleTopic===true||!!config.deviceMember} onChange={e=>set("singleTopic",e.target.checked)}/>{l("isolated")}</label>
      <details open={config.deviceMember!=null||undefined}>
        <summary>{l("member")}{member.id?" · "+str(member.id):""}</summary>
        <form key={JSON.stringify([selected?.id,member])} data-member-fields="" onSubmit={e=>{
          e.preventDefault();
          const fields=new FormData(e.currentTarget);
          if(!selected)return;
          const [arrayPath,idPath,id]=["arrayPath","idPath","id"].map(k=>String(fields.get(k)).trim());
          if(arrayPath&&idPath&&id)set("deviceMember",{arrayPath,idPath,id,topic:selected.topic,
            schema:selected.schemaName??"",encoding:selected.encoding});
        }}>
          <small>{l("memberHint")}</small>
          {selected&&<MemberPicker key={JSON.stringify([name,selected.id,selected.topic,selected.schemaName,selected.encoding])}
            panel={win.id} channel={selected} set={set}/>}
          {(["arrayPath","idPath","id"] as const).map((k,i)=><label key={k}>
            {l(i===0?"deviceArray":i===1?"memberKey":"memberId")}
            <input name={k} className="xv-input" disabled={!selected} required maxLength={i===2?256:512}
              placeholder={["devices","id","R1"][i]} defaultValue={str(member[k])}/>
          </label>)}
          <div className="pr-pair">
            <Button type="submit" variant="primary" disabled={!selected}>{l("bind")}</Button>
            <Button type="button" disabled={config.deviceMember==null} onClick={()=>set("deviceMember",undefined)}>{l("remove")}</Button>
          </div>
        </form>
      </details>
      {(invalid||config.unbound===true)&&<small role="status">{l("stale")}</small>}
    </section>}
    {(kind==="C2"||kind.startsWith("R"))&&<section className="xv-settings-section">
      {kind==="C2"&&<label>{l("shape")}
        <TopicSelect className="xv-select" aria-label={l("shape")} value={model} onChange={e=>set("bodyType",e.target.value||undefined)}>
          <option value="">{l("automatic")}</option><option value="off">{l("off")}</option>
          {["quad-flight","fixed-wing","usv","harbor-ais"].map(id=><option key={id} value={id}>{profileName(id)}</option>)}
        </TopicSelect>
        {isProId(preview)&&<span className="pr-shape" title={l("preview")}><DeviceCover id={preview}/></span>}
      </label>}
      <label>{l("ids")}
        <textarea className="xv-input" rows={3} key={str(config.partNames)} defaultValue={str(config.partNames)}
          placeholder="rear_right=RR" onInput={e=>e.currentTarget.setCustomValidity("")} onBlur={e=>{
            const v=e.currentTarget.value.trim();
            if(v&&!partMapping(v).size){
              e.currentTarget.setCustomValidity(l("partHint"));
              e.currentTarget.reportValidity();
            }else set("partNames",v||undefined);
          }}/>
        <small>{l("partHint")}</small>
      </label>
    </section>}
    {target && <section className="xv-settings-section">
      <label>{l("fields")}
        <TopicSelect value={target} className="xv-select" aria-label={l("fields")} onChange={e=>{field(e.target.value);choose(undefined);}}>
          {names.map(name=><option key={name} value={name} data-schema={name}
            data-alias={[name,fieldLabel(name,"zh"),fieldLabel(name,"en")].join(" ")}>
            {mapping[name]?"✓ ":""}{fieldLabel(name)}
          </option>)}
        </TopicSelect>
      </label>
      <TopicSelect value={source?.id??""} disabled={!pool.length} className="xv-select" aria-label={l("input")} onChange={e=>choose(Number(e.target.value))}>
        {pool.map(c=><option key={c.id} value={c.id}>{c.topic}</option>)}
      </TopicSelect>
      <form key={JSON.stringify([target,source?.id,saved])} onSubmit={e=>{
        e.preventDefault();
        if(!source)return;
        const form=new FormData(e.currentTarget);
        const path=String(form.get("path")).trim();
        if(!path)return;
        set("mapping",{...mapping,[target]:{schema:source.schemaName??"",encoding:source.encoding,topic:source.topic,
          path:paths.includes(path)?path:paths.find(p=>p.toLowerCase()===path.toLowerCase())??path,
          unit:String(form.get("unit")).trim(),frame:String(form.get("frame")).trim(),clock:"log",
          scale:Number(form.get("scale")),offset:Number(form.get("offset"))}});
      }}>
        <label>{l("input")}<input required name="path" data-pro-path="" placeholder={l("sourceField")} defaultValue={str(saved.path)||target} className="xv-input"/></label>
        {paths.length>0&&<TopicSelect className="xv-select" aria-label={l("available")} value="" onChange={e=>{
          const input=e.target.form?.elements.namedItem("path") as HTMLInputElement|null;
          if(input&&e.target.value)input.value=e.target.value;
        }}><option value="">{l("available")} · {paths.length}</option>{paths.map(p=><option key={p} value={p}>{p}</option>)}</TopicSelect>}
        <div className="pr-pair">{(["scale","offset"] as const).map(k=><label key={k}>{l(k)}
          <input name={k} type="number" required step="any" className="xv-input" defaultValue={num(saved[k])??(k==="scale"?1:0)}/>
        </label>)}</div>
        <div className="pr-pair">
          <label>{l("unitInput")}<input name="unit" className="xv-input" defaultValue={str(saved.unit)} placeholder="—"/></label>
          <label>{l("frame")}<input name="frame" className="xv-input" defaultValue={str(saved.frame)} placeholder="—"/></label>
        </div>
        <small>{l("mapHint")} {l("logTime")}</small>
        <div className="pr-pair">
          <Button data-pro-bind="" type="submit" variant="primary" disabled={!source}>{l("bind")}</Button>
          <Button type="button" disabled={!mapping[target]} onClick={()=>{const next={...mapping};delete next[target];set("mapping",next);}}>{l("remove")}</Button>
        </div>
      </form>
      {ruleGroup&&<details>
        <summary>{l("fieldRules")}</summary>
        <small>{l("fieldsRuleHint")}</small>
        {rule?.status==="stale"&&<small role="status">{l("stale")}</small>}
        {rule?.status==="match"&&<small>{Object.keys(rule.fields).map(key=>fieldLabel(key)).join(" · ")}</small>}
        <div className="pr-pair">
          <Button size="sm" disabled={!confirmableFields(ruleGroup.channels,mapping)} onClick={()=>{
            const success=saveFieldsRule(ruleGroup.id,win.type,ruleGroup.channels,mapping);
            setRuleNotice(success?"ruleSaved":"ruleWriteFailed");
            if(success)refreshRule(rev=>rev+1);
          }}>{l("saveFieldsRule")}</Button>
          <Button size="sm" disabled={rule?.status!=="match"} onClick={()=>{
            if(rule?.status!=="match")return;
            set("mapping",{...mapping,...rule.fields});
            setRuleNotice("fieldsRuleReady");
          }}>{l("reuseFieldsRule")}</Button>
          <Button size="sm" disabled={!rule||rule.status==="missing"} onClick={()=>{
            const success=saveFieldsRule(ruleGroup.id,win.type,ruleGroup.channels);
            setRuleNotice(success?undefined:"ruleWriteFailed");
            if(success)refreshRule(rev=>rev+1);
          }}>{l("forgetRule")}</Button>
        </div>
        {ruleNotice&&<small role="status">{l(ruleNotice)}</small>}
      </details>}
    </section>}
    <section className="xv-settings-section">
      {["maxAge",...(extras[kind]??[])].map(k=><label key={k}>{l(k==="maxAge"?"expiry":k as Word)}
        <input className="xv-input" key={String(config[k])} type={k==="rcChannels"?"text":"number"} step="any"
          defaultValue={String(config[k]??"")} placeholder={k==="maxAge"?"2":k==="rcChannels"?"1,2,3,4":k==="aisExpiry"?"30":"—"}
          onKeyDown={e=>{if(e.key==="Enter")e.currentTarget.blur();}} onBlur={e=>{
            const v=e.currentTarget.value.trim();
            if(!v || k==="rcChannels"||Number.isFinite(+v))set(k,!v?undefined:k==="rcChannels"?v:+v);
          }}/>
      </label>)}
    </section>
  </div>;
}
