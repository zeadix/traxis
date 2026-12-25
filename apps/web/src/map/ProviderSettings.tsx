import {createPortal} from "react-dom";
import {useEffect,useRef,useState} from "react";
import {BUNDLED_REGISTRY_URL,DEFAULT_REGISTRY_URL,fetchRegistry,getExt,installFromRegistry,setExtDisabled} from "../extensions/manager";
import {getLocale,t} from "../i18n";
import {Button} from "../ui/Button";
import type {LatLon} from "./geo";
import {providerDocs,snapshot,type Provider} from "./providers";

const launchCommand="node map-bridge.mjs";
interface Props {
  preview?:HTMLElement|null;
  provider:Provider; installed:boolean; point?:LatLon; zoom:number;
  tk:string; setTk:(value:string)=>void; imagery:boolean; setImagery:(v:boolean)=>void;
}

// Private inputs are scoped to this panel. They never pass through win.settings,
// plugin storage, telemetry, exports or the layout undo history.
export function ProviderSettings({preview,provider,installed,point,zoom,tk,setTk,imagery,setImagery}:Props){
  const name="traxis-map-"+provider;
  const disabled=getExt(name)?.disabled;
  const [secret,setSecret]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [image,show]=useState<{url:string;caption:string}>();
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  useEffect(()=>()=>{if(image)URL.revokeObjectURL(image.url);},[image]);
  useEffect(()=>{if(!installed){request.current?.abort();show(undefined);setSecret("");}},[installed]);
  async function run(){
    const controller=new AbortController();
    request.current=controller;
    setBusy(true);setError(false);show(undefined);
    try{
      if(!installed){
        if(disabled){await setExtDisabled(name,false);return;}
        const registry=await fetchRegistry(DEFAULT_REGISTRY_URL);
        const entry=registry.extensions.find(e=>e.name===name);
        if(!entry)throw Error();
        if(!controller.signal.aborted)await installFromRegistry(registry.bundled?BUNDLED_REGISTRY_URL:DEFAULT_REGISTRY_URL,entry);
        return;
      }
      if(provider==="tianditu"||!point)return;
      const data=snapshot(provider,point,zoom);
      const result=await fetch("http://127.0.0.1:9136/snapshot",{
        method:"POST",headers:{"Content-Type":"application/json"},redirect:"error",credentials:"omit",cache:"no-store",
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]),
        body:JSON.stringify({...data,key:secret.trim()}),
      });
      if(!result.ok)throw Error();
      const blob=await result.blob();
      if(!/^image\/(png|jpeg|webp|gif)$/.test(blob.type)||blob.size>4*1024*1024)throw Error();
      if(!controller.signal.aborted)show({url:URL.createObjectURL(blob),caption:data.lat+", "+data.lon+" · z"+data.zoom});
    }catch{if(!controller.signal.aborted)setError(true);}
    finally{setBusy(false);}
  }
  const td=provider==="tianditu";
  const picture=image&&<figure className="xv-map-snapshot">
    <a href={image.url} target="_blank" rel="noreferrer"><img src={image.url} alt={image.caption}
      onError={()=>{setError(true);show(undefined);}}/></a>
    <figcaption>{image.caption}<Button icon="close" variant="ghost" aria-label={t("device.close")} onClick={()=>show(undefined)}/></figcaption>
  </figure>;
  return <section className="xv-map-provider" data-map-provider={provider}>
    <div className="xv-map-heading">
      <a href={providerDocs[provider]} target="_blank" rel="noreferrer">{t("map.keyDocs")}</a>
      <a href={"https://traxis.zeadix.com/"+getLocale()+"/plugins/"} target="_blank" rel="noreferrer">{t("ext.view.registry")}</a>
    </div>
    {installed&&<>
      <label>{td?"tk":provider==="baidu"?"AK":provider==="google"?"Maps Static API key":"Web Service Key"}
        <input className="xv-input" type="password" autoComplete="off" data-map-key="" value={td?tk:secret}
          onChange={e=>{setError(false);show(undefined);if(td)setTk(e.target.value);else setSecret(e.target.value);}} disabled={busy}/>
      </label>
      {td?<label className="xv-settings-row">{t("map.imagery")}<input type="checkbox" checked={imagery}
        onChange={e=>setImagery(e.target.checked)}/></label>:<p>{t("map.bridge")} <code>{launchCommand}</code></p>}
    </>}
    {(!installed||!td)&&<Button disabled={busy||installed&&!point} onClick={()=>void run()} data-map-provider-action="">
      {busy?t("map.loading"):installed?t("map.snapshot"):disabled?t("ext.view.enable"):t("map.install")}
    </Button>}
    {error&&<p role="alert">{installed?t("map.bridgeError"):t("map.packageError")}</p>}
    {picture&&preview?createPortal(picture,preview):picture}
  </section>;
}
