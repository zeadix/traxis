import {useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore,type ReactNode} from "react";
import {createPortal} from "react-dom";
import {getLocale,subscribeLang} from "../i18n";
import {installedModels,subscribeModels} from "../extensions/modelPacks";
import {Button} from "../ui/Button";
import {Icon} from "../ui/Icon";
import {localModels,watchLocal} from "./assets";
import {readBindings} from "./bindings";
import {builtins} from "./builtins";
import {label,nameOf} from "./controlText";
import {ModelLibrary,matches,rememberModel} from "./ModelLibrary";
import {EntityTarget,ModelOptions,type ModelTopics} from "./ModelOptions";
import {modelMessage,modelTitle} from "./modelText";
import {defaultModel,type ModelBinding,type ModelSpec} from "./types";
import "./modelControls.css";

export {modelTitle,modelMessage};

type Props=ModelTopics & {
  bindings:ModelBinding[];
  onChange:(bindings:ModelBinding[])=>void;
  close:()=>void;
  recorded:ReactNode;
  warning?:string;
};
const chooseFrom=["builtin","pack","local"] as const;
type Library=typeof chooseFrom[number];
const usesLibrary=(source:ModelBinding["source"]):source is Library=>
  source==="builtin" || source==="pack" || source==="local";

function issueFor(b:ModelBinding,draft:ModelBinding[],model?:ModelSpec){
  if(b.target==="entity"){
    if(!b.topic||!b.entity?.trim()||!Number.isSafeInteger(b.slot)||(b.slot??0)<0)return label("entityHelp");
    if(draft.some(x=>x!==b && x.target==="entity" && x.topic===b.topic && x.entity?.trim()===b.entity?.trim() && x.slot===b.slot))
      return label("duplicate");
  }
  if(!usesLibrary(b.source))return "";
  if(!model) {
    if(b.source==="pack" && b.pack)return modelMessage("missingPack");
    if(b.source==="local" && b.model)return modelMessage("missingLocal");
    return label("select");
  }
  if(b.target==="extra" && !b.frame && !b.poseTopic)return label("poseHelp");
  if([b.size,b.rotation,b.offset].some(t=>t?.some(x=>!Number.isFinite(x)||Math.abs(x)>100000)) ||
      b.size?.some(n=>n<=0))return label("invalid");
  return "";
}

function sourceChoice(b:ModelBinding,source:ModelBinding["source"]):ModelBinding{
  return {
    id:b.id,target:b.target,source,topic:b.topic,entity:b.entity,slot:b.slot,
    frame:b.frame,poseTopic:b.poseTopic,
  };
}

