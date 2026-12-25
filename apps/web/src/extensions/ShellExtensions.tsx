import {useEffect,useRef,useState,useSyncExternalStore} from "react";
import {Button} from "../ui/Button";
import {resolveIcon,type IconName} from "../ui/Icon";
import {toast} from "../ui/Toast";
import {SandboxPanel} from "./SandboxPanel";
import {backgroundOf,contributions,extensionSettings,extVersion,noteExtError,pluginActions,preferences,savePreferences,subscribeExt,type Contribution} from "./manager";
import type {Action,Menu} from "../dock/Shell";
import {extensionLoad} from "./host";
import {t} from "../i18n";
import "./shellExtensions.css";

export function pluginIcon(icon?:string,ext=""):IconName{
  return resolveIcon(ext,icon);
}

export function PluginFields({ext,panel,settings,set}:{ext:string;panel?:string;settings?:Record<string,unknown>;set?:(k:string,v:string)=>void}){
  useSyncExternalStore(subscribeExt,extVersion);
  const values=extensionSettings(ext,panel,settings);
  const fields=contributions("settings").filter(c=>c.ext===ext&&c.panel===panel);
  if(!fields.length)return panel?<>{t("desk.extConfig")}</>:null;
  return <>{fields.map(c=>{
    const change=(v:string)=>set?set("extension."+c.id,v):savePreferences(ext,{values:{...values,[c.id]:v}});
    const value=String(values[c.id]);
    return <label className="xv-ext-field" key={c.id}>{c.title}
      {c.input==="checkbox"?<input type="checkbox" checked={value==="true"} onChange={e=>change(String(e.target.checked))}/>:
      <input type={c.input==="number"?"number":"text"} className="xv-input" value={value} onChange={e=>change(e.target.value)}/>}
    </label>;
  })}</>;
}

export function PluginPreferences({ext}:{ext:string}){
  const [stats,update]=useState(()=>extensionLoad(ext));
  useEffect(()=>{const timer=setInterval(()=>update(extensionLoad(ext)),1500);return()=>clearInterval(timer);},[ext]);
  const pref=preferences(ext);
  const actions=pluginActions().filter(a=>a.ext===ext);
  const sum=(key:keyof typeof stats[number])=>stats.reduce((n,s)=>n+s[key],0);
  return <details className="xv-ext-prefs">
    <summary>{t("ext.preferences")}</summary>
    {actions.length>0&&<>
      <label><input type="checkbox" checked={!!pref.pin} onChange={e=>savePreferences(ext,{pin:e.target.checked})}/>
        {t("ext.allowShell")}</label>
      <label className="xv-ext-field">{t("ext.order")}<input className="xv-input" type="number" value={pref.order??0} onChange={e=>savePreferences(ext,{order:Number(e.target.value)})}/></label>
      {actions.map(a=><label key={a.id}><input type="checkbox" checked={!pref.hidden?.includes(a.id)} onChange={e=>savePreferences(ext,{hidden:e.target.checked?(pref.hidden??[]).filter((x:string)=>x!==a.id):[...pref.hidden??[],a.id]})}/>{a.title}</label>)}
    </>}
    <label className="xv-ext-field">{t("ext.bus")}<input className="xv-input" value={pref.peers??""} onChange={e=>savePreferences(ext,{peers:e.target.value})}/></label>
    <PluginFields ext={ext}/>
    <p>{t("ext.usage")} · {stats.length} / {sum("subscriptions")} / {sum("pending")}</p>
    <p>{t("ext.latency")} · {sum("calls")} / {(sum("ms")/Math.max(1,sum("calls"))).toFixed(1)} ms / {sum("bytes")} B</p>
  </details>;
}

