import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { version as webVersion } from "../package.json";
import { About } from "./About";
import { Brand } from "./ui/Brand";
import { Button } from "./ui/Button";
import { t, type StringKey } from "./i18n";
import { isDesktop, updateCommand } from "./tauri-bridge";
import { captureRunning, subscribeCaptures } from "./updateTasks";
import "./version-center.css";

type Version = {version:string;enabled:boolean;received:number;total:number};
type Release = {version:string;notes?:string;generation:number};
const mib=(n:number)=>(n/1048576).toFixed(1)+" MiB";

function useDesktopUpdates(blocked:boolean){
  const preventInstall=useRef(blocked);
  preventInstall.current=blocked;
  const [info,setInfo]=useState<Version>();
  const [next,setNext]=useState<Release>();
  const [phase,setPhase]=useState<"idle"|"checking"|"downloading"|"ready"|"installing">("idle");
  const [message,setMessage]=useState<StringKey>();
  const [auto,setAuto]=useState(()=>localStorage.getItem("traxis.check")!=="off");
  const [prefetch,setPrefetch]=useState(()=>localStorage.getItem("traxis.download")==="on");
  const [beta,setBeta]=useState(()=>localStorage.getItem("traxis.channel")==="beta");
  const lock=useRef(false);
  async function run(action:"check"|"install"|"download",silent=false){
    if(lock.current)return;
    lock.current=true;
    setMessage(undefined);
    let checked=false;
    try{
      if(action==="install"&&next){
        if(preventInstall.current||captureRunning())throw Error("busy");
        setPhase("installing");
        await updateCommand("install_update",{generation:next.generation});
        return;
      }
      let candidate=next;
      if(action==="check"){
        setPhase("checking");
        localStorage.setItem("traxis.lastCheck",String(Date.now()));
        candidate=await updateCommand<Release|undefined>("check_update",{beta});
        checked=true;
        if(!candidate){setNext(undefined);setMessage("release.current");setPhase("idle");return;}
        setNext(candidate);
        if(!prefetch){setPhase("idle");return;}
      }
      if(candidate){
        setPhase("downloading");
        await updateCommand("download_update",{generation:candidate.generation});
        if(action==="download"){
          if(preventInstall.current||captureRunning())throw Error("busy");
          setPhase("installing");
          await updateCommand("install_update",{generation:candidate.generation});
        }else setPhase("ready");
      }
    }catch(e){
      // A new native check invalidates the old generation. A failed prefetch
      // still leaves the new release available for a manual retry.
      if(action==="check" && !checked)setNext(undefined);
      const busy=action!=="check"&&String(e).includes("busy");
      setPhase(busy?"ready":"idle");
      if(!silent)setMessage(busy?"release.busy":"release.failed");
    }finally{lock.current=false;}
  }
  useEffect(()=>{
    let disposed=false;
    async function refresh(){
      try {
        const v=await updateCommand<Version>("update_info");
        if(disposed)return;
        setInfo(v);
        if(v.enabled&&auto&&phase==="idle"&&!next&&Date.now()-Number(localStorage.getItem("traxis.lastCheck")||0)>=86400000)void run("check",true);
      }catch{if(!disposed)setMessage("release.failed");}
    }
    void refresh();
    const timer=setInterval(refresh,phase==="downloading"?350:3600000);
    return ()=>{disposed=true;clearInterval(timer);};
  },[auto,beta,prefetch,phase,next]);
  const working=phase!=="ready"&&phase!=="idle";
  return {info,next,phase,message,auto,prefetch,beta,working,run,
    toggleAuto:(v:boolean)=>{setAuto(v);localStorage.setItem("traxis.check",v?"on":"off");},
    toggleDownload:(v:boolean)=>{setPrefetch(v);localStorage.setItem("traxis.download",v?"on":"off");},
    selectBeta:(v:boolean)=>{setNext(undefined);setPhase("idle");setMessage(undefined);setBeta(v);localStorage.setItem("traxis.channel",v?"beta":"stable");}};
}

type Visibility = { open: boolean; setOpen: (open: boolean) => void };
type CenterProps = Visibility & { blocked: boolean };
type VersionDialogProps = Visibility & {
  current: string;
  available?: string;
  check: () => void;
  disabled: boolean;
  status?: StringKey;
  children?: ReactNode;
  preferences?: ReactNode;
};

function VersionDialog({ open, setOpen, current, available, check, disabled, status, children, preferences }: VersionDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Both the launch gallery and the workspace use one updater and one native dialog.
  useLayoutEffect(() => {
    const el = dialog.current;
    if (open && el && !el.open) {
      el.showModal();
      el.scrollTop = 0;
    }
  }, [open]);
  const close = () => dialog.current?.close();
  const title = t("release.title") + " · v" + current + (available ? " → v" + available : "");
  return <>
    <div className="xv-version-entry">
      <Button variant="ghost" className="xv-version-button" icon={available ? "download" : "info"}
        active={!!available} title={title} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <span>{available ? t("release.update") : "v" + current}</span>
      </Button>
    </div>
    {createPortal(<dialog ref={dialog} className="xv-version" aria-labelledby="xv-version-title"
      onKeyDown={e => e.stopPropagation()} onClose={() => setOpen(false)}>
      <header>
        <h2 id="xv-version-title">{t("release.title")}</h2>
        <Button variant="ghost" icon="close" aria-label={t("device.close")} onClick={close}/>
      </header>
      <div className="xv-version-content">
        <div className="xv-version-row">
          <div className="xv-version-brand">
            <span className="xv-header__brand"><Brand/></span>
            <span className="xv-version-tag">v{current}</span>
          </div>
          <Button icon="sync" disabled={disabled} onClick={check}>{t("release.check")}</Button>
        </div>
        <div className="xv-version-status" role="status">{status && t(status)}</div>
        {available && <h3>{t("release.found")} · v{available}</h3>}
        {children}
        {available && <Button variant="ghost" className="xv-version-later" onClick={close}>{t("release.later")}</Button>}
        {open && <About/>}
        {preferences}
      </div>
    </dialog>, document.body)}
  </>;
}

