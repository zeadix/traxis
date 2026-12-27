import {isProvider,providers,type Provider} from "./providers";
import {contributions,subscribeExt,extVersion} from "../extensions/manager";
import { useMemo,useSyncExternalStore } from "react";
import { getLang,localText,t } from "../i18n";
import words from "./providerWords.json";
import { channelCandidates, type ChannelLike, type PanelInstance } from "../panels/registry";
import { TopicSelect } from "../ui/TopicSelect";
import { coordSystems, system, type MapRow } from "./config";
import { gpsCandidates } from "./gps";
import type { TileKind } from "./tiles";
import "./map.css";

export interface MapControlsProps {
  win:PanelInstance;
  channels:ChannelLike[];
  bind:(id:number|null)=>void;
  set:(key:string,value:unknown)=>void;
}

export function sourceOptions(channels:ChannelLike[]) {
  const pool=channelCandidates("map",channels);
  const preferred=gpsCandidates(pool);
  return [...new Set([...preferred,...pool])];
}
export function MapTopic({row,channels,bind,editor=false}:Pick<MapControlsProps,"channels"|"bind"> & {row:MapRow;editor?:boolean}) {
  const options=useMemo(()=>sourceOptions(channels),[channels]);
  return <TopicSelect className="xv-input xv-map-topic" value={row.ch?.id ?? ""}
    title={row.ch?.topic || t("map.source")} aria-label={t("map.source")}
    data-map-channel={!editor ? "" : undefined} data-map-edit-channel={editor ? "" : undefined}
    onChange={e=>bind(e.target.value==="" ? null : Number(e.target.value))}>
    <option value="">{row.ch ? t("map.unbind") : row.source.topic || t("map.choose")}</option>
    {options.map(c=><option value={c.id} key={c.id} data-schema={c.schemaName}>{c.topic}</option>)}
  </TopicSelect>;
}

const kinds={none:"map.none",standard:"map.standard",dark:"map.dark",satellite:"map.satellite",local:"map.local",custom:"map.custom"} as const;
const toggles=[["mapMission","map.mission"],["mapFootprint","map.footprint"],["mapShips","map.ships"]] as const;
export function useProviders(){
  useSyncExternalStore(subscribeExt,extVersion,extVersion);
  return providers.filter(id=>contributions("mapProviders").some(e=>e.ext==="traxis-map-"+id&&e.id===id));
}
export function baseKind(value:unknown):TileKind|Provider {
  if(isProvider(value))return value;
  return typeof value==="string" && Object.hasOwn(kinds,value) ? value as TileKind : "none";
}
export function CoordSelect({value,change,label}:{value:unknown;change:(value:keyof typeof coordSystems)=>void;label:string}) {
  return <label className="xv-settings-row"><span>{label}</span>
    <select className="xv-input" value={system(value)} onChange={e=>change(system(e.target.value))}>
      {Object.entries(coordSystems).map(([id,name])=><option key={id} value={id}>{name}</option>)}
    </select>
  </label>;
}
export function BaseOptions({win,set}:Pick<MapControlsProps,"win"|"set">) {
  const s=win.settings, kind=baseKind(s?.mapBase);
  const installed=useProviders();
  return <>
    <label className="xv-settings-row"><span>{t("map.base")}</span>
      <select className="xv-input" data-map-base="" value={kind} onChange={e=>set("mapBase",e.target.value)}>
        {Object.entries(kinds).map(([id,key])=><option key={id} value={id}>{t(key)}</option>)}
        {providers.map(id=><option key={id} value={id}>{t(("map."+id) as `map.${Provider}`)}{installed.includes(id)?"":" · "+t("map.install")}</option>)}
      </select>
    </label>
    {isProvider(kind)&&<p>{installed.includes(kind)?t("map.configure"):t("map.getProvider")}</p>}
    {kind==="custom" && <input className="xv-input xv-map-template" data-map-input="" aria-label={t("map.template")}
      placeholder="https://…/{z}/{x}/{y}.png" type="text" autoComplete="off"
      value={typeof s?.mapTemplate==="string"?s.mapTemplate:""} onChange={e=>set("mapTemplate",e.target.value)}/>}
    {(kind==="local" || kind==="custom" || kind==="none") &&
      <CoordSelect label={t("map.output")} value={s?.mapCRS} change={v=>set("mapCRS",v)}/>}
    {kind!=="none" && (!isProvider(kind)||kind==="tianditu") && <label className="xv-settings-row"><span>{t("map.opacity")}</span>
      <input type="range" min={0} max={100} step={5} value={typeof s?.mapOpacity==="number"?s.mapOpacity:90}
        onChange={e=>set("mapOpacity",Number(e.target.value))}/>
    </label>}
    {kind!=="none"&&!isProvider(kind)&&<label className="xv-settings-row">
      <span>{getLang()==="zh"?words.cache[0]:localText(words.cache[1])}</span>
      <input type="checkbox" data-map-cache="" checked={s?.mapTileCache!==false}
        onChange={e=>set("mapTileCache",e.target.checked)}/>
    </label>}
    {toggles.map(([key,label])=><label key={key} className="xv-settings-row">
      {t(label)}<input type="checkbox" checked={s?.[key]!==false} onChange={e=>set(key,e.target.checked)}/>
    </label>)}
  </>;
}
