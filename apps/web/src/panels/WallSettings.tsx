import { useMemo, useState } from "react";
import { t, type StringKey } from "../i18n";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { TopicSelect } from "../ui/TopicSelect";
import { topicResults } from "../ui/topicSearch";
import type { ChannelLike, PanelInstance } from "./registry";
import { cameraLayers, calibrationChannel, suggestCalibration, toggleWallLayers, type CameraLayers, bindCamera, changeRow, readWall, sourceOf, swapRows, wallQuality,
  type WallPlan, type WallRow, type CameraCatalog } from "./wallPlan";
import "./wallSettings.css";

export function cameraTopic(row: WallRow) {
  return row.topic || t("wall.track")+" "+row.key.slice(1);
}

export function cameraName(row: WallRow) {
  if (row.alias?.trim()) return row.alias.trim();
  const parts = row.topic.split("/").filter(Boolean);
  const index = parts.findIndex(part => /^cameras?$/i.test(part));
  const sensor = parts.filter(p=>!/^(?:image(?:_raw|_color|_rect)?|compressed(?:depth|video)?|video)$/i.test(p));
  return (index !== -1 && parts[index+1] && sensor.includes(parts[index+1]) && parts[index+1]) ||
    sensor.at(-1) || parts.at(-1) || cameraTopic(row);
}

export function matchingCameras(rows: WallRow[], filter: string) {
  if (!filter.trim()) return rows;
  const options = rows.map(row=>({value:row.id,label:cameraTopic(row),alias:row.alias,detail:row.key,row}));
  return topicResults(options,filter,true).map(option=>option.row);
}

type PickerProps = {
  catalog: CameraCatalog;
  plan: WallPlan;
  save: (next: WallPlan) => void;
  row?: WallRow;
  compact?: boolean;
  includeOther?: boolean;
};

export function CameraPicker({catalog,plan,save,row,compact,includeOther}: PickerProps) {
  const current = row && sourceOf(row,catalog);
  const trackLabel = t("wall.track");
  const options = useMemo(() => {
    const assigned = new Map(plan.rows.filter(r => row || !r.hidden).map(r => [sourceOf(r,catalog)?.key,r]));
    const candidates = catalog.sources.filter(s => row
      ? includeOther || s.detected || assigned.has(s.key)
      : !assigned.has(s.key) && (s.detected || includeOther));
    return candidates.map(c => {
      const topic = c.topic || trackLabel+" "+c.track;
      const alias = assigned.get(c.key)?.alias?.trim();
      const detail = c.key+" · "+(alias || (!c.detected ? t("wall.unverified") : c.track != null ? t("panel.video") : t("panel.image")));
      return <option key={c.key} value={c.key} data-alias={alias} data-topic={topic} data-schema={detail}>{topic}</option>;
    });
  },[catalog,plan,row,includeOther,trackLabel]);
  const label = row ? t("wall.change")+" · "+cameraTopic(row) : t("wall.add");
  return <label className={compact ? "xv-camera-switch" : "xv-camera-picker"} title={label}
      onClick={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}>
    {compact && <><span>{t("settings.topic")}</span><Icon name="chevron-down" size={14}/></>}
    <TopicSelect className="xv-select" data-fuzzy-fallback="" data-popup-width="480" aria-label={label} value={current?.key ?? ""}
      disabled={!options.length} onChange={e=>{
        const source = catalog.byKey.get(e.target.value);
        if (source) save(bindCamera(plan,source,row));
      }}>
      {!current && <option value="" disabled>{row ? cameraTopic(row) : t(options.length ? "wall.add" : "wall.allAdded")}</option>}
      {options}
    </TopicSelect>
  </label>;
}

type Props = {channels: ChannelLike[]; win: PanelInstance; catalog: CameraCatalog; set: (key: string, value: unknown) => void};

