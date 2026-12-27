import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "./ui/Button";
import { localWords, t, getLang } from "./i18n";
import { Icon } from "./ui/Icon";
import words from "./header/words.json";
import { topicSearch } from "./ui/topicSearch";
import { authorizeRecording, clearRecording, deviceBase } from "./deviceAccess";
import "./device-center.css";
import {downloadRecording} from "./recordingDownload";
import {isDesktop,saveRecording} from "./tauri-bridge";
import CameraPolicies from "./CameraPolicies";
import RecordingTasks from "./RecordingTasks";
import {validLimits,validService,type ServicePolicy} from "./recorderPresets";
import recorderWords from "./header/recorderWords.json";
import {policyError,selectedPolicies,type Policies,type Estimate} from "./cameraPolicy";
import cameraWords from "./header/cameraWords.json";
import { recordingBudget, type RecorderStats, type RecorderTopic } from "./recorderBudget";

type Props = {onBusyChange:(busy:boolean)=>void; open:(url:string)=>void; live:(url:string)=>void};
type Device = RecorderStats & {device:string;source:string;active:boolean;event:boolean;control:boolean;live?:string;
  bytes:number;messages:number;free:number;capacity?:number;ramFree?:number;rate:number;dropped:number;load:number;age:number|null;
  paused?:boolean;recordingSeconds?:number;segments?:number;queuedPeak?:number;queueLimit?:number;
  keepSegments?:number;removedSegments?:number;protectedSegments?:number;interruptedAtStartup?:number;
  servicePolicy?:ServicePolicy; supportsCameraRetune?:boolean;
  removedArchives?:number; protectedArchives?:number; storageRate?:number|null;
  supportsTasks?:boolean; reservePaused?:boolean;
  archived?:number; archivePending?:number; archiveFailed?:number; archiveError?:string;
  minFree?:number; writeRate?:number|null; encoderQueued?:number; encoderWaits?:number;
  selectedTopics?:string[]; eventTopics?:string[]; topics:RecorderTopic[];cameraCodecs?:string[];encoders?:string[];cameraPolicies?:Policies;estimatedRate?:number|null};
type Row = {id:string;bytes:string;event:string};
const mib=(n:number)=>(n/1048576).toFixed(1)+" MiB";
const key="traxis.devices";
function saved():string[]{
  try {const v=JSON.parse(localStorage.getItem(key)||"[]");return Array.isArray(v)?v.filter(s=>typeof s==="string"):[];}
  catch{return [];}
}
// "age" measures the last message. Newer agents report actual running time
// across reconnects and pauses. Fall back to the local start for older agents.
function Elapsed({start,pausedAt}:{start:number;pausedAt?:number}) {
  const [now,tick]=useState(Date.now);
  useEffect(()=>{
    if(pausedAt!=null)return;
    tick(Date.now());
    const id=window.setInterval(()=>tick(Date.now()),1000);
    return ()=>clearInterval(id);
  },[pausedAt]);
  const elapsed=Math.max(0, Math.floor(pausedAt??(now-start)/1000));
  const pair=(n:number)=>String(n).padStart(2,"0");
  return <time>{pair(Math.floor(elapsed/60))}:{pair(elapsed%60)}</time>;
}

