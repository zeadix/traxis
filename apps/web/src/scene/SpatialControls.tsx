import { useRef } from "react";
import { t } from "../i18n";
import { Icon } from "../ui/Icon";
import { spatialLayers, spatialViews, type SpatialOptions } from "./spatial";
import { ScenePicker } from "./SceneControls";
import type { DeviceStatus } from "./deviceLayer";

export function SpatialControls({options,change,info}:{
  options: SpatialOptions;
  change:(next:SpatialOptions)=>void;
  info: DeviceStatus;
}) {
  const menu=useRef<HTMLDetailsElement>(null);
  const label=t("scene3d.layers");
  return <div className="xv-spatial" data-world={info.kind??"unavailable"} data-view={options.view}>
    <ScenePicker icon="follow" className="xv-spatial-view" display={t(`scene3d.${options.view}`)}
      aria-label={t("scene3d.spatialView")} disabled={!info.kind} value={options.view}
      onChange={e=>change({...options,view:spatialViews.find(v=>v===e.target.value)??"follow"})}>
      {spatialViews.map(v=><option key={v} value={v}>{t(`scene3d.${v}`)}</option>)}
    </ScenePicker>
    <details ref={menu} onBlur={event=>{
      if(!event.currentTarget.contains(event.relatedTarget))event.currentTarget.open=false;
    }} onKeyDown={event=>{
      if(event.key==="Escape" && menu.current){
        event.stopPropagation();
        menu.current.open=false;
        menu.current.querySelector("summary")?.focus();
      }
    }}>
      <summary title={label} aria-label={label}><Icon name="layers" size={14}/>
        <span>{label}</span>{options.hidden.length>0 && <b>−{options.hidden.length}</b>}
      </summary>
      <div>{spatialLayers.map((key,i)=><label key={key}>
        <input type="checkbox" data-spatial-layer={key} checked={!options.hidden.includes(key)}
          disabled={!((info.available??0)&(1<<i))}
          onChange={e=>change({...options,hidden:e.target.checked?
            options.hidden.filter(k=>k!==key):[...options.hidden,key]})}/>
        {t(`scene3d.${key}`)}
      </label>)}</div>
    </details>
  </div>;
}
