import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { t, type StringKey } from "./i18n";
import type { DataSource, PreparedImage } from "./datasource";
import { PanelStatus } from "./panels/PanelStatus";
import { usePanelPackEpoch } from "./panels/controls";
import type { ChannelLike } from "./panels/registry";
import { pixelScale, uniqueTopic, type CameraLayers } from "./panels/wallPlan";
import type { ObjectLink } from "./scene/parse";
import { projectScene, type Projection } from "./scene/projection";
import { useElementSize } from "./useElementSize";
import { BATCH_AT } from "./scene/overlayBatch";
import { OverlayCanvas } from "./OverlayCanvas";

export function ProjectionLayer({ overlay, linkedObject, onLinkObject }: ObjectLink & {overlay:Projection}) {
  const {calib,boxes,lines} = overlay;
  if (!calib) return null;
  if (boxes.length+lines.length>=BATCH_AT) return <OverlayCanvas
    batch={{width:calib.width,height:calib.height,targets:boxes,lines,calibration:overlay.topic}}
    linkedObject={linkedObject} onLinkObject={onLinkObject}/>;
  return <svg className="xv-wireframes" width="100%" height="100%" viewBox={`0 0 ${calib.width} ${calib.height}`}
    preserveAspectRatio="none" data-calibration={overlay.topic} data-overlay-backend="svg">
    {lines.map((l,i)=><line key={i} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke={l.c} strokeWidth={2} opacity={0.9}/>)}
    {boxes.map(({id,channel,x,y,w,h,c},i)=>{
      const active=!!id && linkedObject?.channel===channel && linkedObject.id===id;
      const toggle=id && onLinkObject ? ()=>onLinkObject(active ? null : {id,channel}) : undefined;
      return <rect key={i} x={x} y={y} width={w} height={h} data-entity={id}
        role={toggle ? "button" : undefined} tabIndex={toggle ? 0 : undefined}
        aria-label={id} aria-pressed={toggle ? active : undefined}
        onClick={e=>{e.stopPropagation(); toggle?.();}} onDoubleClick={e=>e.stopPropagation()}
        onKeyDown={e=>{
          if (toggle && (e.key==="Enter" || e.key===" ")) {e.preventDefault(); e.stopPropagation(); toggle();}
        }}
        fill={active ? c : "none"} fillOpacity={0.22} stroke={c} strokeWidth={active ? 4 : 0}>
        <title>{id}</title>
      </rect>;
    })}
  </svg>;
}

interface Presented {ns:number; frame?:string; width:number; height:number}

// Preview images and decoder canvases publish independently of React's UI
// clock. Observe only the tile's actual presentation, including decoder swaps.
function usePresented(prepared?:PreparedImage) {
  const ref=useRef<HTMLDivElement>(null);
  const [frame,show]=useState<Presented>();
  const synchronous=!!prepared;
  useLayoutEffect(()=>{
    if (synchronous) return;
    const element=ref.current!;
    const tile=element.parentElement!;
    const sync=()=>{
      const media=tile.querySelector<HTMLImageElement|HTMLCanvasElement>("[data-media-kind]");
      const timestamp=media?.dataset.logNs ?? media?.dataset.ptsNs;
      const ns=timestamp!=null ? Number(timestamp) : Number(media?.dataset.ptsUs)*1000;
      if (!media || media.hidden || !Number.isFinite(ns)) { show(undefined); return; }
      const width=media instanceof HTMLImageElement ? media.naturalWidth : media.width;
      const height=media instanceof HTMLImageElement ? media.naturalHeight : media.height;
      if (!width || !height) { show(undefined); return; }
      const frame=media.dataset.frameId;
      show(old=>old && old.ns===ns && old.width===width && old.height===height && old.frame===frame
        ? old : {ns,frame,width,height});
    };
    const observer=new MutationObserver(records=>{
      if (records.some(change=>!element.contains(change.target))) sync();
    });
    observer.observe(tile,{subtree:true,childList:true,attributes:true,attributeFilter:["data-pts-us","data-log-ns","data-pts-ns","hidden"]});
    tile.addEventListener("load",sync,true);
    sync();
    return ()=>{observer.disconnect();tile.removeEventListener("load",sync,true);};
  },[synchronous]);
  const current=useMemo(()=>prepared ? {ns:prepared.info.t,frame:prepared.info.frameId,
    width:prepared.image.naturalWidth,height:prepared.image.naturalHeight} : frame,[prepared,frame]);
  return {ref,frame:current};
}

export function WallProjection({ds,channels,topic,layers,fit,prepared,linkedObject,onLinkObject}:ObjectLink & {
  prepared?:PreparedImage;
  ds:DataSource; channels:ChannelLike[]; topic:string; layers:CameraLayers; fit:string;
}) {
  const {ref,frame}=usePresented(prepared);
  const viewport=useElementSize<HTMLDivElement>();
  const epoch=usePanelPackEpoch();
  const {scene,lanes,calibration,frame:cameraFrame}=layers;
  const result=useMemo<{overlay?:Projection; warning?:StringKey}>(()=>{
    if (!frame) return {warning:"panel.waitFirstFrame"};
    if (!scene && !lanes) return {warning:"wall.needLayer"};
    const objects=uniqueTopic(channels,scene), lines=uniqueTopic(channels,lanes);
    const info=uniqueTopic(channels,calibration);
    if (calibration && !info || !objects && !lines) return {warning:"wall.noTopic"};
    const overlay=projectScene({ds,channels,ns:frame.ns,imageTopic:topic,imageFrame:frame.frame,
      calibration:info?.id,scene:objects?.id,lanes:lines?.id,frame:cameraFrame});
    const missing=scene && !objects || lanes && !lines;
    return {overlay,warning:missing ? "wall.noTopic" : overlay.warning};
  },[frame,scene,lanes,calibration,cameraFrame,ds,channels,topic,epoch]);
  const scale=frame ? pixelScale(fit,viewport.width,viewport.height,frame.width,frame.height) : 1;
  return <div className="xv-wall-projection" ref={ref}>
    <div className="xv-wall-projection-viewport" ref={viewport.ref}>
      {frame && result.overlay?.calib && <div className="xv-wall-projection-plane"
        style={{width:frame.width*scale,height:frame.height*scale}} data-projection-ns={frame.ns}>
        <ProjectionLayer overlay={result.overlay} linkedObject={linkedObject} onLinkObject={onLinkObject}/>
      </div>}
    </div>
    <PanelStatus message={result.warning && t(result.warning)}/>
  </div>;
}
