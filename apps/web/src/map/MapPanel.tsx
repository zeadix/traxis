import {PluginSurface} from "../extensions/PluginSurface";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { targetKey, type TargetTrack } from "../scene/trackLinks";
import type { ObjectRef } from "../scene/parse";
import type { PlotPanelProps } from "../PlotPanel";
import { useElementSize } from "../useElementSize";
import { subscribeTheme, themeColor } from "../theme";
import { getLocale, t } from "../i18n";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { useDevices } from "../pro/context";
import { useSeries } from "../pro/read";
import {isProvider,wmts,providerDocs} from "./providers";
import {ProviderSettings} from "./ProviderSettings";
import { useProviders,baseKind, BaseOptions, MapTopic, type MapControlsProps } from "./MapControls";
import { trackHealth, nextBreak, coordSystems, degrees, distanceMeters, gapSeconds, mapSources, speedMps, stale, system } from "./config";
import { drawGrid, drawNavigation, drawTracks, mapPoints, scaleText } from "./draw";
import { hitMarker, navLayers, overlaySources } from "./navigation";
import { convertCoord, fitMap, mapProjection, nearestTrackHit, simplifyTrack, type MapView, type TrackHit } from "./geo";
import { gpsAt, gpsIndex, gpsWindowNs, type GpsTrack } from "./gps";
import { useGpsTracks } from "./gpsTrack";
import { localTiles, tileCredit, tileCreditUrl, TileLayer, validTileTemplate, type TileOptions } from "./tiles";

type Props=MapControlsProps & Pick<PlotPanelProps,"ds"|"t0"|"t1"|"worker"|"onSeek"> & {
  timeNs:number; targetReports?:TargetTrack[]; activeTarget?:TargetTrack; onTarget?:(object:ObjectRef|null)=>void;
};

const MapSettings=lazy(()=>import("./MapSettings"));
const noTargets:TargetTrack[]=[];
const empty:MapView={lat:0,lon:0,zoom:2,bearing:0};
const none:Record<string,unknown>={};
const feedback={fields:"map.fields",missing:"map.missing",read:"map.read",invalid:"map.invalid"} as const;

function statusText(track:GpsTrack,ready:boolean,lost:boolean) {
  if (lost) return t("map.stale");
  if (ready) return t("map.ready");
  if (track.error) return t(feedback[track.error]);
  return track.loading ? t("map.loading") : t("map.wait");
}
const value=(v:number|undefined,unit:string,digits=1)=>v===undefined?"—":v.toFixed(digits)+unit;

