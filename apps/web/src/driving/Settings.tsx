import {useEffect,useId,useRef,useState} from "react";
import type {ChannelLike,PanelInstance} from "../panels/registry";
import {Button} from "../ui/Button";
import {TopicSelect} from "../ui/TopicSelect";
import {t} from "../i18n";
import {useDevices} from "../pro/context";
import {comparison} from "../pro/replay";
import {contributions} from "../extensions/manager";
import {download} from "../review";
import {label as l,fieldName,type Label} from "./labels";
import {fieldNames,validateProfile,type Profile,type Rule} from "./mapping";
import {resolve,parseEnum} from "./source";
import "./settings.css";

const STORE="traxis.driving.profiles.1";
function stored():Profile[]{
  try{
    const profiles=JSON.parse(localStorage.getItem(STORE)??"[]");
    if(Array.isArray(profiles)&&profiles.length<=64)return profiles.map(validateProfile);
  }catch{ /* Storage may be unavailable. */ }
  return [];
}

interface Props {
  win:PanelInstance; channels:ChannelLike[];
  set:(key:string,value:unknown)=>void;bind:(id:number|null)=>void;
}
function Editor({profile,channels,apply,notify}:{profile:Profile;channels:ChannelLike[];
  apply:(raw:unknown)=>void;notify:(id:Label)=>void}){
  const [field,pick]=useState("control_mode");
  const rule=profile.rules.find(r=>r.field===field);
  const paths=useId();
  const [topic,select]=useState<number>();
  const selected=topic===undefined?channels.find(c=>c.topic===rule?.topic&&
    (rule.schema===undefined||rule.schema===(c.schemaName??""))&&(!rule.encoding||rule.encoding===c.encoding)):
    channels.find(c=>c.id===topic);
  const object=field==="scene"||field==="functions";
  return <form key={JSON.stringify([rule,field])} onSubmit={e=>{
    e.preventDefault();
    if(!selected)return;
    const data=new FormData(e.currentTarget);
    try{
      const values=parseEnum(String(data.get("values")??""));
      const next:Rule={field,topic:selected.topic,path:String(data.get("path")).trim(),
        schema:selected.schemaName??"",encoding:selected.encoding,...(values&&{values})};
      apply({...profile,rules:[...profile.rules.filter(r=>r.field!==field),next]});
    }catch{notify("invalid");}
  }}>
    <label>{l("field")}
      <select className="xv-select" name="field" value={field} onChange={e=>{pick(e.target.value);select(undefined);}}>
        {fieldNames.map(f=><option key={f} value={f}>{profile.rules.some(r=>r.field===f)?"✓ ":""}{fieldName(f)}</option>)}
      </select>
    </label>
    <label>{t("settings.topic")}
      <TopicSelect name="topic" className="xv-select" value={selected?.id??""}
        onChange={e=>select(Number(e.target.value))}>
        <option value="" disabled>{rule?.topic??t("settings.topic")}</option>
        {channels.map(c=><option value={c.id} key={c.id}>{c.topic} · {c.schemaName??c.encoding}</option>)}
      </TopicSelect>
    </label>
    <label>{l("path")}
      <input name="path" required className="xv-input" autoComplete="off" list={paths} maxLength={512}
        defaultValue={rule?.path??""} placeholder={field}/>
      <datalist id={paths}>{selected?.paths?.slice(0,500).map(p=><option key={p} value={p}/>)}</datalist>
    </label>
    {!object&&<label>{l("enum")}
      <textarea className="xv-input" name="values" rows={3} defaultValue={Object.entries(rule?.values??{}).map(([k,v])=>k+"="+v).join("\n")}/>
    </label>}
    <div className="drv-settings-buttons">
      <Button type="submit" disabled={!selected} variant="primary">{l("rule")}</Button>
      <Button disabled={!rule} onClick={()=>apply({...profile,rules:profile.rules.filter(r=>r.field!==field)})}>{l("remove")}</Button>
    </div>
  </form>;
}

