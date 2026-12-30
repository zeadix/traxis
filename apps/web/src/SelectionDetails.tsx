import { lazy, Suspense, useState, type ReactNode } from "react";
import type { DataSource } from "./datasource";
import { lifecycleEncoding } from "./scene/lifecycleEncoding";
import { t } from "./i18n";
import { PANEL_LABEL, type PanelInstance } from "./panels/registry";
import type { ObjectRef } from "./scene/parse";
import { download, type ReviewProps } from "./review";
import { Button } from "./ui/Button";

const Lifecycle = lazy(() => import("./scene/TargetLifecyclePanel"));

interface DetailsProps extends Pick<ReviewProps,"channels"|"open"> {
  object:ObjectRef|null;
  win?:PanelInstance;
  source:string;
  seconds:number;
  timeNs:number;
  mark:(timeNs:number,note:string)=>void;
  settings:()=>void;
  frames:()=>void;
  close:()=>void;
  ds?:DataSource|null;
  seek?:(timeNs:number)=>void;
  children?:ReactNode;
}

// Read the existing bindings and schema only. Do not start another message reader.
export function SelectionDetails({object,win,source,seconds,timeNs,mark,channels,open,settings,frames,close,ds,seek,children}:DetailsProps){
  const series=(win?.settings?.series as {channelId:number;path:string}[]|undefined)?.[0];
  const channel=object ? channels.find(c=>c.id===object.channel) :
    win?.type==="video" ? channels.find(c=>win.bindId!=null&&c.trackId===win.bindId) :
    channels.find(c=>c.id===(series?.channelId??win?.settings?.a??win?.bindId));
  const history = channel && lifecycleEncoding(channel) ? channel : channels.find(lifecycleEncoding);
  const target = object ?? (history && {channel:history.id,id:""});
  const [pick,choose]=useState<{id:number;path:string}>();
  const [feedback,report]=useState<string | null>("");
  const paths=channel?.paths??[];
  const initial=series?.path??String(win?.settings?.pa??"");
  const path=channel&&pick?.id===channel.id&&paths.includes(pick.path)?pick.path:
    paths.includes(initial)?initial:paths[0]??"";
  const location = source.split(/[?#]/)[0].split(/[/\\]/).filter(Boolean).at(-1) ?? "";
  const selection = channel && {
    recording: location, clock: "log", logTimeNs: String(Math.trunc(timeNs)), relativeSeconds: seconds,
    topic: channel.topic, schema: channel.schemaName, objectId: object?.id, field: path || undefined,
  };
  const narrow=()=>window.matchMedia("(max-width: 1024px)").matches;
  const act=(fn:()=>void)=>{if(narrow())close();fn();};
  return <aside className="xv-selection" aria-label={t("ux.selection")} onKeyDown={e=>{
    if(e.key==="Escape"){e.stopPropagation();close();}
  }}>
    <header><b>{t("ux.selection")}</b><Button autoFocus size="sm" variant="ghost" icon="close" aria-label={t("win.closeShort")} onClick={close}/></header>
    <span>{location} · {seconds.toFixed(3)} s</span>
    {object && <b>ID {object.id}</b>}
    {channel?<><code>{channel.topic}</code><span>{channel.schemaName||channel.encoding}</span>
      {paths.length>0&&<select className="xv-select" aria-label={t("ux.fields")} value={path} onChange={e=>{choose({id:channel.id,path:e.target.value});report("");}}>
        {paths.map(p=><option key={p}>{p}</option>)}
      </select>}
      <div>
        <Button size="sm" onClick={() => mark(timeNs, [channel.topic, object?.id, path].filter(Boolean).join(" · "))}>{t("annot.addPoint")}</Button>
        <Button size="sm" onClick={() => download("traxis-selection.json", JSON.stringify(selection, null, 2), "application/json")}>JSON</Button>
        <Button size="sm" onClick={()=>act(()=>open("inspect",channel.id,path))}>{t("panel.inspect")}</Button>
        {path&&<>
          <Button size="sm" onClick={()=>act(()=>open("plot",channel.id,path))}>{t("panel.plot")}</Button>
          <Button size="sm" onClick={()=>act(()=>open("signals",channel.id,path))}>{t("panel.signals")}</Button>
          <Button size="sm" icon="copy" title={t("ux.copyField")} onClick={async()=>{
            const full=channel.topic+"."+path;
            try{await navigator.clipboard.writeText(full);report(null);}catch{report(full);}
          }}/>
        </>}
      </div>
      <span role="status">{feedback ?? t("lab.copied")}</span>
    </>:<span>{t("ux.choose")}</span>}
    {children}
    {target && history && ds && ds.kind!=="live" && (ds.query_messages || ds.queryReady) &&
      <Suspense fallback={<span role="status">{t("app.loading")}</span>}>
        <Lifecycle key={target.channel+"-"+target.id} object={target} ds={ds} channels={channels} seek={seek} />
      </Suspense>}
    <div>
      <Button size="sm" onClick={()=>act(frames)}>{t("view.tf")}</Button>
      {win&&<Button size="sm" icon="sliders" onClick={()=>act(settings)}>{t(PANEL_LABEL[win.type])} · {t("view.settings")}</Button>}
    </div>
  </aside>;
}
