import { useLayoutEffect, useRef, useState } from "react";
import { getLocale, t } from "../i18n";
import { Button } from "../ui/Button";
import { Brand } from "../ui/Brand";
import { Icon } from "../ui/Icon";
import { getTheme, toggleTheme } from "../theme";
import type { LaunchProps, LaunchTarget } from "./types";
import { word } from "./catalog";
import "./launch.css";

import {version} from "../../package.json";
import Samples, { type GalleryFilter } from "./Samples";

type Sheet = "source" | "address";
type Open = (target: LaunchTarget) => void;

function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector<HTMLElement>("[data-launch-focus]")?.focus({preventScroll:true});
    return () => el.close();
  }, []);
  return ref;
}

function Sources({app, open, show, enterEmpty}: {
  app: LaunchProps; open: Open; show: (sheet: Sheet) => void; enterEmpty?: () => void;
}) {

  return <div className="xv-launch-sources">
    <Button variant="primary" icon="folder-open" data-launch-file=""
      title={app.desktop ? t("app.openFileDesktop") : t("local.pick")} onClick={() => open({kind:"file"})}>
      {t("local.open")}
    </Button>
    {enterEmpty && <Button icon="grid" data-launch-manual="" onClick={enterEmpty}>
      {t("start.enterEmptyWorkspace")}
    </Button>}
    {app.canDirectory &&
      <Button variant="ghost" icon="folder-open" data-launch-directory="" onClick={() => open({kind:"directory"})}
        title={t("app.openLocalDirTitle")}>{t("start.directory")}</Button>}
    <Button variant="ghost" icon="link" data-launch-url="" onClick={() => show("address")}>{t("start.openUrl")}</Button>
    <Button variant="ghost" icon="activity" data-launch-live="" onClick={() => open({kind:"live"})}>{t("view.live")}</Button>
  </div>;
}

function Recordings({app, open}: {app: LaunchProps; open: Open}) {
  return <>
    <section className="xv-launch-recordings">
      <h3>{t("start.recent")}</h3>
      {app.recent.length === 0 && <p>{t("start.noRecent")}</p>}
      {app.recent.map(r => {
        const sample = app.samples.find(item=>item.url===r.url);
        const name = r.name;
        const time = new Date(r.ts);
        return <Button key={r.url} data-launch-recent="" variant="ghost" icon="layers" title={name}
          onClick={() => open({kind:"recent",url:r.url})}>
          <span><b>{name}</b><small>{sample?.telemetry ? word("synthetic") : r.local || r.url.startsWith("local:") ? t("start.local") : "URL"}
            {Number.isFinite(time.valueOf()) && " · " + time.toLocaleDateString(getLocale())}</small></span>
        </Button>;
      })}
    </section>
  </>;
}

function SourceDialog({app, sheet, show, open, cancel}: {
  app: LaunchProps; sheet: Sheet; show: (sheet: Sheet) => void; open: Open; cancel: () => void;
}) {
  const ref = useModal();
  const [url,setUrl] = useState("");
  const [invalid,setInvalid] = useState(false);
  const title = sheet === "address" ? t("start.openUrl") : t("start.choose");
  return <dialog ref={ref} className="xv-launch-picker" data-launch-picker={sheet} aria-label={title}
    onKeyDown={e => e.stopPropagation()} onCancel={e => {e.stopPropagation(); e.preventDefault(); cancel();}}>
    <header><h2>{title}</h2><Button variant="ghost" icon="close" aria-label={t("settings.cancel")} onClick={cancel}/></header>
    {sheet === "address" ? <form onSubmit={event => {
      event.preventDefault();
      const address = url.trim();
      try {
        const parsed = new URL(address, window.location.href);
        const explicitPath = /^(?:https?:\/\/|\.{0,2}\/)/i.test(address);
        if (!explicitPath || !["http:","https:"].includes(parsed.protocol)) throw new Error();
      } catch {
        setInvalid(true);
        return;
      }
      open({kind:"url",url:address});
    }}>
      <label htmlFor="xv-launch-address">{t("start.address")}</label>
      <input id="xv-launch-address" className="xv-input xv-input--lg" spellCheck={false} autoComplete="off"
        data-launch-focus="" data-launch-address="" placeholder="https://…/drive.mcap" value={url}
        onChange={e => {setUrl(e.target.value);setInvalid(false);}} aria-invalid={invalid}/>
      {invalid && <p role="alert">{t("start.badUrl")}</p>}
      <Button size="lg" variant="primary" type="submit" disabled={!url.trim()}>{t("app.open")}</Button>
    </form> : <>
      <Sources app={app} open={open} show={show}/>
      <Recordings app={app} open={open}/>
    </>}
  </dialog>;
}

