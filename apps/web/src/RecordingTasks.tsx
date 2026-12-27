import {useState} from "react";
import {getLang,localWords,t} from "./i18n";
import words from "./header/recorderWords.json";
import {Button} from "./ui/Button";
import type {RecorderTopic} from "./recorderBudget";
import {matchingPreset,presetKey,savedPresets,validService,type RecorderPreset} from "./recorderPresets";

type Props={
  current:Omit<RecorderPreset,"name"|"types">;
  topics:RecorderTopic[];
  disabled:boolean;
  invalid:boolean;
  apply:(task:RecorderPreset)=>void;
};

export default function RecordingTasks({current,topics,disabled,invalid,apply}:Props) {
  const labels=localWords(words[getLang()]);
  const [tasks,setTasks]=useState(savedPresets);
  const [draft,setDraft]=useState("");
  const [choice,choose]=useState("");
  const [message,notify]=useState<"saved"|"failed"|"source"|"mismatch">();
  const picked=tasks.find(p=>p.name===choice);
  const name=draft.trim();
  function store(next:RecorderPreset[]){
    try{
      localStorage.setItem(presetKey,JSON.stringify(next));
      setTasks(next);
      notify("saved");
      return true;
    }catch{notify("failed");return false;}
  }
  function save(){
    const required=new Set([...current.selected,...Object.keys(current.cameras)]);
    const types=Object.fromEntries(topics.filter(t=>required.has(t.name)).map(t=>[t.name,t.type]));
    const next={...current,name,types};
    if(current.servicePolicy&&!validService(current.servicePolicy)){notify("failed");return;}
    if(!matchingPreset(next,current.source,topics)){notify("source");return;}
    // Device URLs and tokens are deliberately absent from the task.
    if(store([next,...tasks])){
      choose(name);
      setDraft("");
    }
  }
  function load(){
    if(!picked)return;
    if(picked.servicePolicy&&picked.servicePolicy.id!==current.servicePolicy?.id){notify("mismatch");return;}
    if(!matchingPreset(picked,current.source,topics)){notify("source");return;}
    notify(undefined);
    apply(picked);
  }
  return <details className="xv-record-tasks">
    <summary>{labels.task} · {tasks.length}</summary>
    <div className="xv-device-line">
      <select className="xv-select" aria-label={labels.task} value={choice} disabled={disabled||!tasks.length}
        onChange={e=>{choose(e.target.value);notify(undefined);}}>
        <option value="" disabled>{labels.task}</option>
        {tasks.map(p=><option key={p.name} value={p.name}>{p.name}</option>)}
      </select>
      <Button disabled={disabled||!picked} onClick={load}>{t("app.load")}</Button>
      <Button disabled={disabled||!picked} onClick={()=>{
        if(window.confirm(t("library.deleteConfirm")+" · "+choice)&&store(tasks.filter(p=>p!==picked))){
          choose("");notify(undefined);
        }
      }}>{t("ext.view.remove")}</Button>
    </div>
    <div className="xv-device-line">
      <input className="xv-input" value={draft} maxLength={80} disabled={disabled}
        placeholder={labels.taskName} aria-label={labels.taskName} onChange={e=>{setDraft(e.target.value);notify(undefined);}}/>
      <Button disabled={disabled||invalid||!name||tasks.length>=64||tasks.some(p=>p.name===name)}
        onClick={save}>{t("demo.save")}</Button>
    </div>
    {message&&<p role="status" data-error={message!=="saved"}>{labels[message]}</p>}
  </details>;
}
