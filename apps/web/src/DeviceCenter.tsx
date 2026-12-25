import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "./ui/Button";
import { localWords, t, getLang } from "./i18n";
import { Icon } from "./ui/Icon";
import words from "./header/words.json";
import { topicSearch } from "./ui/topicSearch";
import { authorizeRecording, clearRecording, deviceBase } from "./deviceAccess";
import "./device-center.css";

type Props = {onBusyChange:(busy:boolean)=>void; open:(url:string)=>void; live:(url:string)=>void};
type Device = {device:string;source:string;active:boolean;event:boolean;control:boolean;live?:string;
  bytes:number;messages:number;free:number;capacity?:number;ramFree?:number;rate:number;dropped:number;load:number;age:number|null;
  topics:{name:string;type:string;hz:number}[]};
type Row = {id:string;bytes:string;event:string};
const mib=(n:number)=>(n/1048576).toFixed(1)+" MiB";
const key="traxis.devices";
function saved():string[]{
  try {const v=JSON.parse(localStorage.getItem(key)||"[]");return Array.isArray(v)?v.filter(s=>typeof s==="string"):[];}
  catch{return [];}
}
// The agent's "age" is the last message age, not the recording duration.
// Show a local timer only for recordings started here and acknowledged by the agent.
function Elapsed({start}:{start:number}) {
  const [now,tick]=useState(Date.now);
  useEffect(()=>{
    const id=window.setInterval(()=>tick(Date.now()),1000);
    return ()=>clearInterval(id);
  },[]);
  const elapsed=Math.max(0, Math.floor((now-start)/1000));
  const pair=(n:number)=>String(n).padStart(2,"0");
  return <time>{pair(Math.floor(elapsed/60))}:{pair(elapsed%60)}</time>;
}

