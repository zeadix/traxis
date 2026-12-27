import {useEffect, useMemo, useRef, useState} from "react";
import {listModelPacks, installModelPack} from "../extensions/modelPacks";
import {Button} from "../ui/Button";
import {Icon} from "../ui/Icon";
import {topicResults} from "../ui/topicSearch";
import {forgetLocal,importLocal,restoreLocal} from "./assets";
import {savedLocalIds,saveLocalFile} from "./localStore";
import {label, nameOf, type Label} from "./controlText";
import {ModelPreview} from "./ModelPreview";
import {modelMessage} from "./modelText";
import type {ModelSpec, ModelBinding} from "./types";

const keyOf=(spec:ModelSpec)=>JSON.stringify([spec.pack || spec.shape,spec.id]);
const versionKey=(spec:ModelSpec)=>JSON.stringify([spec.pack,spec.version,spec.id]);
const filters=["all","favorites","recent","car","robot","arm","air","marine","sensor","environment"] as const;
type Filter=typeof filters[number];
const category=(id:Filter):Label=>id==="robot"?"robotCategory":id;
const recentKey="traxis.models.recent";
const favKey="traxis.models.favorites";

function readList(key:string):string[] {
  try {
    const items=JSON.parse(localStorage.getItem(key) ?? "[]");
    if(Array.isArray(items))return items.filter(item=>typeof item==="string").slice(0,128);
  } catch { /* Storage can be disabled in an embedded webview. */ }
  return [];
}

function storeList(key:string,values:string[]) {
  // Store identifiers only, including the digest for a local mesh. Never persist its file name.
  try {localStorage.setItem(key,JSON.stringify(values));} catch { /* Optional preference. */ }
}

export function rememberModel(spec:ModelSpec) {
  const id=keyOf(spec);
  storeList(recentKey,[id,...readList(recentKey).filter(item=>item!==id)].slice(0,12));
}

export function matches(spec:ModelSpec,b:ModelBinding) {
  return spec.id===b.model && spec.pack===b.pack && (!b.version || b.version===spec.version);
}

function ModelGrid({options,selected,choose,installed}:{
  options:ModelSpec[]; selected:ModelBinding; choose:(spec:ModelSpec)=>void; installed:ModelSpec[];
}) {
  const [search,setSearch]=useState("");
  const [filter,setFilter]=useState<Filter>("all");
  const [favorites,setFavorites]=useState(()=>readList(favKey));
  const recent=useMemo(()=>filter==="recent"?readList(recentKey):[],[filter,selected]);
  function favorite(spec:ModelSpec) {
    const id=keyOf(spec);
    const next=favorites.includes(id) ? favorites.filter(k=>k!==id) : [id,...favorites].slice(0,128);
    setFavorites(next);
    storeList(favKey,next);
  }
  const filtered=options.filter(spec=> filter==="all" || (filter==="favorites" ? favorites.includes(keyOf(spec)) :
    filter==="recent" ? recent.includes(keyOf(spec)) : filter===spec.category));
  const versions=new Map<string,number>();
  for(const spec of options) versions.set(spec.id,(versions.get(spec.id)??0)+1);
  if(filter==="recent")filtered.sort((a,b)=>recent.indexOf(keyOf(a))-recent.indexOf(keyOf(b)));
  const cards=topicResults(filtered.map(spec=>{
    const group=filters.find(key=>key===spec.category);
    return {
      value:versionKey(spec),spec,label:nameOf(spec)+((versions.get(spec.id)??0)>1 && spec.version?" · "+spec.version:""),
      alias:[spec.name,spec.zh,spec.id,spec.shape,spec.category,group?label(category(group)):"",spec.pack].join(" "),
    };
  }),search,true);
  return <>
    <div className="xv-model-search">
      <label>
        <Icon name="search" size={14}/>
        <input data-model-search="" type="search" aria-label={label("search")}
          placeholder={label("search")} value={search} onChange={e=>setSearch(e.target.value)}/>
      </label>
      <select className="xv-select" aria-label={label("filter")} value={filter} data-model-filter=""
        onChange={e=>setFilter(e.target.value as Filter)}>
        {filters.map(key=><option value={key} key={key}>{label(category(key))}</option>)}
      </select>
    </div>
    <div className="xv-model-grid" role="group" aria-label={label("select")}>
      {!cards.length && <small role="status">{label("empty")}</small>}
      {cards.map(({spec,label:title,value})=>{
        const active=matches(spec,selected);
        const liked=favorites.includes(keyOf(spec));
        const like=label(liked?"unsave":"save")+" · "+title;
        const download=spec.pack&&!installed.some(m=>versionKey(m)===value);
        return <div key={value} data-picked={active}>
          <Button className="xv-model-card" variant="ghost" aria-label={title} aria-pressed={active}
            title={title} data-model-card={spec.id} data-model-version={spec.version} onClick={()=>choose(spec)}>
            <ModelPreview spec={spec} small/>
            <span>{download && <Icon name="download" size={12}/>}{title}</span>
            {active && <Icon name="check" size={13} className="xv-model-picked"/>}
          </Button>
          <Button size="sm" variant="ghost" active={liked} aria-pressed={liked} aria-label={like} title={like}
            data-model-favorite={spec.id} onClick={()=>favorite(spec)}>
            <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16"
              fill={liked?"currentColor":"none"} stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
              <path d="M8 1.5 10 6l4.8.4-3.6 3.2 1 4.8L8 12l-4.2 2.4 1-4.8-3.6-3.2L6 6Z"/>
            </svg>
          </Button>
        </div>;
      })}
    </div>
  </>;
}