export function WallSettings({win,catalog,set,channels}: Props) {
  const [filter,search] = useState("");
  const [other,include] = useState(false);
  const s = win.settings ?? {};
  const plan = useMemo(()=>readWall(win,catalog),[win,catalog]);
  const save = (next: WallPlan) => set("wallPlan",next);
  const {rows,auto} = plan;
  const active = rows.filter(r => !r.hidden);
  const matches = matchingCameras(rows,filter);
  const toggle = (key: string, label: StringKey, fallback=false) =>
    <label className="xv-settings-row" key={key}>{t(label)}
      <input className="xv-settings-toggle" type="checkbox" data-wall-field={key}
        checked={s[key] == null ? fallback : !!s[key]} onChange={e=>set(key,e.target.checked)}/>
    </label>;
  const select = (key: string, label: StringKey, options: [string,string][], value=String(s[key] ?? options[0][0])) =>
    <label className="xv-settings-row"><span>{t(label)}</span>
      <select className="xv-select" aria-label={t(label)} value={value} data-wall-field={key}
        onChange={e=>key === "grid"
          ? save({...plan,grid:e.target.value,focus:undefined,primary:false,solo:undefined})
          : set(key,e.target.value)}>
        {options.map(([id,text])=><option key={id} value={id}>{text}</option>)}
      </select>
    </label>;

  return <>
    <section className="xv-settings-section xv-wall-settings">
      <div className="xv-section-title"><Icon name="video"/>{t("settings.binding")} · {t("settings.topic")}</div>
      <label className="xv-settings-row">{t("wall.discover")}
        <input type="checkbox" className="xv-settings-toggle" checked={auto} data-wall-discover=""
          onChange={e=>save({...plan,auto:e.target.checked})}/>
      </label>
      <label className="xv-settings-row">{t("wall.all")}
        <input type="checkbox" className="xv-settings-toggle" checked={other} data-wall-other=""
          onChange={e=>include(e.target.checked)}/>
      </label>
      <div className="xv-wall-add">
        <Icon name="plus"/>
        <CameraPicker catalog={catalog} plan={plan} includeOther={other}
          save={next=>{save(next);search("");}}/>
      </div>
      {other && <p className="xv-wall-hint">{t("wall.manualHint")}</p>}
    </section>
    <ProjectionSettings plan={plan} save={save} channels={channels}/>
    <section className="xv-settings-section xv-wall-settings">
      <div className="xv-section-title"><Icon name="list"/>{t("wall.list")} · {active.length}/{rows.length}</div>
      <input type="search" className="xv-input" value={filter} aria-label={t("topics.searchAria")}
        placeholder={t("topics.type")} onChange={e=>search(e.target.value)}/>
      <p className="xv-wall-hint">{t("wall.hint")}</p>
      {plan.solo && <Button size="sm" active onClick={()=>save({...plan,solo:undefined})}>{t("lab.isolate")}</Button>}
      {!matches.length && <p className="xv-wall-hint" role="status">{t(filter ? "topics.none" : "wall.empty")}</p>}
      {matches.map(row=>{
        const i = rows.indexOf(row);
        const source = sourceOf(row,catalog);
        const title = cameraTopic(row);
        const button = (label: StringKey)=>t(label)+" · "+title;
        return <div key={row.id} className="xv-camera-row" data-wall-row={row.id} data-hidden={!!row.hidden}>
          <div>
            <input type="checkbox" className="xv-settings-toggle" aria-label={button("wall.shown")}
              checked={!row.hidden} onChange={e=>save(changeRow(plan,row,{hidden:!e.target.checked}))}/>
            <input className="xv-input" type="text" aria-label={button("wall.name")} maxLength={80}
              value={row.alias ?? ""} placeholder={cameraName({...row,alias:""})}
              onChange={e=>save(changeRow(plan,row,{alias:e.target.value}))}/>
            <Button size="sm" variant="ghost" icon="target" active={plan.primary && (plan.lead ?? active[0]?.id) === row.id}
              aria-label={button("wall.selectLead")} title={t("wall.selectLead")} disabled={!!row.hidden}
              onClick={()=>save({...plan,primary:true,lead:row.id,solo:undefined})}/>
            <Button size="sm" variant="ghost" className="xv-wall-up" icon="chevron-down" disabled={!i}
              aria-label={button("wall.moveUp")} title={t("wall.moveUp")} onClick={()=>save(swapRows(plan,row,rows[i-1]))}/>
            <Button size="sm" variant="ghost" icon="chevron-down" disabled={i===rows.length-1}
              aria-label={button("wall.moveDown")} title={t("wall.moveDown")} onClick={()=>save(swapRows(plan,row,rows[i+1]))}/>
            {(!auto || !source?.detected) && <Button size="sm" variant="ghost" icon="trash" title={t("wall.remove")}
              aria-label={button("wall.remove")} onClick={()=>save({...plan,rows:rows.filter(r=>r!==row)})}/>}
          </div>
          <CameraPicker {...{catalog,plan,save,row}} includeOther={other}/>
          {!source?.detected && <p className="xv-wall-hint" role="status">{t(source?"wall.unverified":"wall.missing")}</p>}
        </div>;
      })}
    </section>
    <section className="xv-settings-section xv-wall-settings">
      <div className="xv-section-title"><Icon name="table"/>{t("wall.layout")}</div>
      <label className="xv-settings-row">{t("desk.wallTitle")}
        <input type="checkbox" className="xv-settings-toggle" checked={plan.primary} data-wall-primary=""
          onChange={e=>save({...plan,primary:e.target.checked,focus:undefined,solo:undefined})}/>
      </label>
      {select("grid","wall.grid",[["auto",t("wall.auto")],["2x2","2 × 2"],["3x2","3 × 2"],["3x3","3 × 3"],["custom",t("wall.custom")]],plan.grid)}
      {plan.grid === "custom" && (["columns","rows"] as const).map(key=>
        <label key={key} className="xv-settings-row">{t(key==="columns"?"wall.columns":"wall.rows")}
          <select className="xv-select" value={Number(s[key] ?? 2)} data-wall-field={key} onChange={e=>set(key,Number(e.target.value))}>
            {Array.from({length:12},(_,i)=><option key={i+1}>{i+1}</option>)}
          </select>
        </label>)}
    </section>
    <section className="xv-settings-section xv-wall-settings">
      <div className="xv-section-title"><Icon name="sliders"/>{t("wall.display")}</div>
      {select("fit","wall.fit",[["contain",t("image.fit")],["cover",t("wall.cover")],["none",t("wall.native")]])}
      {select("quality","wall.quality",[["auto",t("wall.auto")],["original",t("ux.original")],["preview",t("ux.preview")]],wallQuality(win))}
      <p className="xv-wall-hint">{t("wall.previewHint")}</p>
      {toggle("showName","wall.name",true)}
      {toggle("showTopic","settings.topic")}
      {toggle("showTimestamp","wall.time")}
      {toggle("showRate","wall.rate",true)}
      {toggle("showDelta","wall.offset",true)}
    </section>
  </>;
}