export default function DeviceCenter({onBusyChange,open,live}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [history,showHistory]=useState(false);
  const [started,markStart]=useState<number>();
  const l=localWords(words[getLang()]);
  function show(recent:boolean) {
    showHistory(recent);
    dialog.current?.showModal();
  }
  const [devices,setDevices]=useState(saved);
  const [base,setBase]=useState(devices[0]||"http://127.0.0.1:9121");
  const [token,setToken]=useState("");
  const [session,setSession]=useState<{url:string;token:string}>();
  const [status,setStatus]=useState<Device>();
  const [rows,setRows]=useState<Row[]>([]);
  const [selected,setSelected]=useState<string[]>([]);
  const [quick,setQuick]=useState("");
  const [duration,setDuration]=useState(600);
  const [size,setSize]=useState(4096);
  const [error,setError]=useState(false);
  const [pending,setPending]=useState(false);
  const [revision,refresh]=useState(0);
  const transfer=useRef<AbortController|null>(null);
  const close=()=>dialog.current?.close();
  function disconnect(){
    clearRecording();
    markStart(undefined);
    setSession(undefined);setSelected([]);setStatus(undefined);setRows([]);setError(false);setToken("");
    transfer.current?.abort();
  }
  useEffect(()=>{
    if(!session)return;
    const ctl=new AbortController();
    let timer:number;
    const poll=async()=>{
      try{
        const q=async (path:string)=>{
          const r=await fetch(session.url+"/v1/"+path,{headers:{Authorization:"Bearer "+session.token},signal:ctl.signal,redirect:"error"});
          if(!r.ok)throw Error();
          return r.json();
        };
        const [s,h]=await Promise.all([q("status"),q("history")]);
        if(ctl.signal.aborted)return;
        if(!Array.isArray(s.topics)||!Array.isArray(h))throw Error();
        if(h.some(row=>!/^\d{8}T\d{6}Z-[a-f0-9]{12}$/.test(row?.id)))throw Error();
        if(!s.active)markStart(undefined);
        setStatus(s);setRows(h);setError(false);
      }catch{if(!ctl.signal.aborted)setError(true);}
      if(!ctl.signal.aborted)timer=window.setTimeout(poll,2000);
    };
    void poll();
    return ()=>{ctl.abort();clearTimeout(timer);};
  },[session,revision]);
  useEffect(()=>()=>transfer.current?.abort(),[]);
  function connect(){
    try{
      const url=deviceBase(base.trim());
      setError(false);setStatus(undefined);setRows([]);setSelected([]);markStart(undefined);
      clearRecording();
      setSession({url,token:token.trim()});
      const list=[url,...devices.filter(d=>d!==url)].slice(0,16);
      setDevices(list);localStorage.setItem(key,JSON.stringify(list));
    }catch{setError(true);}
  }
  async function control(action:string){
    if(!session||pending)return;
    setPending(true);
    try{
      const r=await fetch(session.url+"/v1/control",{method:"POST",redirect:"error",
        headers:{Authorization:"Bearer "+session.token,"Content-Type":"application/json"},
        body:JSON.stringify({action,topics:selected,duration,size:size*1048576})});
      if(!r.ok)throw Error();
      if(action==="start")markStart(Date.now());
      if(action==="stop")markStart(undefined);
      refresh(n=>n+1);
    }catch{setError(true);}finally{setPending(false);}
  }
  async function download(url:string,name:string){
    if(!session)return;
    const ctl=new AbortController();
    transfer.current=ctl;setPending(true);
    try {
      const picker=(window as Window&{showSaveFilePicker?:(o:{suggestedName:string})=>Promise<FileSystemFileHandle>}).showSaveFilePicker;
      const handle=picker?await picker.call(window,{suggestedName:name}):undefined;
      const resp=await fetch(url+"/download",{headers:{Authorization:"Bearer "+session.token},signal:ctl.signal,redirect:"error"});
      if(!resp.ok||!resp.body)throw Error();
      if(handle){await resp.body.pipeTo(await handle.createWritable(),{signal:ctl.signal});}
      else{
        if(!resp.headers.get("content-length")||Number(resp.headers.get("content-length"))>128*1048576){await resp.body.cancel();throw Error("size");}
        const a=document.createElement("a");
        a.href=URL.createObjectURL(await resp.blob());a.download=name;a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),10000);
      }
    }catch(e){if(!ctl.signal.aborted&&(e as Error).name!=="AbortError")setError(true);}
    finally{setPending(false);transfer.current=null;}
  }
  const d=status;
  const search=topicSearch(quick);
  const locked=pending||!d?.control||error;
  const busy=!!(pending||d?.active||d?.event);
  useLayoutEffect(()=>onBusyChange(busy),[busy,onBusyChange]);
  const preview=session&&new URL(session.url).hostname==="127.0.0.1"&&d?.live&&/^127\.0\.0\.1:\d{1,5}$/.test(d.live);
  const active=!!(d?.active||d?.event);
  const topics=d?.topics.filter(v=>search.matches(v.name))??[];
  const state=error?l.statusUnknown:active?t("device.active"):d?t("device.idle"):t("device.offline");
  return <>
    <div className="xv-device-entry" data-recording={active&&!error} role="group" aria-label={t("device.title")}>
      <Button id="xv-device-open" variant="ghost" aria-label={t("device.title")} title={t("device.title")+" · "+state}
        aria-haspopup="dialog" onClick={()=>show(false)}>
        {active && !error ? <><i/><span className="xv-record-full">{t("device.active")}</span>
          <span className="xv-record-compact">{l.recordingShort}</span>{started && <Elapsed start={started}/>}</>
          : <><Icon name={error?"warning":"record-device"} size={18}/>{l.device}</>}
      </Button>
      <Button id="xv-device-history" variant="ghost" aria-label={l.history} title={l.history} aria-haspopup="dialog"
        onClick={()=>show(true)} icon="history"/>
    </div>
    {createPortal(<dialog ref={dialog} className="xv-device" aria-labelledby="xv-device-title">
      <div className="xv-device-head">
        <h2 id="xv-device-title"><Icon name="record-device" size={19}/>{t("device.title")}</h2>
        <Button variant="ghost" aria-pressed={!history} onClick={()=>showHistory(false)}>
          {active?l.monitor:l.configure}
        </Button>
        <Button variant="ghost" aria-pressed={history} onClick={()=>showHistory(true)}>{l.history}</Button>
        <Button variant="ghost" icon={active?"minus":"close"} onClick={close} aria-label={t("device.close")}/>
      </div>
      <div className="xv-device-main">
        <aside>
          <h3><span>{d?.device||t("device.agent")}</span> · {state}</h3>
          {d && <small>{d.source}</small>}
          <label>{t("device.url")}
            <input list="xv-devices" className="xv-input" value={base} disabled={pending}
              onChange={e=>{disconnect();setBase(e.target.value);}}/>
          </label>
          <datalist id="xv-devices">{devices.map(v=><option key={v} value={v}/>)}</datalist>
          <input type="password" className="xv-input" value={token} autoComplete="off" disabled={pending}
            aria-label={t("device.token")} placeholder={t("device.token")} onChange={e=>setToken(e.target.value)}/>
          <div className="xv-device-line">
            <Button variant="primary" icon="link" disabled={pending||!token.trim()} onClick={connect}>{t("app.connect")}</Button>
            {session&&<Button disabled={pending} onClick={disconnect}>{t("app.disconnect")}</Button>}
          </div>
          <div className="xv-device-storage">
            <span>{t("device.disk")}<b>{d?mib(d.free):"—"}</b></span>
            {!!d?.capacity && <progress max={d.capacity} value={d.free} aria-label={t("device.disk")}/>}
            <span>{t("device.memory")}<b>{d?.ramFree!=null?mib(d.ramFree):"—"}</b></span>
          </div>
          <label className="xv-device-line">{t("device.duration")}
            <input type="number" className="xv-input" min="1" disabled={pending||active} value={duration} onChange={e=>setDuration(+e.target.value)}/>
          </label>
          <label className="xv-device-line">{t("device.size")}
            <input type="number" className="xv-input" min="1" disabled={pending||active} value={size} onChange={e=>setSize(+e.target.value)}/>
          </label>
        </aside>
        <section>
          <p role="status" data-error={error}>{error?t("device.failed"):session&&!d?t("device.wait"):t("device.hint")}</p>
          {history ? <>
            <h3>{t("device.history")} · {rows.length}</h3>
            {!rows.length&&<p>{session?t("device.none"):l.settingsLink}</p>}
            {rows.map(row=>{
              const url=session?.url+"/v1/files/"+row.id;
              return <div key={row.id} className="xv-device-line xv-device-record">
                <span>{row.id} {row.event}</span><b>{mib(+row.bytes)}</b>
                <Button disabled={pending||error} onClick={()=>{if(session){authorizeRecording(url,session.token);close();open(url);}}}>{t("app.open")}</Button>
                <Button disabled={pending||error} icon="download" onClick={()=>void download(url,row.id+".xvp")}>{t("device.download")}</Button>
              </div>;
            })}
          </> : <>
            <div className="xv-device-stats">
              <span>{t("device.rate")}<b>{d?mib(d.rate)+"/s":"—"}</b></span>
              <span>{t("device.count")}<b>{d?d.messages+" / "+d.dropped:"—"}</b></span>
              <span>{l.selected}<b>{d?(selected.length||l.all):"—"}</b></span>
            </div>
            <div className="xv-device-line">
              <input className="xv-input" type="search" value={quick} onChange={e=>setQuick(e.target.value)} placeholder={t("device.search")} aria-label={t("device.search")}/>
              <Button disabled={!preview||!d?.active||error} icon="video" onClick={()=>{if(d?.live){close();live("ws://"+d.live);}}}>{t("device.preview")}</Button>
            </div>
            <div className="xv-device-list">
              {topics.map(v=>
                <label key={v.name}><input type="checkbox" disabled={locked||d?.active} checked={selected.includes(v.name)}
                  onChange={e=>setSelected(e.target.checked?[...selected,v.name]:selected.filter(n=>n!==v.name))}/>
                  <strong>{v.name}</strong><span>{v.type}</span><b>{v.hz} Hz</b></label>)}
              {!topics.length&&<p>{d?.topics.length?l.noMatch:t("device.empty")}</p>}
            </div>
          </>}
        </section>
      </div>
      <footer className="xv-device-line">
        <span>{active && started && <Elapsed start={started}/>}</span>
        <Button disabled={locked||!d?.active} icon="frames" onClick={()=>void control("split")}>{t("device.split")}</Button>
        <Button active={d?.event} disabled={locked||!d?.messages} icon="plus" onClick={()=>void control("trigger")}>{t("device.trigger")}</Button>
        {active ? <Button className="xv-device-stop" disabled={locked} icon="stop" onClick={()=>void control("stop")}>{t("device.stop")}</Button>
          : <Button variant="primary" disabled={locked||duration<1||size<1} onClick={()=>void control("start")}>{t("device.start")}</Button>}
      </footer>
    </dialog>,document.body)}
  </>;
}
