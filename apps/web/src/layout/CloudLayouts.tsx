import {useEffect,useRef,useState} from "react";
import {getLang,getLocale,localWords,t} from "../i18n";
import type {MosaicNode} from "../dock/types";
import {shareLayoutJson} from "../panels/registry";
import {Button} from "../ui/Button";
import type {SavedLayout} from "./portable";
import {safeLayout} from "./validate";
import words from "./cloudLayoutsWords.json";

const route = "/cloud/api/layouts";
const idPattern = /^[a-f0-9]{32}$/;
const fileLimit = 120 * 1024;
const requestLimit = 128 * 1024;
type Layout = {id: string; name: string; createdAt: string; canRemove: boolean};
type Listing = {role: "reader" | "editor" | "admin"; layouts: Layout[]};

function copyTree(node: MosaicNode<string>): MosaicNode<string>;
function copyTree(node: MosaicNode<string> | null): MosaicNode<string> | null;
function copyTree(node: MosaicNode<string> | null): MosaicNode<string> | null {
  if (!node || typeof node==="string") return node;
  if (node.type==="tabs") return {type:"tabs",tabs:node.tabs,activeTabIndex:node.activeTabIndex};
  return {type:"split",direction:node.direction,children:node.children.map(child=>copyTree(child)),splitPercentages:node.splitPercentages};
}

function exportBody(name: string, layout: SavedLayout) {
  // The service independently validates and reduces the uploaded layout. Strip
  // file URLs, source data and free-form settings before the request as well.
  const {outerTree,outerWindows,activeWorkspace,extraWorkspaces,bindingSources,inner}=layout;
  const windows = Object.fromEntries(Object.entries(inner.windows).map(([key, panel])=>{
    const {id,type,bindId,title,titleMode}=panel;
    const raw = panel.settings ?? {};
    const settings: Record<string,unknown> = {};
    for (const key of ["unbound","grid","car","cubes","spheres","cylinders","arrows","lines","triangles","texts","poses",
      "singleTopic","maxAge","min","max","expandDepth","decimals","mode","view","unit","device","bodyType","pa","pb",
      "overlayScene","overlay2D","calibChannel","jointChannel","goalChannel","commandChannel"]) {
      if (["string","number","boolean"].includes(typeof raw[key])) settings[key]=raw[key];
    }
    if (Array.isArray(raw.sceneChannels)) settings.sceneChannels=raw.sceneChannels.filter(value=>Number.isInteger(value));
    if (Array.isArray(raw.series)) settings.series=raw.series.flatMap(line=>line && typeof line.path === "string" &&
      Number.isInteger(line.channelId)?[{path:line.path,channelId:line.channelId}]:[]);
    if (raw.visibility && typeof raw.visibility==="object") settings.visibility=Object.fromEntries(Object.entries(raw.visibility)
      .filter(([,value])=>typeof value==="boolean"));
    return [key,{id,type,bindId,title,titleMode,settings}];
  }));
  const portable: SavedLayout={version:2,outerTree:copyTree(outerTree),activeWorkspace,
    outerWindows:Object.fromEntries(Object.entries(outerWindows).map(([key,panel])=>[key,{id:panel.id,title:panel.title}])),
    extraWorkspaces:extraWorkspaces && Object.fromEntries(Object.entries(extraWorkspaces).map(([key,tree])=>[key,copyTree(tree)])),
    bindingSources:bindingSources?.map(({id,topic,schemaName,encoding,trackId})=>({id,topic,schemaName,encoding,trackId})),
    inner:{version:1,tree:copyTree(inner.tree),windows}};
  const body=shareLayoutJson(portable);
  return JSON.stringify({name,layout:JSON.parse(body)});
}