function DesktopVersion({ blocked, ...visibility }: CenterProps) {
  const u = useDesktopUpdates(blocked);
  const status = u.phase === "checking" ? "release.checking" : u.phase === "installing" ? "release.installing"
    : u.message ?? (u.info && !u.info.enabled ? "release.unconfigured" : undefined);
  const preferences = <fieldset disabled={u.working || !u.info?.enabled}>
    <label>{t("release.channel")}
      <select className="xv-select" value={u.beta ? "beta" : "stable"} onChange={e => u.selectBeta(e.target.value === "beta")}>
        <option value="stable">{t("release.stable")}</option><option value="beta">{t("release.beta")}</option>
      </select>
    </label>
    <label><input type="checkbox" checked={u.auto} onChange={e => u.toggleAuto(e.target.checked)}/>{t("release.auto")}</label>
    <label><input type="checkbox" checked={u.prefetch} onChange={e => u.toggleDownload(e.target.checked)}/>{t("release.autoDownload")}</label>
  </fieldset>;
  return <VersionDialog {...visibility} current={u.info?.version || webVersion} available={u.next?.version} preferences={preferences}
    disabled={u.working || !u.info?.enabled} check={() => void u.run("check")} status={status}>
    {u.next && <>
      {u.next.notes && <pre>{u.next.notes}</pre>}
      {u.phase === "downloading" && <div role="status">
        {t("release.downloading")} {mib(u.info?.received || 0)} / {u.info?.total ? mib(u.info.total) : "…"}
        <progress aria-label={t("release.downloading")} max={u.info?.total || 1}
          value={u.info?.total ? u.info.received : undefined}/>
      </div>}
      {blocked && u.message !== "release.busy" && <p>{t("release.busy")}</p>}
      {u.phase === "ready"
        ? <Button variant="primary" disabled={blocked} onClick={() => void u.run("install")}>{t("release.install")}</Button>
        : <Button variant="primary" icon="download" disabled={u.working || blocked} onClick={() => void u.run("download")}>{t("release.download")}</Button>}
    </>}
  </VersionDialog>;
}

// Web only advertises a newer stable build deployed at this viewer's own base URL.
function newerWebVersion(candidate: unknown) {
  if (typeof candidate !== "string" || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(candidate)) throw Error("version");
  if (candidate.split("+")[0].includes("-")) return false;
  const current = webVersion.split(/[-+]/)[0].split(".").map(Number);
  const available = candidate.split("+")[0].split(".").map(Number);
  const diff = available.findIndex((n, i) => n !== current[i]);
  return diff === -1 ? webVersion.split("+")[0].includes("-") : available[diff] > current[diff];
}

function WebVersion({ blocked, ...visibility }: CenterProps) {
  const [available, setAvailable] = useState<string>();
  const [status, setStatus] = useState<StringKey>();
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    const timer = window.setTimeout(() => refresh(n => n + 1), 86400000);
    let disposed = false;
    setStatus("release.checking");
    void fetch(import.meta.env.BASE_URL + "version.json", {
      cache: "no-store", mode: "same-origin", redirect: "error", signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw Error("version");
      const { version } = await response.json();
      if (disposed) return;
      const newer = newerWebVersion(version);
      setAvailable(newer ? version : undefined);
      setStatus(newer ? undefined : "release.current");
    }).catch(() => {
      if (!disposed) setStatus("release.webFailed");
    }).finally(() => clearTimeout(timeout));
    return () => {
      disposed = true;
      clearTimeout(timeout);
      clearTimeout(timer);
      controller.abort();
    };
  }, [revision]);
  return <VersionDialog {...visibility} current={webVersion} available={available} status={status}
    disabled={status === "release.checking"} check={() => refresh(n => n + 1)}>
    {available && <>
      <p>{t("release.reloadHint")}</p>
      {blocked && <p>{t("release.busy")}</p>}
      <Button variant="primary" icon="sync" disabled={blocked || status === "release.checking"}
        onClick={() => { if (!captureRunning()) window.location.reload(); }}>{t("release.reload")}</Button>
    </>}
  </VersionDialog>;
}

export default function VersionCenter({ blocked, ...visibility }: CenterProps) {
  const capturing = useSyncExternalStore(subscribeCaptures, captureRunning);
  const Center = isDesktop() ? DesktopVersion : WebVersion;
  return <Center {...visibility} blocked={blocked || capturing}/>;
}
