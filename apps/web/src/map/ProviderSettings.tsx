import {createPortal} from "react-dom";
import {useEffect,useRef,useState} from "react";
import {BUNDLED_REGISTRY_URL,DEFAULT_REGISTRY_URL,fetchRegistry,getExt,installFromRegistry,setExtDisabled} from "../extensions/manager";
import {getLang,getLocale,localText,t} from "../i18n";
import {Button} from "../ui/Button";
import type {LatLon} from "./geo";
import {movedView,providerDocs,snapshot,snapshotSettings,snapshotLimits,type Provider} from "./providers";
import words from "./providerWords.json";

const label=(k:keyof typeof words)=>getLang()==="zh"?words[k][0]:localText(words[k][1]);

const launchCommand="node map-bridge.mjs";
interface Props {
  preview?:HTMLElement|null;
  source:unknown; settings:Record<string,unknown>; set:(key:string,value:unknown)=>void;
  provider:Provider; installed:boolean; point?:LatLon; center?:LatLon; zoom:number;
  tk:string; setTk:(value:string)=>void; imagery:boolean; setImagery:(v:boolean)=>void;
}

// Private inputs are scoped to this panel. They never pass through win.settings,
// plugin storage, telemetry, exports or the layout undo history.
export function ProviderSettings({source,settings,set,preview,provider,installed,point,center,zoom,tk,setTk,imagery,setImagery}:Props){
  const name="traxis-map-"+provider;
  const disabled=getExt(name)?.disabled;
  const [secret,setSecret]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [image,show]=useState<{url:string;caption:string}>();
  const request=useRef<AbortController|null>(null);
  const [follow,setFollow]=useState(false);
  const limits=snapshotLimits(settings);
  const [used,count]=useState(0);
  const [ready,setReady]=useState(true);
  const last=useRef<ReturnType<typeof snapshot>|undefined>(undefined);
  const nextTime=useRef(0);
  function stop(){
    request.current?.abort();
    request.current=null;
    setBusy(false);
    setFollow(false);
    last.current=undefined;
  }
  useEffect(()=>{
    const visibility=()=>setReady(!document.hidden);
    visibility();
    document.addEventListener("visibilitychange",visibility);
    return ()=>document.removeEventListener("visibilitychange",visibility);
  },[]);
  useEffect(()=>{
    stop();setSecret("");setError(false);show(undefined);count(0);
    return ()=>request.current?.abort();
  },[source]);
  useEffect(()=>()=>{if(image)URL.revokeObjectURL(image.url);},[image]);
  useEffect(()=>{if(!installed){stop();show(undefined);setSecret("");}},[installed]);
  // Explicit consent is scoped to this panel, provider and source. Only the latest
  // requested viewport is read when the timer expires. Never queue past positions.
  const latest=useRef(()=>{});
  latest.current=()=>{
    if(!installed||provider==="tianditu"||!follow||document.hidden||!center||!point||busy)return;
    if(used>=limits.limit){stop();return;}
    if(performance.now()<nextTime.current)return;
    const data=snapshot(provider,center,zoom);
    if(movedView(last.current,data,limits.distance))void run(center);
  };
  useEffect(()=>{
    if(!follow||!ready||!installed)return;
    const timer=setInterval(()=>latest.current(),500);
    return ()=>clearInterval(timer);
  },[follow,ready,installed]);
  async function run(position=point){
    const controller=new AbortController();
    request.current=controller;
    setBusy(true);setError(false);
    try{
      if(!installed){
        if(disabled){await setExtDisabled(name,false);return;}
        const registry=await fetchRegistry(DEFAULT_REGISTRY_URL);
        const entry=registry.extensions.find(e=>e.name===name);
        if(!entry)throw Error();
        if(!controller.signal.aborted)await installFromRegistry(registry.bundled?BUNDLED_REGISTRY_URL:DEFAULT_REGISTRY_URL,entry);
        return;
      }
      if(provider==="tianditu"||!position)return;
      const data=snapshot(provider,position,zoom);
      if(follow){
        last.current=data;
        nextTime.current=performance.now()+limits.interval*1000;
        count(used+1);
      }
      const result=await fetch("http://127.0.0.1:9136/snapshot",{
        method:"POST",headers:{"Content-Type":"application/json"},redirect:"error",credentials:"omit",cache:"no-store",
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]),
        body:JSON.stringify({...data,key:secret.trim()}),
      });
      if(!result.ok||Number(result.headers.get("Content-Length"))>4*1024*1024)throw Error();
      const blob=await result.blob();
      if(!/^image\/(png|jpeg|webp|gif)$/.test(blob.type)||blob.size>4*1024*1024)throw Error();
      if(!controller.signal.aborted){
        show({url:URL.createObjectURL(blob),caption:data.lat+", "+data.lon+" · z"+data.zoom});
        if(follow&&used+1>=limits.limit)setFollow(false);
      }
    }catch{if(!controller.signal.aborted){setError(true);stop();}}
    finally{if(request.current===controller){setBusy(false);request.current=null;}}
  }
  const td=provider==="tianditu";
  const picture=image&&<figure className="xv-map-snapshot">
    <a href={image.url} target="_blank" rel="noreferrer"><img src={image.url} alt={image.caption}
      onError={()=>{stop();setError(true);show(undefined);}}/></a>
    <figcaption><span>{follow&&label("view")+" · "}{image.caption}</span>
      <Button icon="close" variant="ghost" aria-label={t("device.close")} onClick={()=>{stop();show(undefined);}}/></figcaption>
  </figure>;
  return <section className="xv-map-provider" data-map-provider={provider}>
    <div className="xv-map-heading">
      <a href={providerDocs[provider]} target="_blank" rel="noreferrer">{t("map.keyDocs")}</a>
      <a href={"https://traxis.zeadix.com/"+getLocale()+"/plugins/"} target="_blank" rel="noreferrer">{t("ext.view.registry")}</a>
    </div>
    {installed&&<>
      <label>{td?"tk":provider==="baidu"?"AK":provider==="google"?"Maps Static API key":"Web Service Key"}
        <input className="xv-input" type="password" autoComplete="off" data-map-key="" value={td?tk:secret}
          onChange={e=>{stop();setError(false);show(undefined);if(td)setTk(e.target.value);else setSecret(e.target.value);}} disabled={busy}/>
      </label>
      {td?<label className="xv-settings-row">{t("map.imagery")}<input type="checkbox" checked={imagery}
        onChange={e=>setImagery(e.target.checked)}/></label>:<p>{t("map.bridge")} <code>{launchCommand}</code></p>}
    </>}
    {installed&&!td&&<>
      <label className="xv-settings-row">{label("auto")}
        <input data-map-auto="" type="checkbox" checked={follow} disabled={!follow&&(busy||!center||!point)}
          onChange={e=>{if(e.target.checked){show(undefined);setError(false);count(0);setFollow(true);}else stop();}}/>
      </label>
      {(Object.keys(snapshotSettings) as (keyof typeof snapshotSettings)[]).map(key=>{
        const item=snapshotSettings[key];
        return <label className="xv-settings-row" key={key}>{label(key)}
          <select className="xv-input" value={limits[key]} disabled={busy||follow} data-map-policy={key}
            onChange={e=>{count(0);set(item.key,Number(e.target.value));}}>
            {item.values.map(n=><option key={n} value={n}>{n}{item.unit}</option>)}
          </select>
        </label>;
      })}
      <p>{label("cost")}</p>
      {!!used&&<p role="status">{label("used")} · {used} / {limits.limit}
        {used>=limits.limit&&!busy&&!error&&" · "+label("exhausted")}</p>}
    </>}
    {(!installed||!td)&&<Button disabled={busy||follow||installed&&!point} onClick={()=>void run()} data-map-provider-action="">
      {busy?t("map.loading"):installed?t("map.snapshot"):disabled?t("ext.view.enable"):t("map.install")}
    </Button>}
    {error&&<p role="alert">{installed?t("map.bridgeError"):t("map.packageError")}</p>}
    {picture&&preview?createPortal(picture,preview):picture}
  </section>;
}