function Install({name,version}:{name:string;version?:string}) {
  const [state,setState]=useState<"install"|"installing"|"installError">("install");
  return <>
    <Button size="sm" icon="download" data-model-install={name} disabled={state==="installing"}
      onClick={()=>{
        setState("installing");
        void installModelPack(name,version).then(()=>setState("install"),()=>setState("installError"));
      }}>{label(state==="installError"?"retry":state)}</Button>
    {state==="installError" && <small role="alert">{label(state)}</small>}
  </>;
}

function RemoveLocal({id,saved,refresh}:{id:string;saved:boolean;refresh:()=>void}) {
  const [error,failed]=useState(false);
  const [busy,removing]=useState(false);
  async function remove(){
    removing(true);
    try{await forgetLocal(id,saved);refresh();}
    catch{failed(true);}
    finally{removing(false);}
  }
  const [confirm,setConfirm]=useState(false);
  return <div className="xv-model-line">
    {confirm && <>
      <small role="status">{label("forgetNote")}</small>
      <Button variant="ghost" size="sm" onClick={()=>setConfirm(false)}>{label("cancel")}</Button>
    </>}
    <Button size="sm" icon="trash" data-model-forget={id} disabled={busy}
      onClick={()=>confirm?void remove():setConfirm(true)}>{label("forget")}</Button>
    {error&&<small role="alert">{label("storageError")}</small>}
  </div>;
}