export default function MapPanel({win,ds,channels,timeNs,t0,t1,worker,onSeek,bind,set,targetReports=noTargets,activeTarget,onTarget}:Props) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const {ref,width,height}=useElementSize<HTMLDivElement>();
  const s=win.settings ?? none;
  const rows=useMemo(()=>mapSources(win,channels),[win.bindId,s,channels]);
  const bindings=useMemo(()=>rows.map(row=>row.binding),[rows]);
  const [overview,setOverview]=useState(false);
  const tracks=useGpsTracks({ds,channels,bindings,timeNs,t0,t1,worker,overview});
  const gap=gapSeconds(s.mapGap)*1e9;
  const kind=baseKind(s.mapBase);
  const output=kind==="local" || kind==="custom" || kind==="none" ? system(s.mapCRS) : "wgs84";
  const paths=useMemo(()=>tracks.map(track=>mapPoints(track,output,gap)),[tracks,output,gap]);
  const primary=tracks[0], current=gpsAt(primary.points,timeNs);
  const health=useMemo(()=>trackHealth(primary.points,gap),[primary.points,gap]);
  const next=nextBreak(health.breaks,timeNs);
  const lost=stale(current,timeNs,gap);
  const state=current ? (lost ? "stale":"ready") : primary.loading ? "loading" :
    primary.error && primary.error!=="missing" ? "error":"missing";
  const angle=degrees(current,rows[0]);
  const [manual,move]=useState<MapView|null>(null);
  const follows=s.mapFollow===true;
  const oriented=s.mapHeading===true;
  const center=gpsAt(paths[0],timeNs);
  const {active,choose}=useDevices();
  const nav=useMemo(()=>overlaySources(channels,rows[0].ch,s),[channels,rows,s]);
  const selected=active[nav.group]??"";
  const lang = getLocale();
  const {data,history}=useSeries(ds??undefined,nav.pool,win.bindId,s,t0,timeNs,nav.ais);
  const overlay=useMemo(()=>navLayers(data,history,(timeNs-t0)/1e9,s,output,gap/1e9),
    [data,history,timeNs,t0,s,output,gap,lang]);
  const route=useMemo(()=>activeTarget?.route.map(p=>({...p,...convertCoord(p,"wgs84",output),breakBefore:p.breakBefore===true}))??[],
    [activeTarget,output]);
  const bounds=useMemo(()=>fitMap([...paths.flat(),...route],width,height),[paths,route,width,height]);
  const fitted=useMemo(()=>{
    if(!overlay.markers.length)return bounds;
    if(!bounds)return fitMap(overlay.markers,width,height);
    // Keep the own-track view stable when moving targets fit. Expand only
    // as needed, without scanning a long GPS track again on each AIS update.
    const proj=mapProjection(bounds,width,height);
    let factor=1;
    for(const marker of overlay.markers){
      const {x,y}=proj.project(marker);
      factor=Math.max(factor,Math.abs(x-width/2)/Math.max(width/8,width/2-36),
        Math.abs(y-height/2)/Math.max(height/8,height/2-36));
    }
    return factor===1?bounds:{...bounds,zoom:Math.max(0,bounds.zoom-Math.log2(factor))};
  },[bounds,width,height,overlay.markers]);
  const bearing=oriented ? angle ?? 0 : 0;
  const view=useMemo(()=>{
    const base=manual ?? fitted ?? empty;
    return follows && center ? {lat:center.lat,lon:center.lon,zoom:manual?.zoom ?? Math.max(16,base.zoom),bearing} : {...base,bearing};
  },[manual,fitted,center,follows,bearing]);
  const projection=useMemo(()=>mapProjection(view,width,height),[view,width,height]);
  const level=Math.ceil(view.zoom);
  const indices=useMemo(()=>paths.map(p=>simplifyTrack(p,level)),[paths,level]);
  const routeLod=useMemo(()=>simplifyTrack(route,level).map(i=>route[i]),[route,level]);
  const routeSample=gpsAt(route,timeNs);
  const routeId=activeTarget && targetKey(activeTarget.object);
  const routeCurrent=routeSample && activeTarget && timeNs-routeSample.t<=activeTarget.gapNs &&
    timeNs<((routeSample).invalidAfter??Infinity) ? routeSample : undefined;
  const trackLinks=useMemo(()=>targetReports.filter(entry=>entry.route.length>0),[targetReports]);
  const scale=scaleText(projection.metersPerPixel);
  const limited=!!ds?.windowSeries || ds?.kind==="live";
  const windowed=limited || (!overview && t1-t0>gpsWindowNs);
  const resetView=()=>{
    move(null);
    setOverview(!limited);
    if(follows) set("mapFollow",false);
    if(oriented) set("mapHeading",false);
  };
  useLayoutEffect(()=>move(null),[rows[0].ch?.id,output]);

  // Authority to contact a tile host and access to local files never enter a layout.
  const [layers,showLayers]=useState(false);
  const [permission,allow]=useState("");
  const [files,load]=useState<Map<string,File>>();
  const file=useRef<HTMLInputElement>(null);
  const popover=useRef<HTMLDivElement>(null);
  const template=typeof s.mapTemplate==="string" ? s.mapTemplate.trim() : "";
  const installed=useProviders();
  const provider=isProvider(kind)?kind:null;
  const ready=!!provider&&installed.includes(provider);
  const [tk,changeTk]=useState("");
  const [imagery,setImagery]=useState(false);
  const tdt=kind==="tianditu";
  const remote=kind!=="none" && kind!=="local" && (!provider||tdt&&ready);
  useEffect(()=>{if(!tdt||!ready){changeTk("");allow("");}},[tdt,ready]);
  const [base,labels]=wmts(tk,imagery);
  const request=kind==="custom" ? kind+":"+template : kind;
  const enabled=!remote || permission===request;
  const valid=tdt?!!tk.trim():kind!=="custom" || validTileTemplate(template);
  const options=useMemo<TileOptions>(()=>({
    kind:enabled && fitted ? (isProvider(kind)?tdt&&ready&&valid?"custom":"none":kind):"none",
    template:tdt?base:template, labels:tdt?labels:undefined,files,
    reuse:s.mapTileCache!==false,
    opacity:typeof s.mapOpacity==="number" ? s.mapOpacity/100 : .9,
  }),[enabled,!!fitted,kind,template,files,s.mapOpacity,s.mapTileCache,tdt,ready,valid,base,labels]);
  const [tiles]=useState(()=>new TileLayer());
  const [tileError,report]=useState(false);
  const [revision,redraw]=useReducer((n:number)=>n+1,0);
  useEffect(()=>subscribeTheme(()=>redraw()),[]);
  useEffect(()=>()=>tiles.dispose(),[tiles]);
  useEffect(()=>{allow("");changeTk("");},[request,ds]);
  useEffect(()=>{
    if(!layers) return;
    const close=(e:PointerEvent)=>{
      if(e.target instanceof Element && !e.target.closest("[data-map-layers], .xv-topic-popup") && !popover.current?.contains(e.target)) showLayers(false);
    };
    document.addEventListener("pointerdown",close);
    return ()=>document.removeEventListener("pointerdown",close);
  },[layers]);

  useLayoutEffect(()=>{
    const el=canvas.current;
    const ctx=el?.getContext("2d");
    if(!el || !ctx || !width || !height) {tiles.dispose();return;}
    const ratio=window.devicePixelRatio || 1;
    const w=Math.round(width*ratio),h=Math.round(height*ratio);
    if(el.width!==w || el.height!==h) {el.width=w;el.height=h;}
    ctx.setTransform(ratio,0,0,ratio,0,0);
    ctx.fillStyle=themeColor("--xv-canvas-bg");
    ctx.fillRect(0,0,width,height);
    drawGrid(ctx,projection,width,height);
    const result=tiles.draw(ctx,view,width,height,options,redraw);
    const failed=!!result.failed || result.invalid;
    if(failed!==tileError) report(failed);
    if(overlay.markers.length||overlay.footprint.length)drawNavigation(ctx,projection,overlay,selected);
    drawTracks(ctx,projection,paths,indices,rows,timeNs,t0,t1,gap,s);
    if(routeId && routeLod.length) drawNavigation(ctx,projection,{
      route:[],footprint:[],trails:new Map([[routeId,routeLod]]),
      markers:routeCurrent ? [{...routeCurrent,id:routeId,label:activeTarget!.object.id,type:"ship"}] : [],
    },routeId);
  },[width,height,view,projection,paths,indices,rows,timeNs,t0,t1,gap,s,options,tiles,revision,tileError,overlay,selected,routeId,routeLod,routeCurrent,activeTarget]);

  function zoom(delta:number,x=width/2,y=height/2) {
    if(fitted) move(follows ? projection.zoomAt(delta) : projection.zoomAt(delta,x,y));
  }
  const wheel=useRef(zoom);
  wheel.current=zoom;
  useEffect(()=>{
    const el=canvas.current!;
    const handle=(e:WheelEvent)=>{
      e.preventDefault();
      wheel.current(-Math.sign(e.deltaY)*.5,e.offsetX,e.offsetY);
    };
    el.addEventListener("wheel",handle,{passive:false});
    return ()=>el.removeEventListener("wheel",handle);
  },[]);
  const drag=useRef<{x:number;y:number;pan:typeof projection.pan;moved:boolean}|null>(null);
  function seek(x:number,y:number) {
    const marker=hitMarker(projection,overlay,x,y);
    if(marker){choose(nav.group,marker);return;}
    if(activeTarget && route.length){
      const hit=nearestTrackHit(route,projection,x,y,12,gpsIndex(route,timeNs));
      if(hit){onTarget?.(activeTarget.object);onSeek?.(hit.t);return;}
    }
    let best:TrackHit|null=null;
    for(const points of paths) {
      const hit=nearestTrackHit(points,projection,x,y,12,gpsIndex(points,timeNs));
      if(hit && (s.mapFuture!==false || hit.t<=timeNs) && (!best || hit.distance<best.distance)) best=hit;
    }
    if(best) onSeek?.(best.t);
  }
  const message=statusText(primary,!!current,lost);
  const tileNotice=kind==="local" && !files?.size ? t("map.needFiles") : !enabled ? t("map.blocked") :
    tileError ? t("map.tileError") : "";
  const credit=tdt&&options.kind==="custom"?t("map.tianditu"):tileCredit(options.kind);
  const fitLabel=limited ? t("map.fitWindow") : t("map.fit");
  const mode=s.mapColor;
  const legend=mode==="speed" ? "0 · 5 · 10 · 15 · ≥20 m/s" : mode==="quality" ? "0 · 1 · 2 · 3 · ≥4" : mode==="time" ? "0 – 100%" : "";
  const headingLabel=oriented ? t("map.north") : t("map.up");
  const navLabel=nav.ais?t("map.ships"):t("map.mission");
  return <div className="xv-map" data-map-state={state} data-map-count={primary.points.length}
    data-map-target={routeId} data-map-target-points={route.length} data-map-markers={overlay.markers.length} data-map-trails={overlay.trails.size} data-map-footprint={overlay.footprint.length}
    onKeyDown={e=>{if(e.key==="Escape" && layers){e.stopPropagation();showLayers(false);}}}>
    <div className="xv-map-bar">
      <MapTopic row={rows[0]} channels={channels} bind={bind}/>
      <div className="xv-map-buttons">
        <Button icon="follow" variant="ghost" active={follows} aria-pressed={follows} disabled={!current && !follows}
          data-map-follow="" title={t("map.follow")} aria-label={t("map.follow")} onClick={()=>set("mapFollow",!follows)}/>
        <Button icon="expand" variant="ghost" disabled={!fitted && (!rows[0].ch || !windowed || limited)} title={fitLabel} aria-label={fitLabel} data-map-fit="" onClick={resetView}/>
        <Button icon="compass" variant="ghost" active={oriented} aria-pressed={oriented} disabled={angle===undefined && !oriented}
          data-map-north="" title={angle===undefined ? t("map.noHeading") : headingLabel} aria-label={headingLabel}
          onClick={()=>set("mapHeading",!oriented)}/>
      </div>
      <Button icon="layers" variant="ghost" active={layers} aria-expanded={layers} data-map-layers=""
        title={t("map.layers")} aria-label={t("map.layers")} onClick={()=>showLayers(!layers)}/>
    </div>
    <div className="xv-map-view" ref={ref}>
      <PluginSurface kind="mapLayers" panel="map" source={ds?.baseUrl??""} topic={rows[0].ch?.topic}
        timeNs={timeNs} projection={projection} width={width} height={height} crs={output}/>
      <canvas ref={canvas} data-map-canvas="" tabIndex={0} aria-label={t("map.keys")} title={t("map.keys")}
        data-zoom={view.zoom} data-lat={view.lat} data-lon={view.lon} data-bearing={view.bearing}
        onKeyDown={e=>{
          if(!fitted) return;
          if(e.key==="+" || e.key==="=") zoom(1);
          else if(e.key==="-") zoom(-1);
          else if(e.key==="Home") resetView();
          else if(e.key==="ArrowLeft" || e.key==="ArrowRight") {
            const points=primary.points;
            const target=points[gpsIndex(points,timeNs)+(e.key==="ArrowLeft" ? -1 : 1)];
            if(target) onSeek?.(target.t);
          } else return;
          e.stopPropagation();e.preventDefault();
        }}
        onPointerDown={e=>{
          if(!fitted || e.button!==0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current={x:e.clientX,y:e.clientY,pan:projection.pan,moved:false};
        }}
        onPointerMove={e=>{
          const start=drag.current;
          if(!start) return;
          const dx=e.clientX-start.x,dy=e.clientY-start.y;
          if(!start.moved && Math.hypot(dx,dy)<4) return;
          if(!start.moved && follows) set("mapFollow",false);
          start.moved=true;move(start.pan(dx,dy));
        }}
        onPointerUp={e=>{
          if(drag.current && !drag.current.moved) seek(e.nativeEvent.offsetX,e.nativeEvent.offsetY);
          drag.current=null;
        }}
        onLostPointerCapture={()=>{drag.current=null;}}/>
      <div className="xv-map-tools">
        <span className="xv-map-compass" title={t("map.north")}>
          <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
            <g transform={"rotate("+(-bearing)+" 12 12)"}><path d="M12 1 17 15 12 12 7 15Z" fill="currentColor"/>
              <path d="M12 23 17 15 12 12 7 15Z" fill="var(--xv-text-dim)"/></g>
          </svg>
        </span>
        <Button icon="plus" variant="ghost" title={t("map.in")} aria-label={t("map.in")} disabled={!fitted || view.zoom>=22} onClick={()=>zoom(1)}/>
        <Button icon="minus" variant="ghost" title={t("map.out")} aria-label={t("map.out")} disabled={!fitted || view.zoom<=0} onClick={()=>zoom(-1)}/>
      </div>
      <div className="xv-map-meta">
        <span className="xv-map-scale"><svg width={scale.pixels} height="6"><path d={"M1 0V5H"+(scale.pixels-1)+"V0"} fill="none" stroke="currentColor"/></svg>{scale.label}</span>
        <span>{coordSystems[output]}</span>
        {windowed && <span title={t("map.windowHint")}>{t("map.window")}</span>}
        {credit && <a target="_blank" rel="noopener noreferrer" href={tdt?providerDocs.tianditu:tileCreditUrl(options.kind)}>{credit}</a>}
      </div>
      <div className="xv-map-notices">
        {trackLinks.length>0 && <select className="xv-select" data-map-target-select="" aria-label={t("ux.selection")}
          value={trackLinks.some(entry=>targetKey(entry.object)===routeId)?routeId:""}
          onChange={e=>onTarget?.(trackLinks.find(entry=>targetKey(entry.object)===e.currentTarget.value)?.object??null)}>
          <option value="">{t("ux.selection")}</option>
          {trackLinks.map(entry=><option key={targetKey(entry.object)} value={targetKey(entry.object)}>{entry.object.id}</option>)}
        </select>}
        {(nav.ais||nav.mission&&s.mapMission!==false)&&<select className="xv-select" aria-label={navLabel}
          data-map-selection="" disabled={!overlay.markers.length} title={navLabel}
          value={overlay.markers.some(mark=>mark.id===selected)?selected:""}
          onChange={e=>choose(nav.group,e.currentTarget.value)}>
          <option value="">{nav.ais?"AIS":t("map.waypoint")} · {overlay.markers.filter(mark=>mark.type!=="home").length}</option>
          {overlay.markers.map(mark=><option key={mark.id} value={mark.id}>{mark.label}</option>)}
        </select>}
        {tileNotice && <button type="button" onClick={()=>showLayers(true)}>{tileNotice}</button>}
        {legend && <span><i/>{legend}</span>}
      </div>
      <div className="xv-map-placeholder" hidden={!!fitted}><Icon name="map" size={28}/>{message}</div>
    </div>
    {rows.length>1 && <div className="xv-map-comparison" data-map-comparison="">
      {rows.map((row,i)=>{
        const point=gpsAt(tracks[i].points,timeNs);
        const expired=stale(point,timeNs,gap);
        const delta=i && current && point && !lost && !expired ? distanceMeters(current,point) : undefined;
        return <span key={i} title={row.ch?.topic}>
          <b className={"xv-map-swatch source-"+i}>{i+1}</b>
          <span>{row.ch?.topic || t("map.choose")}</span>
          <em data-map-distance={delta}>{!point || expired ? statusText(tracks[i],!!point,expired) :
            i ? "Δ "+value(delta," m",2) : t("map.primary")}</em>
        </span>;
      })}
    </div>}
    <div className="xv-map-footer" data-map-readout="" data-lat={current?.lat} data-lon={current?.lon}>
      <span className="xv-map-health" title={message}>{message}</span>
      <span title="WGS 84">{value(current?.lat,"°",6)} · {value(current?.lon,"°",6)}</span>
      <span>{t("map.alt")} {value(current?.alt," m")}</span>
      <span>{t("map.speed")} {value(speedMps(current,rows[0])," m/s")}</span>
      <span>{t("map.heading")} {value(angle,"°")}</span>
      <span>{t("map.accuracy")} {value(current?.accuracy," m")}</span>
      <span>{t("map.quality")} {value(current?.quality,"",0)}</span>
      <span>{t("map.invalidCount")} {primary.invalid}</span>
      <span>{t("map.duplicates")} {health.duplicates}</span>
      <span>{t("map.length")} {value(health.meters," m",1)}</span>
      <Button size="sm" variant="ghost" disabled={next===undefined || !onSeek}
        onClick={()=>{if(next!==undefined) onSeek?.(next);}}>{t("map.nextBreak")} ({health.breaks.length})</Button>
    </div>
    {(layers||provider) && <div hidden={!layers} ref={popover} className="xv-map-layers" role="group" aria-label={t("map.layers")}>
      <div className="xv-map-heading"><strong>{t("map.layers")}</strong>
        <Button icon="close" variant="ghost" aria-label={t("map.close")} onClick={()=>showLayers(false)}/></div>
      {win.type==="version" ? <Suspense fallback={t("map.loading")}>
        <MapSettings win={win} set={set} bind={bind} channels={channels}/>
      </Suspense> : <BaseOptions win={win} set={set}/>}
      {provider&&<ProviderSettings source={ds} settings={s} set={set} key={provider+":"+rows[0].ch?.id} preview={layers?null:canvas.current?.parentElement} provider={provider} installed={ready} point={!lost?current:undefined}
        center={fitted?view:undefined} zoom={view.zoom} tk={tk} setTk={v=>{changeTk(v);allow("");}} imagery={imagery} setImagery={setImagery}/>}
      {remote && <>
        <p>{kind==="satellite" ? t("map.nasa")+" " : ""}{valid||tdt ? t("map.consent") : t("map.badUrl",{z:"{z}",x:"{x}",y:"{y}"})}</p>
        <Button data-map-enable="" icon={enabled?"stop":"link"} disabled={!valid} onClick={()=>allow(enabled?"":request)}>
          {enabled ? t("map.disable") : t("map.enable")}
        </Button>
      </>}
      {kind==="local" && <>
        <input type="file" hidden multiple ref={file} {...{webkitdirectory:""}} onChange={e=>{
          if(e.target.files?.length) load(localTiles(e.target.files));
          e.target.value="";
        }}/>
        <Button icon="map" onClick={()=>file.current?.click()}>{t("map.files")}</Button>
        <p>{t("map.xyz")} · {files?.size ?? 0}</p>
      </>}
      {kind==="none" && <p>{t("map.offline")}</p>}
    </div>}
  </div>;
}