export default function DeviceCenter({onBusyChange,open,live}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [history,showHistory]=useState(false);
  const [started,markStart]=useState<number>();
  const l=localWords(words[getLang()]);
  function show(recent:boolean) {
    showHistory(recent);setView(false);
    dialog.current?.showModal();
  }
  const [devices,setDevices]=useState(saved);
  const [base,setBase]=useState(devices[0]||"http://127.0.0.1:9121");
  const [token,setToken]=useState("");
  const [session,setSession]=useState<{url:string;token:string}>();
  const [status,setStatus]=useState<Device>();
  const [rows,setRows]=useState<Row[]>([]);
  const [selected,setSelected]=useState<string[]>([]);
  const [view,setView]=useState(false);
  const [policies,setPolicies]=useState<Policies>({});
  const [estimate,setEstimate]=useState<Estimate>();
  const [controlError,setControlError]=useState("");
  const [draftCameras,setDraftCameras]=useState<Policies>();
  const [policyId,setPolicyId]=useState<string>();
  const effective=selectedPolicies(draftCameras??policies,draftCameras?status?.selectedTopics??[]:selected);
  function cancelCameras(){
    setDraftCameras(undefined);setEstimate(undefined);setControlError("");
  }
  function editPolicies(next:Policies){
    setPolicies(next);setEstimate(undefined);setControlError("");
  }
  const [quick,setQuick]=useState("");
  const [duration,setDuration]=useState(600);
  const [size,setSize]=useState(4096);
  const [reserve,setReserve]=useState(0);
  const [editTopics,setEditTopics]=useState<string[]>();
  const [error,setError]=useState(false);
  const [pending,setPending]=useState(false);
  const [revision,refresh]=useState(0);
  const [progress,setProgress]=useState<number>();
  const transfer=useRef<AbortController|null>(null);
  const close=()=>dialog.current?.close();
  function disconnect(){
    cancelCameras();setPolicyId(undefined);editPolicies({});setView(false);setReserve(0);setEditTopics(undefined);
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
        if(s.servicePolicy!==undefined&&!validService(s.servicePolicy))throw Error();
        if(!s.active||s.event||s.paused){
          setEditTopics(undefined);
          setDraftCameras(undefined);
        }
        if(!s.active)markStart(undefined);
        else if(Number.isFinite(s.recordingSeconds))markStart(Date.now()-1000*s.recordingSeconds);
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
      cancelCameras();setPolicyId(undefined);editPolicies({});setView(false);setReserve(0);setEditTopics(undefined);
      clearRecording();
      setSession({url,token:token.trim()});
      const list=[url,...devices.filter(d=>d!==url)].slice(0,16);
      setDevices(list);localStorage.setItem(key,JSON.stringify(list));
    }catch{setError(true);}
  }
  async function control(action:string){
    if(!session||pending)return;
    setPending(true);setControlError("");
    try{
      const r=await fetch(session.url+"/v1/control",{method:"POST",redirect:"error",
        headers:{Authorization:"Bearer "+session.token,"Content-Type":"application/json"},
        body:JSON.stringify({action,
          ...(action==="start"?{duration,size:size*1048576}:{}),
          ...(action==="trigger"&&!active?{topics:selected}:{}),
          ...(action==="retune"?{topics:editTopics??scope,...(draftCameras?{cameras:effective}:{})}:{}),
          ...(["start","estimate","retune"].includes(action)?{policyId:policyId??status?.servicePolicy?.id}:{}),
          ...((action==="start"||action==="estimate")&&status?.supportsTasks?{reserve:active?floor:reserve*1048576}:{}),
          ...(action==="start"||action==="estimate"?{topics:scope,cameras:effective}:{})})});
      if(!r.ok){
        const reason=await r.json().catch(()=>null);
        setControlError(reason?.error||t("device.failed"));return;
      }
      if(action==="estimate"){
        const data=await r.json();
        if(!data.estimate)throw Error();
        setEstimate(data.estimate);return;
      }
      if(action==="start")markStart(Date.now());
      if(action==="retune"){
        setSelected(editTopics??scope);
        if(draftCameras){editPolicies(effective);cancelCameras();}
        setEditTopics(undefined);
      }
      if(action==="stop"){markStart(undefined);cancelCameras();}
      refresh(n=>n+1);
    }catch{setError(true);}finally{setPending(false);}
  }
  async function download(url:string,name:string){
    if(!session)return;
    const ctl=new AbortController();
    transfer.current=ctl;setPending(true);setControlError("");setProgress(0);
    try {
      const picker=(window as Window&{showSaveFilePicker?:(o:{suggestedName:string})=>Promise<FileSystemFileHandle>}).showSaveFilePicker;
      const handle=!isDesktop()&&picker?await picker.call(window,{suggestedName:name}):undefined;
      await downloadRecording(offset=>fetch(url+"/download",{
        headers:{Authorization:"Bearer "+session.token,...(offset!=null?{Range:"bytes="+offset+"-"}:{})},
        signal:ctl.signal,redirect:"error",
      }),async size=>{
        if(isDesktop())return saveRecording(name,size);
        if(handle){
          const writer=await handle.createWritable();
          return {write:chunk=>writer.write(chunk),finish:ok=>ok?writer.close():writer.abort()};
        }
        if(size>128*1048576)throw Error("size");
        const parts:BlobPart[]=[];
        return {
          async write(chunk){parts.push(chunk);},
          async finish(ok){
            if(!ok)return;
            const a=document.createElement("a");
            a.href=URL.createObjectURL(new Blob(parts));a.download=name;a.click();
            setTimeout(()=>URL.revokeObjectURL(a.href),10000);
          },
        };
      },ctl.signal,(done,size)=>setProgress(Math.floor(100*done/size)));
    }catch(e){
      if(!ctl.signal.aborted&&(e as Error).name!=="AbortError")
        setControlError((e as Error).message==="size"?cw.largeFile:cw.failedFile);
    }finally{setProgress(undefined);setPending(false);transfer.current=null;}
  }
  const d=status;
  const cw=localWords(cameraWords[getLang()]);
  const rw=localWords(recorderWords[getLang()]);
  const active=!!(d?.active||d?.event);
  const paused=!!(d?.active&&d.paused);
  const timer=started!=null&&<Elapsed start={started} pausedAt={paused?d?.recordingSeconds:undefined}/>;
  const scope=d?.active?d.selectedTopics??[]:d?.event?d.eventTopics??[]:selected;
  const floor=Math.max(d?.minFree??0,!active&&d?.supportsTasks?reserve*1048576:0);
  const budget=d && recordingBudget(d.topics,scope,Math.max(0,d.free-floor),d,active,floor);
  const checks=editTopics??scope;
  const invalidLimits=!validLimits(duration,size,reserve);
  const search=topicSearch(quick);
  const locked=pending||!d?.control||error;
  const busy=!!(pending||d?.active||d?.event);
  useLayoutEffect(()=>onBusyChange(busy),[busy,onBusyChange]);
  const preview=session&&new URL(session.url).hostname==="127.0.0.1"&&d?.live&&/^127\.0\.0\.1:\d{1,5}$/.test(d.live);
  const topics=d?.topics.filter(v=>search.matches(v.name))??[];
  const invalid=active&&!draftCameras?null:policyError(effective,d?.topics??[],d?.cameraCodecs??[],d?.encoders??[]);
  const configured=Object.keys(effective).length>0;
  const service=d?.servicePolicy;
  const mismatch=!!policyId&&service?.id!==policyId;
  const predicted=active?d?.storageRate??d?.writeRate??d?.estimatedRate:configured?
    estimate?.storageRate??estimate?.rate:(budget?.rate??0)*(service?.archive?2:1);
  const remaining=active||!configured?budget?.remaining:estimate?.remainingSeconds;
  const state=error?l.statusUnknown:paused?cw.paused:active?t("device.active"):d?t("device.idle"):t("device.offline");
  return <>
    <div className="xv-device-entry" data-recording={active&&!paused&&!error} role="group" aria-label={t("device.title")}>
      <Button id="xv-device-open" variant="ghost" aria-label={t("device.title")} title={t("device.title")+" · "+state}
        aria-haspopup="dialog" onClick={()=>show(false)}>
        {active && !error ? <>{paused?<Icon name="pause"/>:<i/>}<span className="xv-record-full">{state}</span>
          <span className="xv-record-compact">{paused?cw.paused:l.recordingShort}</span>{timer}</>
          : <><Icon name={error?"warning":"record-device"} size={18}/>{l.device}</>}
      </Button>
      <Button id="xv-device-history" variant="ghost" aria-label={l.history} title={l.history} aria-haspopup="dialog"
        onClick={()=>show(true)} icon="history"/>
    </div>
    {createPortal(<dialog ref={dialog} className="xv-device" aria-labelledby="xv-device-title">
      <div className="xv-device-head">
        <h2 id="xv-device-title"><Icon name="record-device" size={19}/>{t("device.title")}</h2>
        <Button variant="ghost" aria-pressed={!history&&!view} onClick={()=>{showHistory(false);setView(false);}}>
          {active?l.monitor:l.configure}
        </Button>
        <Button variant="ghost" aria-pressed={!history&&view} onClick={()=>{showHistory(false);setView(true);}}>{cw.cameras}</Button>
        <Button variant="ghost" aria-pressed={history} onClick={()=>showHistory(true)}>{l.history}</Button>
        <Button variant="ghost" icon={active?"minus":"close"} onClick={close} aria-label={t("device.close")}/>
      </div>
      <div className="xv-device-main">
        <aside>
          <h3><span>{d?.device||t("device.agent")}</span> · {state}</h3>
          {d && <small>{d.source}</small>}
          <label>{t("device.url")}
            <input list="xv-devices" className="xv-input" value={base} disabled={pending||active}
              onChange={e=>{disconnect();setBase(e.target.value);}}/>
          </label>
          <datalist id="xv-devices">{devices.map(v=><option key={v} value={v}/>)}</datalist>
          <input type="password" className="xv-input" value={token} autoComplete="off" disabled={pending}
            aria-label={t("device.token")} placeholder={t("device.token")} onChange={e=>setToken(e.target.value)}/>
          <div className="xv-device-line">
            <Button variant="primary" icon="link" disabled={pending||active||!token.trim()} onClick={connect}>{t("app.connect")}</Button>
            {session&&<Button disabled={pending||(active&&!error)} onClick={disconnect}>{t("app.disconnect")}</Button>}
          </div>
          <div className="xv-device-storage">
            <span>{t("device.disk")}<b>{d?mib(d.free):"—"}</b></span>
            {!!d?.capacity && <progress max={d.capacity} value={d.free} aria-label={t("device.disk")}/>}
            <span>{t("device.memory")}<b>{d?.ramFree!=null?mib(d.ramFree):"—"}</b></span>
          </div>
          <div className="xv-device-storage" data-testid="device-budget">
            <span>{cw.rate}<b>{budget?.rate?mib(budget.rate)+"/s":"—"}</b></span>
            <span>{cw.written}<b>{d?.writeRate?mib(d.writeRate)+"/s":"—"}</b></span>
            <span>{cw.queued}<b>{d?.encoderQueued!=null?mib(d.encoderQueued)+" / "+(d.encoderWaits??0):"—"}</b></span>
            <span>{service?.archive?rw.includingArchive:cw.disk}<b>{predicted?(predicted*3600/1e9).toFixed(2)+" GB/h":(!active&&configured)?cw.variable:"—"}</b></span>
            <span>{cw.remaining}<b>{remaining!=null?(remaining/3600).toFixed(2)+" h":"—"}</b></span>
            <span>{cw.buffer}<b>{d?.bufferSeconds!=null?d.bufferSeconds.toFixed(2)+" / "+d.preSeconds+" s":"—"}</b></span>
            <span>{cw.capacity}<b>{budget?.seconds!=null?budget.seconds.toFixed(2)+" s":"—"}</b></span>
            {budget?.short && <p data-error="true">{cw.bufferLow}</p>}
            <span>{cw.committed}<b>{d?.committed??"—"}</b></span>
            <span>{cw.snapshots}<b>{d?.snapshots??"—"}</b></span>
            <span>{cw.reordered}<b>{d?.reordered??"—"}</b></span>
            {d?.segments!=null&&<span>{cw.segments}<b>{d.segments}</b></span>}
            {d?.archived!=null&&<span>{rw.archive}<b>{d.archived} / {d.archivePending} / {d.archiveFailed}</b></span>}
            {service?.archive&&<>
              {d?.archiveShared==null?<p data-error="true">{rw.unavailable}</p>:d.archiveShared?<small>{rw.shared}</small>:
                <span>{rw.separate}<b>{d.archiveFree!=null?mib(d.archiveFree):"—"}</b></span>}
              {!!service.keepArchives&&<span>{rw.archiveCount}<b>{d?.removedArchives} / {d?.protectedArchives}</b></span>}
            </>}
            {d?.queuedPeak!=null&&d.queueLimit!=null&&<span>{cw.queuePeak}<b>{mib(d.queuedPeak)} / {mib(d.queueLimit)}</b></span>}
            {!!d?.keepSegments&&<>
              <span>{cw.keepSegments}<b>{d.keepSegments}</b></span>
              <span>{cw.retention}<b>{d.removedSegments} / {d.protectedSegments}</b></span>
            </>}
          </div>
          <label className="xv-device-line">{t("device.duration")}
            <input type="number" className="xv-input" min="1" disabled={pending||active} value={duration} onChange={e=>setDuration(+e.target.value)}/>
          </label>
          <label className="xv-device-line">{t("device.size")}
            <input type="number" className="xv-input" min="1" disabled={pending||active} value={size} onChange={e=>setSize(+e.target.value)}/>
          </label>
          {d?.supportsTasks&&<>
            <label className="xv-device-line">{rw.floor}
              <input type="number" className="xv-input" min="0" disabled={pending||active} value={active?Math.ceil(floor/1048576):reserve}
                onChange={e=>{setReserve(+e.target.value);setEstimate(undefined);}}/>
            </label>
            {!active&&<small>{rw.floorHint}</small>}
          </>}
        </aside>
        <section>
          <p role="status" data-error={error||!!d?.error||!!controlError}>{controlError || d?.error || (error?t("device.failed"):session&&!d?t("device.wait"):t("device.hint"))}</p>
          {!d&&<details><summary>{cw.setup}</summary><p>{cw.guide}</p></details>}
          {d?.reservePaused&&<p role="status">{rw.auto}</p>}
          {d?.archiveError&&<p data-error="true">{d.archiveError}</p>}
          {d?.event&&<p>{cw.eventOnly}</p>}
          {!!d?.interruptedAtStartup&&<p data-error="true">{cw.interrupted} · {d.interruptedAtStartup}</p>}
          {progress!=null&&<div className="xv-device-line">
            <progress max={100} value={progress} aria-label={t("device.download")}/>{progress}%
            <Button onClick={()=>transfer.current?.abort()}>{cw.cancelFile}</Button>
          </div>}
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
          </> : view ? <>
            {d?.supportsCameraRetune&&d.active&&!d.event&&!paused&&!editTopics&&
              <div className="xv-device-line">
                {!draftCameras?<Button disabled={locked||!d.topics.some(t=>t.image?.transcodable&&(!scope.length||scope.includes(t.name)))}
                  onClick={()=>{setDraftCameras(d.cameraPolicies??{});setEstimate(undefined);}}>{rw.cameraTune}</Button>:<>
                  <p>{rw.cameraBoundary}</p>
                  <Button disabled={pending} onClick={cancelCameras}>{t("demo.cancel")}</Button>
                  <Button disabled={locked||!!invalid||mismatch} onClick={()=>void control("retune")}>{rw.rotate}</Button>
                </>}
              </div>}
            <CameraPolicies
            topics={d?.topics.filter(t=>!scope.length||scope.includes(t.name))??[]}
            policies={draftCameras??(d?.active?d.cameraPolicies??{}:active?{}:policies)}
            change={draftCameras?next=>{setDraftCameras(next);setEstimate(undefined);setControlError("");}:editPolicies}
            codecs={d?.cameraCodecs??[]} encoders={d?.encoders??[]}
            disabled={locked||(active&&!draftCameras)} check={()=>void control("estimate")} result={active&&!draftCameras?undefined:estimate} invalid={invalid}
          /></> : <>
            {service&&<details className="xv-device-policy">
              <summary>{rw.service}</summary>
              <p>{rw.serviceHint}</p>
              <div className="xv-device-storage">
                <span>{rw.dynamic}<b>{service.dynamic?rw.yes:rw.no}</b></span>
                <span>{rw.recovery}<b>{service.resumeFree?mib(service.resumeFree):rw.no}</b></span>
                <span>{rw.retention}<b>{service.keepSegments||l.all} / {service.archive?service.keepArchives||l.all:rw.no}</b></span>
                {d?.source==="ros2"&&<>
                  <span>QoS<b>{service.qos} · {service.depth}</b></span>
                  {Object.entries(service.topicQos).map(([name,spec])=><span key={name}>{name}
                    <b>{spec.reliability} · {spec.durability} · {spec.depth}</b></span>)}
                </>}
              </div>
            </details>}
            {mismatch&&<p data-error="true">{rw.mismatch}</p>}
            {d?.supportsTasks&&!active&&<RecordingTasks topics={d.topics} disabled={locked}
              invalid={!!invalid||invalidLimits} current={{source:d.source,servicePolicy:service,selected,cameras:effective,duration,size,reserve}}
              apply={task=>{
                setPolicyId(task.servicePolicy?.id);editPolicies(task.cameras);setSelected(task.selected);
                setDuration(task.duration);setSize(task.size);setReserve(task.reserve);
              }}/>}
            <div className="xv-device-stats">
              <span>{t("device.rate")}<b>{d?mib(d.rate)+"/s":"—"}</b></span>
              <span>{t("device.count")}<b>{d?d.messages+" / "+d.dropped:"—"}</b></span>
              <span>{l.selected}<b>{d?(scope.length||l.all):"—"}</b></span>
            </div>
            <div className="xv-device-line">
              <input className="xv-input" type="search" value={quick} onChange={e=>setQuick(e.target.value)} placeholder={t("device.search")} aria-label={t("device.search")}/>
              {d?.supportsTasks&&d.active&&!d.event&&!paused&&!editTopics&&!draftCameras&&
                <Button disabled={locked} onClick={()=>setEditTopics([...scope])}>{rw.tune}</Button>}
              <Button disabled={!preview||!d?.active||paused||error} icon="video" onClick={()=>{if(d?.live){close();live("ws://"+d.live);}}}>{t("device.preview")}</Button>
            </div>
            {editTopics&&<>
              <p>{rw.editing}</p>
              <div className="xv-device-line">
                <span>{l.selected} · {editTopics.length||l.all}</span>
                <Button disabled={pending} onClick={()=>setEditTopics(undefined)}>{t("demo.cancel")}</Button>
                <Button disabled={locked} onClick={()=>void control("retune")}>{rw.rotate}</Button>
              </div>
            </>}
            <div className="xv-device-list">
              {topics.map(v=>
                <label key={v.name}><input type="checkbox" disabled={locked||(active&&!editTopics)} checked={active&&!editTopics&&!checks.length||checks.includes(v.name)}
                  onChange={e=>{setEstimate(undefined);setControlError("");(editTopics?setEditTopics:setSelected)(e.target.checked?[...checks,v.name]:checks.filter(n=>n!==v.name));}}/>
                  <strong>{v.name}</strong><span>{v.type}
                    {v.image && <small>{v.image.width}×{v.image.height} · {v.image.format}</small>}
                    {active && v.selected!=null && <small>{cw.counts} {v.selected} / {v.filtered??0} / {v.dropped??0}</small>}
                    {active && v.committed!=null && <small>{cw.committed} {v.committed} · {t("device.rate")} {mib(v.rate??0)}/s</small>}
                  </span><b>{v.hz} Hz</b></label>)}
              {!topics.length&&<p>{d?.topics.length?l.noMatch:t("device.empty")}</p>}
            </div>
          </>}
        </section>
      </div>
      <footer className="xv-device-line">
        <span>{active && timer}
          {!active&&configured&&<small>{cw.cameras} · {Object.keys(effective).length}　{cw.loss}</small>}
        </span>
        <Button disabled={locked||!d?.active||paused} icon="frames" onClick={()=>void control("split")}>{t("device.split")}</Button>
        <Button active={d?.event} disabled={locked||!d?.messages||paused} icon="plus" onClick={()=>void control("trigger")}>{t("device.trigger")}</Button>
        <Button disabled={locked||!d?.active||d?.event||d?.paused==null}
          icon={paused?"play":"pause"} onClick={()=>void control(paused?"resume":"pause")}>
          {paused?cw.resume:cw.pause}
        </Button>
        {active ? <Button className="xv-device-stop" disabled={locked} icon="stop" onClick={()=>void control("stop")}>{t("device.stop")}</Button>
          : <Button variant="primary" disabled={locked||!!invalid||invalidLimits||mismatch} onClick={()=>void control("start")}>{t("device.start")}</Button>}
      </footer>
    </dialog>,document.body)}
  </>;
}