export function ModelLibrary({binding,options,choose}:{
  binding:ModelBinding;options:ModelSpec[];choose:(spec:ModelSpec)=>void;
}) {
  const [remote,setRemote]=useState<ModelSpec[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState<"localError"|"networkError"|"storageError">();
  const [persist,remember]=useState(false);
  const [saved,loaded]=useState<string[]>();
  const [epoch,refresh]=useState(0);
  const alive=useRef(true);
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  const local=binding.source==="local", pack=binding.source==="pack";
  useEffect(()=>{
    if(!local)return;
    let live=true;
    savedLocalIds().then(ids=>{if(live)loaded(ids);},()=>{if(live)setError("storageError");});
    return ()=>{live=false;};
  },[local,epoch]);
  const update=()=>refresh(v=>v+1);
  const all=useMemo(()=>{
    const keys=new Set(options.map(versionKey));
    return options.concat(remote.filter(spec=>!keys.has(versionKey(spec))));
  },[options,remote]);
  const spec=all.find(m=>matches(m,binding));
  const selected=options.find(m=>matches(m,binding));
  const reveal=useRef<HTMLDivElement>(null);
  const revealNext=useRef(false);
  useEffect(()=>{
    if(revealNext.current && reveal.current){
      reveal.current.scrollIntoView({block:"nearest"});
      revealNext.current=false;
    }
  },[spec]);
  function preview(spec:ModelSpec) {
    revealNext.current=true;
    choose(spec);
  }
  const browse=async()=>{
    setLoading(true);
    setError(undefined);
    try {
      const packs=await listModelPacks();
      if(alive.current)setRemote(packs.flatMap(p=>p.models));
    } catch {if(alive.current)setError("networkError");}
    finally {if(alive.current)setLoading(false);}
  };
  async function load(file:File|string) {
    setLoading(true);
    setError(undefined);
    try {
      const next=typeof file==="string"?await restoreLocal(file):await importLocal(file);
      if(!next)throw Error("GLB");
      if(typeof file!=="string" && persist){
        try{await saveLocalFile(next.id,file);update();}
        catch{if(alive.current)setError("storageError");}
      }
      if(alive.current)preview(next);
    } catch { if(alive.current)setError("localError"); }
    finally {if(alive.current)setLoading(false);}
  }
  return <div className="xv-model-library">
    {local && <>
      <input type="file" hidden ref={input} data-model-local="" accept=".glb" onChange={e=>{
        const file=e.currentTarget.files?.[0];
        e.currentTarget.value="";
        if(file)void load(file);
      }}/>
      <Button size="sm" icon="folder-open" onClick={()=>input.current?.click()} disabled={loading}>{label("chooseLocal")}</Button>
      <small>{label("localHelp")}</small>
      <label className="xv-model-line"><input type="checkbox" data-model-persist="" checked={persist}
        disabled={!saved||loading} onChange={e=>remember(e.target.checked)}/>{label("rememberFile")}</label>
      {saved?.filter(id=>!options.some(m=>m.id===id)).map(id=><div className="xv-model-line" key={id}>
        <Button size="sm" data-model-restore={id} disabled={loading} onClick={()=>void load(id)}>{id.slice(0,12)+".glb"}</Button>
        <RemoveLocal id={id} saved refresh={update}/>
      </div>)}
    </>}
    {pack && <div className="xv-model-line">
      <Button size="sm" icon="download" data-model-online="" disabled={loading}
        onClick={()=>void browse()}>{label("online")}</Button>
      {!all.length && !loading && <small>{label("noPacks")}</small>}
    </div>}
    {loading && <small role="status">{modelMessage("loading")}</small>}
    {error && <small role="alert">{label(error)}</small>}
    {all.length>0 && <ModelGrid options={all} selected={binding} choose={preview} installed={options}/>}
    {spec && <>
      <ModelPreview key={versionKey(spec)} spec={spec} binding={binding}/>
      <div className="xv-model-line" ref={reveal}>
        <strong>{nameOf(spec)}</strong>
        <small>{(binding.size??spec.size).map(n=>Number(n.toPrecision(4))).join(" × ")} m</small>
      </div>
      {local && saved?.includes(spec.id) && <small role="status" data-model-saved="">{label("onDevice")}</small>}
      {local && <RemoveLocal key={spec.id} id={spec.id} saved={!!saved?.includes(spec.id)} refresh={update}/>}
    </>}
    {binding.pack && <div className="xv-model-line">
      <small>{[binding.pack,binding.version,spec?.author,spec?.license,spec?.bytes&&Math.ceil(spec.bytes/1024)+" KiB"].filter(Boolean).join(" · ")}</small>
      {selected ? <span><Icon name="check" size={12}/> {label("installed")}</span>
        : <Install key={binding.pack+"@"+binding.version} name={binding.pack} version={binding.version}/>}
    </div>}
    {!spec && binding.model && (local||pack) &&
      <small role="status">{modelMessage(local?"missingLocal":"missingPack")}</small>}
  </div>;
}
