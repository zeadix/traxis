import { topicSearch } from "./ui/topicSearch";
import { Icon } from "./ui/Icon";
import { t } from "./i18n";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type {ReviewProps} from "./review";

export interface Command {
  id: string;
  label: string;
  hint?: string;
  keywords?: string;
  disabled?: boolean;
  run: () => void;
}
interface Props {
  source:string;
  open: boolean;
  commands: Command[];
  onClose: () => void;
  channels: ReviewProps["channels"];
  openField: ReviewProps["open"];
}
const recentKey = "xv.recent.commands";
function recentCommands(): string[] {
  try {
    const recent = JSON.parse(localStorage.getItem(recentKey) ?? "[]");
    return Array.isArray(recent) ? recent.filter(v=>typeof v==="string").slice(0,5) : [];
  } catch { return []; }
}

export function CommandPalette({ source, open, commands, onClose, channels, openField }: Props) {
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    setQ("");
    setIdx(0);
    input.current?.focus();
    return () => { if(previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true}); };
  }, [open]);
  const recent = useMemo(()=>open ? recentCommands() : [],[open]);
  const results = useMemo(()=>{
    if(!open) return [];
    const kw = q.trim().toLowerCase();
    const matches = commands.filter(c=>[c.label,c.hint,c.keywords].some(v=>v?.toLowerCase().includes(kw)));
    if(!kw) return [...recent.flatMap(k=>commands.filter(c=>c.id===k)),...matches.filter(c=>!recent.includes(c.id))];
    const fields:Command[]=[];
    const topics=topicSearch(q);
    for(const ch of channels){
      if(["image","video","pointcloud"].includes(ch.kind??"")) continue;
      if(topics.matches(ch.topic)) fields.push({id:"topic-"+ch.id,label:ch.topic,hint:source+" · "+t("panel.inspect"),run:()=>openField("inspect",ch.id,"")});
      for(const path of ch.paths??[]){
        const full=ch.topic+"."+path;
        if(!full.toLowerCase().includes(kw) && !(path==="speed_kph" && t("ux.speed").includes(kw))) continue;
        for(const type of ["plot","signals","gauge","inspect"] as const){
          fields.push({id:ch.id+"-"+path+"-"+type,label:full,hint:source+" · "+t("ux.fields")+" · "+t(("panel."+type) as import("./i18n").StringKey),run:()=>openField(type,ch.id,path)});
        }
        if(fields.length>=80) break;
      }
      if(fields.length>=80) break;
    }
    return [...matches,...fields];
  },[open,q,commands,channels,openField,recent,source]);
  const index=Math.min(idx,results.length-1);
  useEffect(()=>{list.current?.children[index]?.scrollIntoView({block:"nearest"});},[index,q,open]);
  if(!open)return null;
  const run=(c?:Command)=>{
    if(!c || c.disabled)return;
    if(commands.includes(c))try{localStorage.setItem(recentKey,JSON.stringify([c.id,...recent.filter(r=>r!==c.id)].slice(0,5)));}catch{ /* session only */ }
    c.run(); onClose();
  };
  return <div className="xv-palette__backdrop" onClick={onClose}>
    <div className="xv-palette" role="dialog" aria-label={t("menu.search")} onClick={e=>e.stopPropagation()}>
      <div className="xv-palette__find"><Icon name="search" size={17}/>
      <input ref={input} role="combobox" aria-expanded aria-autocomplete="list" aria-controls={id} aria-label={t("menu.search")}
        aria-activedescendant={index>=0?id+index:undefined} className="xv-palette__input"
        placeholder={t("cmd.placeholder")} value={q}
        onChange={e=>{setQ(e.target.value);setIdx(0);}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return;
          if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();setIdx(Math.max(0,Math.min(results.length-1,index+(e.key==="ArrowDown"?1:-1))));}
          if(e.key==="Enter"){e.preventDefault();run(results[index]);}
          if(e.key==="Tab"||e.key==="Escape"){e.preventDefault();onClose();}
        }}/>
      <button type="button" aria-label={t("shell.closeMenu")} onClick={onClose}>Esc</button></div>
      <div className="xv-palette__list" role="listbox" id={id} ref={list}>
        {results.map((c,i)=><div key={c.id} id={id+i} role="option" aria-selected={i===index} aria-disabled={c.disabled}
          className={"xv-palette__item"+(i===index?" xv-palette__item--on":"")}
          onMouseMove={()=>setIdx(i)} onClick={()=>run(c)}>
          <Icon name={c.id.startsWith("panel-")?"grid":c.id.startsWith("view-")?"layers":c.id.startsWith("act-")?"activity":"braces"} size={16}/>
          <span title={c.label}>{c.label}</span><span className="xv-palette__hint">{c.disabled?t("panel.allOpen"):!q && recent.includes(c.id)?t("ux.recent"):c.hint}</span>
        </div>)}
      </div>
      {!results.length && <p role="status">{t("cmd.noMatch")}</p>}
      <footer><kbd>↑ ↓</kbd>{t("shell.navigate")}<kbd>↵</kbd>{t("shell.run")}<kbd>Esc</kbd>{t("shell.closeMenu")}</footer>
    </div>
  </div>;
}
