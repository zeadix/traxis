import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { getSkin, subscribeTheme } from "../theme";
import { Button } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import { t } from "../i18n";
import type { MosaicNode } from "./types";
import { VIEW_SINGLETONS } from "../panels/registry";
import { visibleLeaves } from "../replaySession";
import "./shell.css";
import "./skins.css";

export const windowIcons:Record<string,IconName>={
  layouts:"plan", panels:"grid", topics:"list", settings:"sliders", workspace:"layers", timeline:"timeline",
  variables:"braces", datasource:"info", compare:"compare", annotations:"target", live:"activity", tf:"frames",
  extensions:"plus", shortcuts:"table", config:"sliders", batch:"download"
};
const switches = ["topics","panels","settings","layouts","timeline"];
export function WindowRail({tree,toggle,launch,open,selection,details,detailRef}:{
  tree:MosaicNode<string>;toggle:(id:string)=>void;launch?:()=>void; open:(id:string)=>void;
  selection:()=>void;details:boolean;detailRef:React.RefObject<HTMLButtonElement|null>;
}) {
  const active=visibleLeaves(tree);
  const paper = useSyncExternalStore(subscribeTheme, getSkin) === "paper";
  return <div className="xv-rail xv-switches" role="toolbar" aria-orientation={paper ? "horizontal" : "vertical"} aria-label={t("rail.library")}>
    {switches.map(id=>{
      const name=t(VIEW_SINGLETONS[id].title);
      return <button type="button" className="xv-rail__item" key={id} data-window-switch={id}
        title={name} aria-label={name} aria-pressed={active.includes(id)} onClick={()=>toggle(id)}>
        <Icon name={windowIcons[id]} size={16}/>
        {paper && <span>{name}</span>}
      </button>;
    })}
    <div className="xv-rail__spacer"/>
    <button className="xv-rail__item" type="button" ref={detailRef} aria-expanded={details} title={t("ux.selection")} aria-label={t("ux.selection")}
      onClick={selection}><Icon name="info" size={16}/></button>
    {launch && <button type="button" className="xv-rail__item" title={t("start.page")} aria-label={t("start.page")} onClick={launch}><Icon name="home" size={16}/></button>}
    <button type="button" className="xv-rail__item" title={t("view.shortcuts")} aria-label={t("view.shortcuts")} onClick={()=>open("shortcuts")}><Icon name="keyboard" size={16}/></button>
  </div>;
}

export interface Action {
  label:string; run:()=>void; icon?:IconName; key?:string;
  disabled?:boolean; pressed?:boolean; edit?:string; mode?:string; win?:string;
}
export type Menu = {name:string; items:(Action|string)[]};
export function ShellMenus({menus}:{menus:Menu[]}) {
  const [active,setActive]=useState("");
  const host=useRef<HTMLDivElement>(null);
  const group=useRef<HTMLDivElement>(null);
  function toggle(name:string) {
    if (!active) window.dispatchEvent(new CustomEvent("xv-menu-change",{detail:"workspace"}));
    setActive(current=>current===name?"":name);
  }
  useEffect(()=>{
    if(!active)return;
    const dismiss=(e:Event)=>{
      if(!(e.target instanceof Node) || !host.current?.contains(e.target))setActive("");
    };
    const esc=(e:KeyboardEvent)=>{
      if(e.key!=="Escape")return;
      host.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
      setActive("");
    };
    const media=window.matchMedia("(max-width:659px)");
    document.addEventListener("pointerdown",dismiss);
    document.addEventListener("keydown",esc);
    document.addEventListener("focusin",dismiss);
    window.addEventListener("xv-menu-change",dismiss);
    media.addEventListener("change",dismiss);
    return ()=>{
      document.removeEventListener("pointerdown",dismiss);
      document.removeEventListener("keydown",esc);
      document.removeEventListener("focusin",dismiss);
      window.removeEventListener("xv-menu-change",dismiss);
      media.removeEventListener("change",dismiss);
    };
  },[active]);
  return (
    <div className="xv-shell-menus" ref={host} onKeyDown={e=>{
      if(!["ArrowDown","ArrowUp","Home","End"].includes(e.key))return;
      const trigger=(e.target as HTMLElement).closest<HTMLButtonElement>("[data-shell-menu]");
      e.preventDefault();
      if(trigger && !active)toggle(trigger.dataset.shellMenu!);
      requestAnimationFrame(()=>{
        const rows=[...group.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")??[]];
        const i=rows.indexOf(document.activeElement as HTMLButtonElement);
        const next=e.key==="Home"?0:e.key==="End"?rows.length-1:e.key==="ArrowDown"?(i+1)%rows.length:(i<=0?rows.length:i)-1;
        rows[next]?.focus();
      });
    }}>
      {[...menus,{name:"all",items:menus.flatMap(m=>[m.name,...m.items])}].map(({name,items})=>{
        const open=active===name;
        const label=name==="all"?t("shell.menu"):name;
        return <div className={"xv-menu"+(name==="all"?" is-compact":"")} key={name}>
          <button className={"xv-menu-btn"+(open?" open":"")} data-shell-menu={name} type="button"
            aria-expanded={open} aria-label={label} onClick={()=>toggle(name)}>
            {name==="all"?<Icon name="list" size={16}/>:<>{label}<Icon name="chevron-down" size={11}/></>}
          </button>
          {open&&<div className="xv-menu-pop" role="group" aria-label={label} ref={group}>
            {items.map((item,index)=>typeof item==="string"?
              <div key={index} className={item?"xv-menu-category":"xv-menu-sep"}>{item}</div>:
              <button type="button" key={index} className="xv-menu-item" data-edit={item.edit}
                data-desk-switch={item.mode} data-menu-window={item.win} disabled={item.disabled}
                aria-pressed={item.pressed} onClick={()=>{setActive("");item.run();}}>
                <Icon name={item.icon??"box"} size={15}/><span>{item.label}</span>
                {item.key?<kbd>{item.key}</kbd>:item.pressed?<Icon name="check" size={14}/>:null}
              </button>)}
          </div>}
        </div>;
      })}
    </div>
  );
}

export function ShellSearch({onOpen}:{onOpen:()=>void}) {
  return (
    <button className="xv-searchbox" id="xv-appbar-search-btn" type="button"
      onClick={onOpen} aria-label={t("menu.search")}>
      <Icon name="search" size={14}/><span>{t("shell.search")}</span><span className="xv-kbd">Ctrl K</span>
    </button>
  );
}

export function CloseWorkspace({name,cancel,accept}:{name:string;cancel:()=>void;accept:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const el=ref.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  return <dialog className="xv-demo-prompt" data-close-workspace="" ref={ref} aria-labelledby="xv-confirm-close" onCancel={cancel}>
    <h3 id="xv-confirm-close">{t("shell.closePrompt",{name})}</h3>
    <p>{t("shell.closeDetail")}</p>
    <footer><Button onClick={cancel}>{t("settings.cancel")}</Button>
      <Button data-confirm-close="" variant="primary" onClick={accept}>{t("shell.close")}</Button>
    </footer>
  </dialog>;
}