export function ModelControls({bindings,onChange,close,recorded,warning,...topics}:Props){
  useSyncExternalStore(subscribeLang,getLocale);
  const anchor=useRef<HTMLSpanElement>(null);
  const popup=useRef<HTMLElement>(null);
  const [compact,setCompact]=useState(false);
  useLayoutEffect(()=>{
    const host=anchor.current?.closest<HTMLElement>(".xv-scene");
    if(!host)return;
    const measure=()=>setCompact(!!host.clientWidth && !!host.clientHeight && (host.clientWidth<300 || host.clientHeight<300));
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(host);
    return ()=>observer.disconnect();
  },[]);
  useLayoutEffect(()=>{
    // Opening via a toolbar button must not transfer Ctrl+Z to a form field.
    popup.current?.querySelector<HTMLButtonElement>("[data-model-close]")?.focus({preventScroll:true});
  },[compact]);
  const installed=useSyncExternalStore(subscribeModels,installedModels);
  const [local,setLocal]=useState(localModels);
  useEffect(()=>watchLocal(()=>setLocal(localModels())),[]);
  const options={builtin:builtins,pack:installed,local};
  function find(b:ModelBinding) {
    return usesLibrary(b.source) ? options[b.source].find(spec=>matches(spec,b)) : undefined;
  }
  const saved=bindings.length?bindings:[defaultModel];
  // Keep unfinished choices local to this panel. An undo or a layout switch
  // replaces the saved snapshot, even when the old selection had the same ID.
  const version=JSON.stringify(saved);
  const [edit,setEdit]=useState<{base:string;draft:ModelBinding[]}>();
  const [active,setActive]=useState("primary");
  const draft=edit?.base===version?edit.draft:saved;
  const modified=draft!==saved && JSON.stringify(draft)!==version;
  const b=draft.find(item=>item.id===active)??draft[0];
  const selected=find(b);
  const issue=draft.map(x=>({b:x,msg:issueFor(x,draft,find(x))})).find(x=>{
    const prior=saved.find(item=>item.id===x.b.id);
    return x.msg && JSON.stringify(x.b)!==JSON.stringify(prior);
  });
  function title(item:ModelBinding){
    const spec=find(item);
    const order=draft.indexOf(item);
    const name=spec ? nameOf(spec) : label(item.source);
    return label(item.target)+(order?" "+order:"")+" · "+(item.entity||item.frame||name);
  }
  function editList(next:ModelBinding[],id=b.id){
    setEdit({base:version,draft:next});
    setActive(id);
  }
  function replace(next:ModelBinding){
    editList(draft.map(item=>item===b ? next : item));
  }
  function change(patch:Partial<ModelBinding>){replace({...b,...patch});}
  function choose(spec:ModelSpec){
    if(matches(spec,b))return;
    replace({...sourceChoice(b,b.source),model:spec.id,pack:spec.pack,version:spec.version});
  }
  function add(){
    const id=crypto.randomUUID();
    editList([...draft,{id,target:"extra",source:"builtin"}],id);
  }
  function remove(){
    const remaining=draft.filter(item=>item!==b);
    editList(remaining,remaining[Math.max(0,draft.indexOf(b)-1)].id);
  }
  function apply(){
    if(!modified||issue)return;
    for(const row of draft){
      const spec=find(row);
      if(spec && saved.find(item=>item.id===row.id)!==row)rememberModel(spec);
    }
    onChange(readBindings(draft));
    setEdit(undefined);
  }
  const primary=b.target==="primary";
  const sources:ModelBinding["source"][]=primary?["auto","recording",...chooseFrom,"off"]:
    b.target==="entity"?["recording",...chooseFrom,"off"]:[...chooseFrom,"off"];
  const editor=<aside ref={popup} className="xv-cloud-tools xv-robot-tools xv-model-tools" aria-label={modelTitle()}
    data-model-controls="" data-model-edited={modified}>
    <header>
      <strong><Icon name="cube" size={15}/>{modelTitle()}</strong>
      <Button variant="ghost" size="sm" icon="close" title={label("close")} aria-label={label("close")}
        data-model-close="" onClick={close}/>
    </header>
    <div className="xv-model-body">
      <div className="xv-model-selector">
        <select data-model-device="" className="xv-select" aria-label={label("device")} value={b.id}
          onChange={e=>setActive(e.target.value)}>
          {draft.map(item=><option key={item.id} value={item.id}>{title(item)}</option>)}
        </select>
        <Button variant="ghost" size="sm" icon="plus" disabled={draft.length>=32}
          title={label("add")} data-model-add="" onClick={add}/>
        <Button variant="ghost" size="sm" icon="trash" disabled={primary}
          title={label("remove")} data-model-remove="" onClick={remove}/>
      </div>
      {!primary && <label>{label("target")}
        <select className="xv-select" data-model-target="" value={b.target}
          onChange={e=>change({target:e.target.value==="entity"?"entity":"extra",
            source:b.source==="recording"?"builtin":b.source,slot:0,entity:undefined,topic:undefined,poseTopic:undefined,frame:undefined})}>
          <option value="extra">{label("extra")}</option><option value="entity">{label("entity")}</option>
        </select>
      </label>}
      {b.target==="entity" && <EntityTarget b={b} change={change} topics={topics.sceneTopics}/>}
      <label>{label("source")}
        <select data-model-source="" className="xv-select" value={b.source}
          onChange={e=>replace(sourceChoice(b,e.target.value as ModelBinding["source"]))}>
          {sources.map(key=><option value={key} key={key}>{label(key)}</option>)}
        </select>
      </label>
      {usesLibrary(b.source) ? <ModelLibrary key={b.id+":"+b.source} binding={b} options={options[b.source]} choose={choose}/>
        : <small>{label(b.source==="auto"?"autoHelp":b.source==="off"?"offHelp":"recordHelp")}</small>}
      {selected && <ModelOptions key={b.id+":"+b.source+":"+b.model} b={b} change={change} spec={selected} topics={topics}/>}
      {primary && (b.source==="auto" || b.source==="recording") &&
        <div className="xv-model-recorded"><strong>{label("robot")}</strong>{recorded}</div>}
    </div>
    <footer>
      {(issue || warning) && <small role="status">{issue ?
        (issue.b===b?"":title(issue.b)+" · ")+issue.msg : warning}</small>}
      <div className="xv-model-line">
        <Button data-model-reset="" size="sm" variant="ghost" icon="restore" onClick={()=>primary?replace(defaultModel):remove()}>
          {label("restore")}</Button>
        {modified && !issue && <small>{label("editing")}</small>}
        <Button icon="undo" title={label("undo")} size="sm" data-model-undo="" variant="ghost"
          disabled={!modified} onClick={()=>setEdit(undefined)}/>
        <Button data-model-apply="" icon="check" variant="primary" size="sm" onClick={apply}
          disabled={!modified || !!issue}>{label("apply")}</Button>
      </div>
    </footer>
  </aside>;
  // A tiny docked 3D scene cannot host even one usable picker row. Let the
  // editor escape the panel's clipping rectangle, retaining the same draft.
  return <><span ref={anchor} hidden/>
    {compact?createPortal(<div className="xv-model-compact" role="dialog" aria-modal="true" aria-label={modelTitle()}
      onPointerDown={e=>{if(e.currentTarget===e.target)close();}}
      onKeyDown={e=>{
        if(e.key!=="Tab" || !e.currentTarget.contains(e.target as Node))return;
        const nodes=Array.from(e.currentTarget.querySelectorAll<HTMLElement>(
          "button:enabled,input:enabled,select:enabled,summary,[tabindex='0']"
        )).filter(el=>el.getClientRects().length);
        const first=nodes[0],last=nodes[nodes.length-1];
        if(e.target===(e.shiftKey?first:last)){
          e.preventDefault();
          (e.shiftKey?last:first)?.focus();
        }
      }}>{editor}</div>,document.fullscreenElement??document.body):editor}
  </>;
}