export default function Settings({win:original,channels:main,set,bind}:Props){
  const {versions}=useDevices();
  const {win,channels,name,version}=comparison(versions,original,main);
  const {available,pool,maxAge,invalid,profile,overflow,selectedId,missing}=resolve(win,channels);
  const config=profile??{name:"Traxis",rules:[]};
  const [title,rename]=useState(config.name);
  const [status,notify]=useState<Label>();
  const [profiles,refresh]=useState(stored);
  const file=useRef<HTMLInputElement>(null);
  const generation=useRef(0);
  useEffect(()=>()=>{generation.current++;},[original.id,name]);
  useEffect(()=>rename(config.name),[config.name]);
  const choices=[...profiles.map(p=>({title:p.name,profile:p})),...contributions("drivingProfiles")
    .map(item=>({title:item.title+" · "+item.ext,profile:item.profile}))];
  const named={...config,name:title.trim()};
  function apply(raw:unknown){
    try{
      const next=validateProfile(raw);
      set("driveProfile",next);
      rename(next.name);
      notify("applied");
      return next;
    }catch{notify("invalid");}
  }
  const assign=(id:number|null)=>{
    if(!name)return bind(id);
    const ch=channels.find(c=>c.id===id);
    set("reviewTopic",ch?{topic:ch.topic,schemaName:ch.schemaName,encoding:ch.encoding}:undefined);
  };
  return <div className="drv-settings">
    <section className="xv-settings-section">
      <div className="xv-section-title">{l("source")}</div>
      <label>{l("source")}
        <TopicSelect className="xv-select" value={name} onChange={e=>set("reviewSource",e.target.value||undefined)}>
          <option value="">{l("primary")}</option>
          {name&&!version&&<option value={name} disabled>{name}</option>}
          {versions.map(v=><option key={v.id} value={v.label} disabled={versions.some(other=>other!==v&&other.label===v.label)}>{v.label} · {v.offsetMs} ms</option>)}
        </TopicSelect>
      </label>
      <label>{l("pin")}
        <TopicSelect className="xv-select" value={selectedId??""} onChange={e=>assign(e.target.value===""?null:Number(e.target.value))}>
          <option value="">{l("auto")}</option>
          {available.map(c=><option key={c.id} value={c.id}>{c.topic} · {c.schemaName??c.encoding}</option>)}
        </TopicSelect>
      </label>
      <small>{overflow?l("tooMany"):pool.length?l("channels")+" · "+pool.map(c=>c.topic).join(", "):l("missing")}</small>
      {missing.length>0&&<small>{l("unresolved")} · {missing.map(r=>r.topic).join(", ")}</small>}
      <label>{l("age")}
        <input key={maxAge} className="xv-input" type="number" step="0.01" min="0.01" max="600" defaultValue={maxAge}
          onBlur={e=>{if(e.target.value&&e.target.validity.valid)set("driveAge",e.target.valueAsNumber);else e.target.value=String(maxAge);}}/>
      </label>
    </section>
    <section className="xv-settings-section">
      <div className="xv-section-title">{l("profile")} · {config.rules.length}</div>
      <label>{l("preset")}
        <TopicSelect className="xv-select" value="" disabled={!choices.length} onChange={e=>apply(choices[Number(e.target.value)]?.profile)}>
          <option value="" disabled>{l("pick")}</option>
          {choices.map((p,i)=><option key={i} value={i}>{p.title}</option>)}
        </TopicSelect>
      </label>
      <label>{l("name")}<input className="xv-input" value={title} maxLength={128} onChange={e=>rename(e.target.value)}/></label>
      {config.rules.map(r=><small key={r.field}>{fieldName(r.field)} ← {r.topic} · {r.path}</small>)}
      <details open={!config.rules.length||undefined}>
        <summary>{l("edit")}</summary>
        <Editor key={JSON.stringify([name,config.rules])} profile={named} channels={available} apply={apply} notify={notify}/>
      </details>
      <div className="drv-settings-buttons">
        <Button onClick={()=>file.current?.click()} icon="folder-open">{l("import")}</Button>
        <input type="file" hidden accept=".json,application/json" ref={file} onChange={async e=>{
          const item=e.target.files?.[0];
          e.target.value="";
          if(!item)return;
          const ticket=++generation.current;
          if(item.size>512*1024)return notify("invalid");
          try{const text=await item.text();if(ticket===generation.current)apply(JSON.parse(text));}
          catch{if(ticket===generation.current)notify("invalid");}
        }}/>
        <Button icon="download" disabled={invalid} onClick={()=>{
          try{download("traxis-driving.json",JSON.stringify(validateProfile(named),null,2),"application/json");}
          catch{notify("invalid");}
        }}>{l("export")}</Button>
        <Button disabled={invalid} onClick={()=>{
          const next=apply(named);
          if(!next)return;
          try{
            const items=[next,...stored().filter(p=>p.name!==next.name)];
            if(items.length>64)throw Error("limit");
            localStorage.setItem(STORE,JSON.stringify(items));
            refresh(items);notify("saved");
          }catch{notify("storage");}
        }}>{l("save")}</Button>
        <Button onClick={()=>{set("driveReset",true);notify("applied");}}>{l("reset")}</Button>
      </div>
      <Button disabled={invalid} onClick={()=>{
        try{set("driveAll",validateProfile(named));notify("applied");}catch{notify("invalid");}
      }}>{l("apply")}</Button>
      <small role="status">{invalid?l("invalid"):status?l(status):""}</small>
    </section>
  </div>;
}
