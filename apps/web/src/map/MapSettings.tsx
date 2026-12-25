import { useMemo } from "react";
import { t } from "../i18n";
import { Button } from "../ui/Button";
import { LiveTopicInput } from "../ui/TopicSelect";
import { fields, mapSources, maxSources, gapSeconds, type MapSource } from "./config";
import { gpsFields, gpsPaths, gpsCandidates, isProto } from "./gps";
import { BaseOptions, MapTopic, CoordSelect, type MapControlsProps } from "./MapControls";

const names = {lat:"map.lat",lon:"map.lon",alt:"map.alt",heading:"map.heading",speed:"map.speed",quality:"map.quality",accuracy:"map.accuracy"} as const;
const toggles=[["mapFuture","map.future"],["mapMarkers","map.markers"],["mapAccuracy","map.circle"]] as const;

export default function MapSettings({win,channels,bind,set}:MapControlsProps) {
  const rows=useMemo(()=>mapSources(win,channels),[win,channels]);
  const candidates=useMemo(()=>gpsCandidates(channels).filter(c=>gpsFields(c).lat),[channels]);
  const s=win.settings, extra=rows.slice(1).map(r=>r.source);
  const add=()=>{
    const ch=candidates.find(c=>!rows.some(r=>r.ch===c));
    set("mapExtra",[...extra,{channel:ch?.id,topic:ch?.topic}]);
  };
  return <div className="xv-map-settings">
    <section className="xv-settings-section">
      <div className="xv-section-title">{t("map.tracks")}</div>
      <label className="xv-settings-row">{t("map.color")}
        <select className="xv-input" value={String(s?.mapColor ?? "source")} onChange={e=>set("mapColor",e.target.value)}>
          <option value="source">{t("map.source")}</option><option value="quality">{t("map.quality")}</option>
          <option value="speed">{t("map.speed")}</option><option value="time">{t("map.time")}</option>
        </select>
      </label>
      <label className="xv-settings-row">{t("map.gap")}
        <input type="number" className="xv-input" min=".1" max="600" step=".1" data-map-input=""
          aria-label={t("map.gap")} key={gapSeconds(s?.mapGap)} defaultValue={gapSeconds(s?.mapGap)}
          onKeyDown={e=>{if(e.key==="Enter") e.currentTarget.blur();}}
          onBlur={e=>{const value=gapSeconds(e.target.valueAsNumber); e.target.value=String(value);set("mapGap",value);}}/>
      </label>
      {toggles.map(([key,label])=><label key={key} className="xv-settings-row">
        {t(label)}<input type="checkbox" checked={s?.[key]!==false} onChange={e=>set(key,e.target.checked)}/>
      </label>)}
    </section>
    <section className="xv-settings-section">
      <div className="xv-map-heading">
        <span className="xv-section-title">{t("map.sources")}</span>
        <Button icon="plus" data-map-add="" disabled={rows.length>=maxSources} onClick={add}>{t("map.add")}</Button>
      </div>
      {rows.map((row,i)=>{
        const {source,ch}=row;
        const paths=ch ? gpsPaths(ch).map(topic=>({topic,type:""})) : [];
        const auto=ch ? gpsFields(ch) : {};
        const match=candidates.find(c=>!rows.some((item,j)=>j!==i && item.ch===c));
        const choose=(id:number|null)=>{
          if (!i) bind(id);
          else update({channel:id??undefined,topic:channels.find(c=>c.id===id)?.topic});
        };
        function update(next:MapSource) {
          if (!i) set("mapPrimary",next);
          else set("mapExtra",extra.map((v,j)=>i===j+1 ? next : v));
        }
        return <div key={i} data-map-source={i} className="xv-map-source">
          <div className="xv-map-heading">
            <b className={"xv-map-swatch source-"+i}>{i+1}</b>
            <strong>{i ? t("map.compare") : t("map.primary")}</strong>
            <Button variant="ghost" icon="replay" title={t("map.reset")} aria-label={t("map.reset")} disabled={!ch}
              onClick={()=>update({channel:ch?.id,topic:ch?.topic,crs:source.crs})}/>
            {!!i && <Button icon="trash" variant="ghost" title={t("map.remove")} aria-label={t("map.remove")}
              onClick={()=>set("mapExtra",extra.filter((_,j)=>i!==j+1))}/>}
          </div>
          <div className="xv-map-heading">
            <MapTopic row={row} channels={channels} editor bind={choose}/>
            <Button data-map-auto="" icon="target" disabled={!match}
              title={match?.topic ?? t("map.missing")} onClick={()=>match && choose(match.id)}>
              {t("map.auto")}
            </Button>
          </div>
          <CoordSelect value={source.crs} label={t("map.input")} change={crs=>update({...source,crs})}/>
          <p>{ch && isProto(ch) ? t("map.proto") : t("map.hint")}</p>
          {fields.map(k=><label className="xv-settings-row" key={k}>
            <span>{t(names[k])}{k==="lat" || k==="lon" ? " *":""}</span>
            <LiveTopicInput data-map-field={k} data-fuzzy-fallback="" disabled={!ch}
              className="xv-input" value={source.fields?.[k] ?? auto[k] ?? ""}
              topics={paths} aria-label={String(i+1)+" "+t(names[k])}
              placeholder={k==="lat" || k==="lon" ? t("map.required") : t("map.optional")}
              change={value=>update({...source,fields:{...source.fields,[k]:value}})}/>
          </label>)}
          <label className="xv-settings-row">{t("map.angle")}
            <select className="xv-input" value={row.headingUnit} onChange={e=>update({...source,headingUnit:e.target.value==="rad"?"rad":"deg"})}>
              <option value="deg">°</option><option value="rad">rad</option>
            </select>
          </label>
          <label className="xv-settings-row">{t("map.speedUnit")}
            <select className="xv-input" value={source.speedUnit} onChange={e=>update({...source,speedUnit:e.target.value==="kmh"?"kmh":"mps"})}>
              <option value="mps">m/s</option><option value="kmh">km/h</option>
            </select>
          </label>
        </div>;
      })}
    </section>
    <section className="xv-settings-section">
      <div className="xv-section-title">{t("map.layers")}</div>
      <BaseOptions win={win} set={set}/>
      {win.type!=="version" && <p>{t("map.gate")}</p>}
    </section>
  </div>;
}
