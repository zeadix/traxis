import {useEffect,useRef,useState,type ReactElement} from "react";
import {Button} from "../ui/Button";
import {t} from "../i18n";
import {word,type Sample} from "./catalog";
import {sampleInfo,sampleState,saveSample,deleteSample,type State} from "./offline";

type Props={sample:Sample;offline:boolean;children:(disabled:boolean)=>ReactElement};
export function OfflineCard({sample,offline,children}:Props){
  const info=sampleInfo(sample);
  const [state,report]=useState<State>();
  const [pending,setPending]=useState(false);
  const [bytes,update]=useState<number>();
  const [error,fail]=useState(false);
  const [remove,confirm]=useState(false);
  const job=useRef<AbortController|null>(null);
  useEffect(()=>{
    let active=true;
    if(info)void sampleState(sample).then(value=>{if(active)report(value);});
    return ()=>{active=false;job.current?.abort();};
  },[sample.id,sample.url,sample.revision]);
  if(!info)return children(offline);
  const hasCopy=state==="ready"||state==="damaged";
  const stale=hasCopy&&!info.canSave;
  if(!info.canSave&&!hasCopy)return children(offline);
  async function run(operation:"save"|"verify"|"remove"){
    if(pending)return;
    const controller=new AbortController();
    job.current=controller;
    setPending(true);confirm(false);fail(false);
    try{
      if(operation==="remove"){
        await deleteSample(sample);
        report("absent");
      }else if(operation==="save"){
        let done=0;
        update(0);
        report(await saveSample(sample,controller.signal,n=>update(done+=n)));
      }else report(await sampleState(sample,true));
    }catch{if(!controller.signal.aborted)fail(true);}
    finally{setPending(false);update(undefined);job.current=null;}
  }
  const size=info.bytes>1048576?(info.bytes/1048576).toFixed(1)+" MiB":Math.ceil(info.bytes/1024)+" KiB";
  const bad=stale||state==="damaged";
  const caption=error?word("sampleError"):stale?word("sampleStale"):!state||pending?bytes!=null?
    Math.floor(bytes*100/info.bytes)+"%":t("samples.loading"):word(state);
  return <div className="xv-cloud-card" data-offline-card={sample.id} data-offline-state={state}>
    {children(pending||!state||bad||(offline&&state!=="ready"))}
    <div className="xv-sample-download">
      <small role="status" title={sample.name+" · "+info.revision+" · "+size}>{caption} · {size}</small>
      {bytes!=null?<Button variant="ghost" icon="stop" size="sm" aria-label={t("settings.cancel")}
        onClick={()=>job.current?.abort()}/>:remove?<>
        <Button size="sm" data-remove-sample="" disabled={pending} onClick={()=>void run("remove")}>{word("eraseCopy")}</Button>
        <Button size="sm" variant="ghost" icon="close" aria-label={t("settings.cancel")} onClick={()=>confirm(false)}/>
      </>:<>
        {state==="ready"&&!stale?<Button data-verify-sample="" variant="ghost" size="sm" icon="check"
          disabled={pending} title={word("checkCopy")} aria-label={word("checkCopy")} onClick={()=>void run("verify")}/>:
        <Button data-save-sample="" variant="ghost" icon="download" size="sm"
          disabled={pending||offline||!state||state==="blocked"||stale} title={word("saveCopy")}
          aria-label={word("saveCopy")+" · "+sample.name} onClick={()=>void run("save")}/>}
        {hasCopy&&<Button size="sm" variant="ghost" icon="trash" title={word("eraseCopy")}
          aria-label={word("eraseCopy")+" · "+sample.name} disabled={pending} onClick={()=>confirm(true)}/>}
      </>}
    </div>
  </div>;
}