export function CloudLayouts() {
  const l=localWords(words[getLang()]);
  const [name,setName]=useState("");
  const [listing,setListing]=useState<Listing>();
  const [message,setMessage]=useState<"invalid" | "saved" | "denied" | "error">();
  const [busy,setBusy]=useState(false);
  const active=useRef<AbortController | undefined>(undefined);
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>()=>active.current?.abort(),[]);

  async function request(change?:{method:"POST";file:File} | {method:"DELETE";id:string}) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setMessage(undefined);
    setBusy(true);
    async function fetchTeam(suffix: string, options: RequestInit = {}) {
      const response = await fetch(route+suffix,{...options,credentials:"same-origin",mode:"same-origin",
        cache:"no-store",redirect:"error",signal:controller.signal});
      if (response.status===401 || response.status===403) throw new Error("denied");
      if (!response.ok) throw new Error(response.status===400 || response.status===413 ? "invalid" : "cloud");
      return response;
    }
    try {
      if (change?.method==="POST") {
        const label=name.trim() || change.file.name.replace(/(?:\.xvlayout)?\.json$/i,"");
        if (!label || label.length>96 || change.file.size>fileLimit || !/\.json$/i.test(change.file.name)) throw new Error("invalid");
        let layout: SavedLayout;
        try { layout=JSON.parse(await change.file.text()); }
        catch { throw new Error("invalid"); }
        if (!safeLayout(layout) || Object.values(layout.inner.windows).some(panel=>panel.type==="extension")) throw new Error("invalid");
        const body=exportBody(label,layout);
        if (new TextEncoder().encode(body).length>requestLimit) throw new Error("invalid");
        await fetchTeam("",{method:"POST",headers:{"Content-Type":"application/json"},body});
      }
      if (change?.method==="DELETE") {
        if (!idPattern.test(change.id)) throw new Error("invalid");
        await fetchTeam("/"+change.id,{method:"DELETE"});
      }
      const data: Listing = await (await fetchTeam("")).json();
      if (!["reader","editor","admin"].includes(data?.role) || !Array.isArray(data.layouts)) throw new Error("cloud");
      const layouts=data.layouts.filter(row=>row && typeof row.id==="string" && idPattern.test(row.id) &&
        typeof row.name==="string" && typeof row.createdAt==="string" && typeof row.canRemove==="boolean");
      if (!controller.signal.aborted) {
        setListing({role:data.role,layouts});
        if (change) {setMessage("saved");setName("");}
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const code = error instanceof Error ? error.message : "cloud";
        if (code==="denied") setListing(undefined);
        setMessage(code==="denied" || code==="invalid" ? code : "error");
      }
    } finally {
      if (active.current===controller) active.current=undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const canPublish = listing?.role === "editor" || listing?.role === "admin";
  return <details>
    <summary>{l.title}</summary>
    <p>{l.hint}</p>
    <div className="xv-lab-bar">
      <Button size="sm" disabled={busy} onClick={()=>void request()}>{l.refresh}</Button>
      {canPublish && <>
        <input className="xv-input" aria-label={l.name} placeholder={l.name} maxLength={96} value={name}
          onChange={event=>setName(event.target.value)} />
        <input type="file" ref={input} hidden accept=".json" onChange={event=>{
          const file=event.target.files?.[0];
          event.target.value="";
          if (file) void request({method:"POST",file});
        }} />
        <Button size="sm" icon="folder-open" disabled={busy} onClick={()=>input.current?.click()}>{l.publish}</Button>
      </>}
    </div>
    {listing?.layouts.map(item=><div className="xv-lab-bar" key={item.id}>
      <bdi>{item.name}</bdi>
      <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString(getLocale())}</time>
      <a href={route+"/"+item.id} download>{l.download}</a>
      {canPublish&&item.canRemove&&<Button size="sm" icon="trash" disabled={busy} onClick={()=>{
        if (window.confirm(l.deleteConfirm)) void request({method:"DELETE",id:item.id});
      }}>{t("panel.delete")}</Button>}
    </div>)}
    <p role="status">{message==="invalid" ? l.invalid : message ? t(`cloud.${message}`) : listing?.layouts.length===0 ? l.none : ""}</p>
  </details>;
}