export default function LaunchPage(app:LaunchProps) {
  const ref=useModal();
  const [sheet,show]=useState<Sheet|null>(null);
  const [skip,setSkip]=useState(app.skip);
  const [filter,setFilter]=useState<GalleryFilter>({query:"",group:"all",page:0});
  const [confirmed,confirm]=useState(false);
  const changed=skip!==app.skip;
  const closeLabel=app.source?t("start.return"):t("start.close");
  const light=getTheme()==="light";
  const changeQuery=(query:string)=>setFilter({...filter,query,page:0});
  function open(target:LaunchTarget) {
    show(null);
    app.onOpen(target);
  }
  return <dialog ref={ref} className="xv-launch" data-launch="gallery" aria-label={t("start.page")}
    onKeyDownCapture={e=>{
      if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&e.key.toLowerCase()==="o"&&!e.nativeEvent.isComposing){
        e.preventDefault();e.stopPropagation();
        if(!e.repeat)open({kind:"file"});
      }
    }}
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault();app.onClose();}}>
    <div className="xv-launch-gallery">
      <header tabIndex={-1} data-launch-focus="">
        <strong className="xv-header__brand"><Brand/></strong>
        <span>{t("start.page")}</span>
        <label className="xv-launch-search">
          <Icon name="search" size={14}/>
          <input className="xv-input" type="search" autoComplete="off" spellCheck={false}
            data-launch-search="" aria-label={word("search")} placeholder={word("search")} value={filter.query}
            onChange={e=>changeQuery(e.target.value)}
            onKeyDown={e=>{
              if(e.key==="Escape" && filter.query && !e.nativeEvent.isComposing){
                e.preventDefault();
                changeQuery("");
              }
            }}/>
        </label>
        <Button variant="ghost" icon={light?"moon":"sun"} data-launch-theme=""
          aria-label={t("app.switchTheme")} title={light?t("app.toDarkTitle"):t("app.toLightTitle")}
          onClick={()=>toggleTheme()}/>
        <Button variant="ghost" icon="close" data-launch-close="" aria-label={closeLabel} title={closeLabel}
          onClick={app.onClose}><span>{closeLabel}</span></Button>
      </header>
      <div className="xv-launch-gallery-body">
        <aside>
          <Sources app={app} open={open} show={show} enterEmpty={app.source ? undefined : app.onClose}/>
          <Button className="xv-launch-more" data-launch-more="" icon="layers" variant="ghost" onClick={()=>show("source")}>{t("start.more")}</Button>
          <Recordings app={app} open={open}/>
        </aside>
        <Samples {...app} filter={filter} setFilter={setFilter}/>
      </div>
      <footer>
        <div className="xv-launch-pref" data-feedback={changed||confirmed}>
          <label><input type="checkbox" data-launch-skip="" checked={skip}
            onChange={e=>{setSkip(e.target.checked);confirm(false);}}/>{t("start.skip")}</label>
          <Button disabled={!changed} data-launch-confirm="" icon="check" onClick={()=>{app.onSkip(skip);confirm(true);}}>{t("start.confirm")}</Button>
          <small role="status">{confirmed?t("start.saved"):t("start.reopen")}</small>
        </div>
        <Button variant="ghost" className="xv-launch-about" icon="info" data-launch-about=""
          aria-haspopup="dialog" title={t("release.title")} onClick={app.onAbout}>
          {t("about.title")} <span className="xv-launch-version">v{version}</span>
        </Button>
      </footer>
    </div>
    {sheet && <SourceDialog key={sheet} app={app} sheet={sheet} show={show} open={open} cancel={()=>show(null)}/>}
  </dialog>;
}