type Context={location:string;panel?:string;topic?:string};
export function usePluginShell(open:(id:string)=>void,add:(type:string)=>void,timeNs:number){
  const revision=useSyncExternalStore(subscribeExt,extVersion);
  const [dialog,show]=useState<Contribution>();
  const [popup,context]=useState<{x:number;y:number;target:Context}>();
  const modal=useRef<HTMLDialogElement>(null);
  const pinned=(c:Contribution)=>preferences(c.ext).pin;
  const actions=pluginActions().filter(c=>!preferences(c.ext).hidden?.includes(c.id))
    .sort((a,b)=>(preferences(a.ext).order??0)-(preferences(b.ext).order??0));
  const shortcuts=contributions("keybindings").filter(pinned);
  const find=(ref:Contribution)=>actions.find(a=>a.ext===ref.ext&&a.id===ref.command);
  async function run(c:Contribution,target?:Context){
    context(undefined);
    if(c.kind==="windows")return open("ext:"+c.uid);
    if(c.kind==="dialogs")return show(c);
    const sb=backgroundOf(c.ext);
    if(!sb)return;
    try{
      const readable=sb.manifest.permissions.includes("data:read");
      const result=await sb.invoke<{message?:string;panel?:string;download?:string}>("command:"+c.id,
        readable?{timeNs,target}:{location:target?.location});
      if(sb!==backgroundOf(c.ext))return;
      if(typeof result?.message==="string")toast(c.ext+" · "+result.message.slice(0,500));
      if(result?.panel&&sb.manifest.contributes.panels?.some(p=>p.type===result.panel))add(c.ext+"/"+result.panel);
      if(c.kind==="exporters"&&typeof result?.download==="string"&&confirm(t("ext.download")+" "+c.ext)){
        const link=document.createElement("a");
        link.href=URL.createObjectURL(new Blob([result.download],{type:"text/plain"}));
        link.download=c.ext+"-"+c.id+".txt";
        link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
      }
    }catch(error){noteExtError(c.ext,String(error));toast(c.ext+" · "+String(error),"danger");}
  }
  const command=(c:Contribution):Action=>({label:c.title,icon:pluginIcon(c.icon,c.ext),run:()=>void run(c),key:shortcuts.find(s=>find(s)===c)?.key});
  const refs=contributions("contextMenus");
  const menus=contributions("menus");
  function merge(base:Menu[]){
    const groups=new Map<string,Action[]>();
    for(const c of actions){
      const refs=menus.filter(m=>find(m)===c);
      for(const ref of refs.length?refs:[undefined]){
        const slot=ref?.location;
        let name=base[c.kind==="windows"?1:2].name;
        if(slot==="menubar.edit")name=base[0].name;
        if(slot==="menubar.window")name=base[1].name;
        if(slot==="menubar.new"&&ref&&pinned(c)&&!base.some(b=>b.name===ref.title)&&ref.title!=="all"&&window.innerWidth>=1200){
          if(groups.has(ref.title)||groups.size<4)name=ref.title;
        }
        const list=groups.get(name)??[];
        list.push(command(c));groups.set(name,list);
      }
    }
    for(const [name,items] of groups){
      const existing=base.find(m=>m.name===name);
      if(existing)existing.items.push(t("view.extensions"),...items);
      else base.push({name,items});
    }
  }
  const current=useRef({shortcuts,find,run,refs});
  current.current={shortcuts,find,run,refs};
  useEffect(()=>{
    if(!actions.length)return;
    const close=()=>context(undefined);
    function key(e:KeyboardEvent){
      if(e.key==="Escape")close();
      if(e.defaultPrevented||e.repeat||!e.ctrlKey||!e.altKey||e.shiftKey||e.metaKey||e.getModifierState("AltGraph")||
        (e.target as HTMLElement)?.closest?.("input,textarea,select,[contenteditable]"))return;
      const api=current.current;
      const binding=api.shortcuts.find(s=>s.key==="Ctrl+Alt+"+e.key.toUpperCase());
      const action=binding&&api.find(binding);
      if(action){e.preventDefault();void api.run(action);}
    }
    function right(e:MouseEvent){
      const el=e.target as HTMLElement;
      if(e.defaultPrevented||el.closest("input,textarea,[contenteditable]"))return;
      const frame=el.closest<HTMLElement>("[data-panel-key]")?.dataset.panelKey;
      const panel=el.closest<HTMLElement>("[data-panel-type]");
      const location=frame==="topics"?"topic":frame==="timeline"?"timeline":panel?"panel":"";
      if(!location||!current.current.refs.some(c=>c.location===location&&current.current.find(c)))return;
      e.preventDefault();
      context({x:e.clientX,y:e.clientY,target:{location,panel:panel?.dataset.panelType,topic:el.closest<HTMLElement>("[data-topic]")?.dataset.topic??panel?.dataset.panelTopic}});
    }
    window.addEventListener("keydown",key);
    window.addEventListener("contextmenu",right);
    window.addEventListener("pointerdown",close);
    return()=>{window.removeEventListener("keydown",key);window.removeEventListener("contextmenu",right);window.removeEventListener("pointerdown",close);};
  },[actions.length]);
  useEffect(()=>{if(dialog&&actions.some(a=>a.uid===dialog.uid))modal.current?.showModal();else show(undefined);},[dialog,revision]);
  const buttons=(kind:"toolbars"|"statusBar")=>contributions(kind).filter(c=>kind==="statusBar"||pinned(c)).sort((a,b)=>(preferences(a.ext).order??0)-(preferences(b.ext).order??0)).slice(0,3).map(c=>{
    const a=find(c);
    return a?<Button key={c.uid} className="xv-extension-action" variant="ghost" title={a.title} aria-label={a.title} icon={pluginIcon(a.icon,a.ext)} onClick={()=>void run(a)}>{kind==="statusBar"?a.title:null}</Button>:
      kind==="statusBar"&&!c.command?<span key={c.uid}>{c.title}</span>:null;
  });
  return {merge,commands:actions.map(c=>({id:"plugin:"+c.uid,label:c.title,hint:c.ext,run:()=>void run(c)})),
    toolbar:buttons("toolbars"),status:buttons("statusBar"),
    ui:<>
      {dialog&&<dialog ref={modal} className="xv-plugin-dialog" aria-label={dialog.title} onClose={()=>show(undefined)}>
        <header>{dialog.title}<Button icon="close" aria-label={t("settings.cancel")} onClick={()=>modal.current?.close()}/></header>
        <SandboxPanel instance={"dialog:"+dialog.uid} extType={dialog.ext+"/"+dialog.panel}/>
      </dialog>}
      {popup&&<div className="xv-menu-pop xv-plugin-context" style={{left:Math.max(0,Math.min(innerWidth-240,popup.x)),top:Math.max(0,Math.min(innerHeight-200,popup.y))}} onPointerDown={e=>e.stopPropagation()}>
        {refs.filter(c=>c.location===popup.target.location).map(c=>{
          const a=find(c);
          return a&&<Button key={c.uid} onClick={()=>void run(a,popup.target)}>{a.title}</Button>;
        })}
      </div>}
    </>};
}
