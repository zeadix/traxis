import sequenceWords from "../timeline/sequenceWords.json";
import { type ChangeEvent, type RefObject } from "react";
import { Button } from "../ui/Button";
import { localWords, t, getLang, type StringKey } from "../i18n";
import type { LaunchProps } from "../start/types";
import type { AppMenu } from "./useMenu";
import words from "./words.json";
import { displayAddress } from "./project";
import {contributions} from "../extensions/manager";
import { recordingAccept } from "../pro/formats/extensions";
import { isDesktop } from "../tauri-bridge";

export type SrcKind = "xvp" | "rosbridge" | "foxglove" | "xvp-stream";
const sources: Record<SrcKind, {label:StringKey; placeholder:StringKey; hint:StringKey}> = {
  xvp: { label: "app.srcXvp", placeholder: "app.srcXvpPlaceholder", hint: "app.srcXvpHint" },
  rosbridge: { label: "app.srcRosbridge", placeholder: "app.srcRosbridgePlaceholder", hint: "app.srcRosbridgeHint" },
  foxglove: { label: "app.srcFoxglove", placeholder: "app.srcFoxglovePlaceholder", hint: "app.srcFoxgloveHint" },
  "xvp-stream": { label: "app.srcXvpStream", placeholder: "app.srcXvpStreamPlaceholder", hint: "app.srcXvpStreamHint" },
};
interface Props {
  page?: AppMenu;
  show: (page?:AppMenu)=>void;
  fileInput: RefObject<HTMLInputElement | null>;
  sourceInput: RefObject<HTMLInputElement | null>;
  onFile: (files:File[])=>void;
  onOpen: LaunchProps["onOpen"];
  onLaunch: ()=>void;
  canDirectory: boolean;
  recent: LaunchProps["recent"];
  requiresFile: (url:string)=>boolean;
  kind: SrcKind;
  setKind: (value:SrcKind)=>void;
  address: string;
  setExtensionUrl:(value:string)=>void;
  setAddress: (value:string)=>void;
  connected:boolean;
  reconnect:boolean;
  compare:boolean;
  onConnect: ()=>void;
  onDisconnect: ()=>void;
}

export function OpenMenu({page, show, fileInput, sourceInput, onFile, onOpen, onLaunch, canDirectory,
  recent, requiresFile, kind, setKind, address, setExtensionUrl, setAddress, connected, reconnect, compare, onConnect, onDisconnect}:Props) {
  const l = localWords(words[getLang()]);
  const active = page === "open" || page === "address" || page === "compare";
  const config = sources[kind];
  const open:Props["onOpen"] = target => {
    show();
    onOpen(target);
  };
  function choose(e:ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.currentTarget.files ?? []);
    e.currentTarget.value = "";
    if (files.length) onFile(files);
  }
  function submit() {
    if (kind === "xvp") open(address.trim() ? {kind:"url",url:address.trim()} : {kind:"file"});
    else if (!connected && address.trim()) {
      show();
      onConnect();
    }
  }
  return <>
    <div className="xv-recording-tools">
    <input hidden ref={fileInput} type="file" multiple accept={[recordingAccept,...contributions("fileHandlers").map(c=>c.suffix)].join(",")} onChange={choose}/>
    <Button id="xv-open-menu" variant="primary" icon="folder-open" iconAfter="chevron-down"
      aria-expanded={active} aria-controls="xv-source-list" aria-label={t("app.open")}
      onClick={()=>show(active ? undefined : "open")}>{t("app.open")}</Button>
    </div>
    <div className="xv-source-pop" id="xv-source-list" role="group" aria-label={t("app.open")} hidden={page!=="open"}>
      <Button className="xv-recording-open" icon="folder-open" aria-keyshortcuts="Control+O Meta+O"
        title={t("local.pick")} onClick={()=>open({kind:"file"})}>{t("local.open")}<kbd>Ctrl O</kbd></Button>
      <Button icon="layers" data-open-sequence="" onClick={()=>{show();fileInput.current?.click();}}>
        {localWords(sequenceWords[getLang()]).open}
      </Button>
      {isDesktop() && <Button icon="activity" title={t("local.pick")}
        onClick={()=>{show();fileInput.current?.click();}}>{t("local.protocol")}</Button>}
      <Button icon="box" disabled={!canDirectory} title={t(canDirectory?"app.openLocalDirTitle":"app.localDirUnsupported")}
        onClick={()=>open({kind:"directory"})}>{t("start.directory")}</Button>
      <Button icon="link" data-open-url="" aria-keyshortcuts="Alt+O"
        onClick={()=>{setKind("xvp");show("address");}}>{t("start.openUrl")}<kbd>Alt O</kbd></Button>
      <Button icon="waveform" data-open-live="" onClick={()=>{if(kind==="xvp")setKind("rosbridge");show("address");}}>
        {t("view.live")}</Button>
      {contributions("connections").map(c=><Button key={c.uid} icon="link" onClick={()=>{
        setKind("xvp");setExtensionUrl(c.source+":");show("address");
      }}>{c.title}</Button>)}
      {connected && <Button icon="stop" data-disconnect-live="" onClick={()=>{show();onDisconnect();}}>{t("app.disconnect")}</Button>}
      <Button icon="compare" data-open-compare="" title={t("app.compareTitle")} aria-pressed={compare}
        iconAfter={compare ? "check" : undefined} onClick={()=>show("compare")}>{l.compare}</Button>
      <Button icon="layers" onClick={()=>{show();onLaunch();}}>{t("start.page")}</Button>
      {recent.length>0 && <section className="xv-source-recent">
        <strong>{t("start.recent")}</strong>
        {recent.map(item=><Button key={item.url} icon="history" title={item.local ? item.name : displayAddress(item.url, location.href) || item.name}
          onClick={()=>open({kind:"recent",url:item.url})}>
          <span>{item.name}</span>{item.local && requiresFile(item.url) && <small>{t("local.pickAgain")}</small>}
        </Button>)}
      </section>}
    </div>
    <div id="xv-address-form" className="xv-source-pop" role="group" aria-label={l.address} hidden={page!=="address"}>
      <label>{t("app.srcKind")}
        <select className="xv-select" value={kind} onChange={e=>setKind(e.target.value as SrcKind)}>
          {Object.entries(sources).map(([id,c])=><option key={id} value={id}>{t(c.label)}</option>)}
        </select>
      </label>
      <label>{l.address}
        <input ref={sourceInput} className="xv-input xv-header__source" value={address} spellCheck={false}
          onChange={e=>setAddress(e.target.value)} onKeyDown={e=>{
            if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault();submit(); }
          }} placeholder={t(config.placeholder)} title={t(config.hint)}/>
      </label>
      <footer>
        <Button variant="ghost" onClick={()=>show("open")}>{t("settings.cancel")}</Button>
        {kind !== "xvp" && connected
          ? <Button icon="stop" onClick={()=>{show();onDisconnect();}}>{t("app.disconnect")}</Button>
          : <Button variant="primary" icon="link" disabled={!address.trim()} onClick={submit}>
              {t(kind==="xvp"?"app.open":reconnect?"ux.reconnect":"app.connect")}
            </Button>}
      </footer>
    </div>
  </>;
}