function ProjectionSettings({plan, save, channels}: {
  plan: WallPlan; save: (next: WallPlan) => void; channels: ChannelLike[];
}) {
  const [selected, select] = useState("");
  const row = plan.rows.find(r=>r.id===selected) ?? plan.rows.find(r=>!r.hidden) ?? plan.rows[0];
  const layers = plan.projection ?? {};
  const local = row?.projection ?? {};
  const calibrations = channels.filter(calibrationChannel);
  const scenes = channels.filter(c=>c.encoding==="json" && c.kind!=="video" && !calibrationChannel(c));
  const recommendation = row && suggestCalibration(row.topic,calibrations);
  const update = (patch: CameraLayers) => save(changeRow(plan,row,{projection:{...local,...patch}}));
  const topic = (key: "scene"|"lanes"|"calibration", perCamera = false) => {
    const calibration = key==="calibration";
    const value = perCamera ? local[key] : key==="calibration" ? undefined : layers[key];
    const options = calibration ? calibrations : scenes;
    const label = t(calibration ? "lab.calibration" : key==="scene" ? "wall.scene" : "wall.lanes");
    const inherit = perCamera && !calibration;
    return <label className="xv-settings-row"><span>{label}</span>
      <TopicSelect className="xv-select" data-wall-layer={(perCamera?"camera-":"")+key}
        aria-label={perCamera && row ? label+" · "+cameraName(row) : label}
        value={value ?? (inherit ? "@inherit" : "")}
        onChange={e=>{
          const next=e.target.value==="@inherit" ? undefined : e.target.value;
          if (perCamera) update({[key]:next});
          else save({...plan,projection:{...layers,[key]:next}});
        }}>
        {inherit && <option value="@inherit">{t("wall.inherit")}</option>}
        <option value="">{calibration ? t("wall.autoCalib")+(recommendation ? " · "+recommendation.topic : "") : t("panel.imageOff")}</option>
        {value && !options.some(c=>c.topic===value) && <option value={value} disabled>{t("wall.noTopic")} · {value}</option>}
        {options.map(c=><option key={c.id} value={c.topic} data-topic={c.topic} data-schema={c.schemaName}>{c.topic}</option>)}
      </TopicSelect>
    </label>;
  };
  const enabled = plan.rows.filter(r=>cameraLayers(plan,r).enabled).length;
  return <section className="xv-settings-section xv-wall-settings xv-wall-layers">
    <div className="xv-section-title"><Icon name="cube"/>{t("wall.projection")}</div>
    <label className="xv-settings-row">{t("wall.allProjection")} · {enabled}/{plan.rows.length}
      <input type="checkbox" data-wall-project-all="" className="xv-settings-toggle"
        checked={plan.rows.length ? enabled===plan.rows.length : !!layers.enabled}
        ref={el=>{if(el) el.indeterminate=enabled>0 && enabled<plan.rows.length;}}
        onChange={e=>save(toggleWallLayers(plan,e.target.checked))}/>
    </label>
    {topic("scene")}{topic("lanes")}
    <p className="xv-wall-hint">{t("wall.help")}</p>
    <label className="xv-settings-row"><span>{t("wall.camera")}</span>
      <TopicSelect className="xv-select" data-wall-camera="" disabled={!row} value={row?.id ?? ""}
        aria-label={t("wall.camera")} onChange={e=>select(e.target.value)}>
        {plan.rows.map(r=><option key={r.id} value={r.id} data-topic={r.topic}>{cameraName(r)} · {r.topic}</option>)}
      </TopicSelect>
    </label>
    {row && <>
      <label className="xv-settings-row">{t("wall.projection")}
        <input type="checkbox" className="xv-settings-toggle" data-wall-project-camera=""
          checked={!!cameraLayers(plan,row).enabled} onChange={e=>update({enabled:e.target.checked})}/>
      </label>
      {topic("calibration",true)}
      <label className="xv-settings-row"><span>{t("wall.frame")}</span>
        <input className="xv-input" type="text" data-wall-frame="" placeholder={t("wall.autoFrame")}
          value={local.frame ?? ""} onChange={e=>update({frame:e.target.value})}/>
      </label>
      {topic("scene",true)}{topic("lanes",true)}
      <Button size="sm" disabled={!row.projection} onClick={()=>save(changeRow(plan,row,{projection:undefined}))}>{t("wall.inherit")}</Button>
    </>}
  </section>;
}
