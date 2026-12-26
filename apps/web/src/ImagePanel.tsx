import {seekGeneration} from "./playheadStore";
import {noteMediaContent} from "./gpu/contentFrames";
import {PluginSurface} from "./extensions/PluginSurface";
import { PanelStatus } from "./panels/PanelStatus";
import { TopicSelect } from "./ui/TopicSelect";
import { usePanelPackEpoch, usePanelBinding } from "./panels/controls";
import {SensorOverlay,DepthHeat} from "./SensorOverlay";
import {VideoPanel,type VideoPanelProps} from "./VideoPanel";
import {LiveVideo} from "./LiveVideo";
import type { ObjectLink } from "./scene/parse";
/**
 * Image 面板：图像话题渲染（protobuf 或 ROS 的 CompressedImage：jpeg/png；ROS 的 Image：原始像素）。
 *
 * - ImageSwap decodes the latest Blob once. Display it directly or upload the decoded image for composition.
 *   原始像素由 wasm 写成不压缩的 BMP，浏览器同样原生解码；
 * - 控件：适应/1:1 缩放切换；label 显示 frame_id/format/尺寸；
 * - 与视频面板互补：视频面板走转码轨（GOP 帧表），本面板走消息轨（任意 CompressedImage 话题）。
 */
import { ImageSwap, readImage } from "./imageFetch";
import {mediaPreference, useMediaSurface} from "./gpu/useMediaSurface";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useElementSize } from "./useElementSize";
import { t } from "./i18n";
import { visualFeedback } from "./scene/feedback";
import { Button } from "./ui/Button";
import { prof } from "./perf";
import type { DataSource } from "./datasource";
import { ProjectionLayer } from "./ProjectionLayer";
import { projectScene } from "./scene/projection";
import { calibrationChannel } from "./panels/wallPlan";
import { ensurePacksForChannels } from "./loader";
import { isImageChannel } from "./panels/registry";

export interface ImagePanelProps extends ObjectLink {
  playing?: boolean;
  wallFit?: "cover" | "contain" | "none";
  video?:VideoPanelProps;
  ds: DataSource | null;
  /** 包地址：按需下载选中通道所在轨道的 pack 用 */
  pkgUrl?: string;
  channels: { id: number; topic: string; encoding: string; schemaName?: string }[];
  /** 初始绑定通道（工作台播种）；null = 关闭（面板内选择） */
  channelId: number | null;
  timeNs: number;
  /** 3D 叠加（B8）：把该场景通道的盒/线按相机标定投影到图像上 */
  overlaySceneChannel?: number | null;
  /** 相机标定通道（cameraparams / CameraInfo） */
  calibChannel?: number | null;
  /** 标注颜色（B2 设置）；空 = 默认（画布标注色令牌） */
  annotateColor?: string;
  /** 面板设置（B3）：boxes = 标注框（相对图像显示区域的百分比坐标），随布局持久化 */
  settings?: Record<string, unknown>;
  onSettingChange?: (key: string, value: unknown) => void;
}

interface ImageMessage {
  t: number;
  frameId: string;
  /** 交给浏览器的格式：jpeg / png / bmp（原始像素） */
  format: string;
  size: number;
  base64?: string;
  /** 原始图像（ROS 的 sensor_msgs/Image）的尺寸与像素编码；压缩图为 null */
  width?: number | null;
  height?: number | null;
  pixelEncoding?: string | null;
}

function CompositedImage({image, meta, preference, fit, label, onError}: {
  image: HTMLImageElement; meta: ImageMessage; preference: unknown;
  fit: ImagePanelProps["wallFit"]; label: string; onError: (message: string) => void;
}) {
  const [source] = useState(() => ({}));
  const {canvasKey, canvasRef, present} = useMediaSurface({
    kind: "image", source, preference, current: () => image,
    displayed(canvas) {
      canvas.dataset.frameId = meta.frameId ?? "";
      canvas.dataset.logNs = String(meta.t);
      canvas.dataset.mediaCodec = meta.format;
      canvas.dataset.ptsUs = String(meta.t / 1000);
    },
    error: () => onError(t("media.drawError")),
  });
  useLayoutEffect(() => { present(image); }, [image, present]);
  return <canvas key={canvasKey} ref={canvasRef} role="img" aria-label={label}
    data-media-kind="image" data-media-decoder="native"
    style={{width:"100%", height:"100%", display:"block", objectFit:fit ?? "contain"}} />;
}

export function ImagePanel({ playing = false, wallFit, video, linkedObject, onLinkObject,
  ds,
  pkgUrl,
  channels,
  channelId: initialChannelId,
  timeNs,
  overlaySceneChannel = null,
  calibChannel = null,
  annotateColor = "",
  settings,
  onSettingChange,
}: ImagePanelProps) {
  const dataEpoch = usePanelPackEpoch();
  const [channelId, setChannelId] = usePanelBinding(initialChannelId, "image");
  const prepared = !video && channelId!=null ? ds?.preparedImage?.(channelId,timeNs) : undefined;
  const [decoded, setDecoded] = useState<HTMLImageElement>();
  const url = decoded?.src;
  const preference = mediaPreference(settings?.mediaRenderer);
  const [meta, setMeta] = useState<ImageMessage | null>(null);
  const [error, setError] = useState("");
  const [oneToOne, setOneToOne] = useState(false);
  // 图像标注（B8 补充）：在图像上框选区域。
  // B3：坐标存成相对图像显示区域的百分比（容器缩放跟着缩放），写进面板设置随布局持久化
  const [boxes, setBoxes] = useState<{ x: number; y: number; w: number; h: number }[]>(() => {
    const b = settings?.boxes;
    return Array.isArray(b) ? (b as { x: number; y: number; w: number; h: number }[]) : [];
  });
  const [drawing, setDrawing] = useState<{ x0: number; y0: number; x1: number; y1: number; rw: number; rh: number } | null>(null);
  /** 提交或清空标注框时写回设置（拖动过程不写） */
  const commitBoxes = (next: { x: number; y: number; w: number; h: number }[]) => {
    setBoxes(next);
    onSettingChange?.("boxes", next);
  };
  const [annotMode, setAnnotMode] = useState(false);
  const [heat,heatmap]=useState(false);
  const overlay2D=channels.find(c=>c.id===settings?.overlay2D);
  const bound=channels.find(c=>c.id===channelId);
  const mediaRef=useRef<HTMLDivElement>(null);
  const [videoStamp,setStamp]=useState<number>();
  useEffect(()=>{
    const media=mediaRef.current;
    setStamp(undefined);
    if(!video||!media)return;
    const sync=()=>{
      const canvas=media.querySelector<HTMLCanvasElement>("[data-xv-video] canvas");
      if(canvas?.hidden || !canvas?.dataset.ptsUs) { setStamp(undefined); return; }
      const pts=canvas.dataset.ptsNs!=null ? Number(canvas.dataset.ptsNs) : Number(canvas.dataset.ptsUs)*1000;
      if(!Number.isFinite(pts))return;
      setStamp(pts);
      setImageSize(old=>old.width===canvas.width&&old.height===canvas.height?old:{width:canvas.width,height:canvas.height});
    };
    sync();
    const watch=new MutationObserver(sync);
    watch.observe(media,{subtree:true,childList:true,attributes:true,attributeFilter:["hidden","data-pts-us"]});
    return ()=>watch.disconnect();
  },[!!video,video?.source,video?.trackId]);
  const [swap] = useState(() => new ImageSwap());

  // 按需加载：图像是独立的一种轨道、有自己的 pack；面板里换到另一条轨上的相机时，
  // 图像依赖的资源包由当前面板按需取得。
  const [packEpoch, setPackEpoch] = useState(0);
  useEffect(() => {
    if (!ds || !pkgUrl || channelId === null) return;
    let cancelled = false;
    ensurePacksForChannels(ds, pkgUrl, [channelId]).then((r) => {
      if (!cancelled && r.loadedPacks.length > 0) setPackEpoch((e) => e + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [ds, pkgUrl, channelId]);

  /** 上一次取的是哪个通道的哪一帧（按通道记：换通道后即使时间戳相同也是另一幅图） */
  const videoMessage=ds && (ds.kind==="live" || ds.baseUrl.startsWith("mem:conv/window-")) && channels.find(c=>c.id===channelId && /CompressedVideo$/.test(c.schemaName??""));
  const visibleRef = useRef<{generation:number; logTime:number}|undefined>(undefined);
  const lastFrameRef = useRef<{ channelId: number; logTime: number; generation: number; playing: boolean } | null>(null);
  useLayoutEffect(() => {
    lastFrameRef.current = null;
    visibleRef.current = undefined;
    setDecoded(undefined);
    setMeta(null);
    setDrawing(null);
    setError("");
    return () => swap.clear();
  }, [swap, ds?.baseUrl, channelId, !!videoMessage]);

  // One commit for all cameras. Keep the current image while an unprepared
  // pause/seek is decoded through the normal byte path.
  useLayoutEffect(()=>{
    if (!prepared || channelId==null) return;
    swap.clear();
    const {image,info}=prepared;
    lastFrameRef.current={channelId,logTime:info.t,generation:seekGeneration(),playing};
    visibleRef.current = lastFrameRef.current;
    setDecoded(image);
    setMeta(info);
    setImageSize(old=>old.width===image.naturalWidth && old.height===image.naturalHeight
      ? old : {width:image.naturalWidth,height:image.naturalHeight});
    setError("");
  },[prepared,channelId,swap,ds?.baseUrl,playing]);

  useEffect(() => {
    if (!ds || channelId === null || videoMessage || prepared) return;
    const generation = seekGeneration();
    const fail = (error: unknown) => {
      const previous = visibleRef.current;
      lastFrameRef.current = null;
      setError(String(error).replace(/^Error:\s*/, "").trim().slice(0, 120));
      // Keep the visible frame and its real timestamp on transient sparse misses.
      if (playing && previous?.generation === generation && previous.logTime <= timeNs) return;
      swap.clear();
      visibleRef.current = undefined;
      setDecoded(undefined);
      setMeta(null);
      setDrawing(null);
    };
    try {
      const lt = ds.latest_log_time?.(channelId, timeNs) ?? -1;
      const last = lastFrameRef.current;
      if (last && last.channelId === channelId && lt >= 0 && lt === last.logTime &&
          last.generation === generation && last.playing === playing) return;
      if (lt > timeNs) {
        // The index may clamp to the first *future* sample.
        swap.clear();
        lastFrameRef.current = null;
        visibleRef.current = undefined;
        setDecoded(undefined);
        setMeta(null);
        setDrawing(null);
        return;
      }
      const frame = prof("图像解码", () => readImage(ds, channelId, timeNs)); // i18n-ignore：开发者性能诊断
      swap.show(frame, (_url, info, image) => {
        visibleRef.current = {generation,logTime:info.t};
        setDecoded(image);
        setImageSize(old => old.width === image.naturalWidth && old.height === image.naturalHeight
          ? old : {width: image.naturalWidth, height: image.naturalHeight});
        setMeta(info);
        setError("");
      }, fail, playing ? {source:ds, tick:timeNs} : undefined);
      lastFrameRef.current = { channelId, logTime: lt, generation, playing };
    } catch (error) {
      fail(error);
    }
  }, [dataEpoch, ds, channelId, timeNs, packEpoch, videoMessage, swap, prepared, playing]);

  const viewport = useElementSize<HTMLDivElement>();
  const [imageSize, setImageSize] = useState({ width: 1, height: 1 });
  const scale = Math.max(0,Math.min(viewport.width / imageSize.width, viewport.height / imageSize.height));
  const fitted = wallFit ? {width: viewport.width, height: viewport.height} : oneToOne ? imageSize : { width: imageSize.width * scale, height: imageSize.height * scale };

  const ready = video ? video.frameIndex >= 0 && videoStamp != null : !!url && !!meta;
  const depth = /^(16UC1|32FC1|mono16)$/.test(meta?.pixelEncoding ?? "");
  // Choose by configuration, never by per-frame overlay availability.
  const projectionConfigured = overlaySceneChannel != null && (calibChannel != null || channels.some(calibrationChannel));
  const composite = preference !== "auto" || (!wallFit && (!!overlay2D || projectionConfigured || heat));
  const stamp = video ? videoStamp : meta?.t;
  const overlay = useMemo(()=>{
    if (!ds || !ready || wallFit || stamp==null) return;
    if (calibChannel==null && (!channels.some(calibrationChannel) || overlaySceneChannel==null)) return;
    return projectScene({ds,channels,ns:stamp,imageTopic:bound?.topic ?? "",imageFrame:meta?.frameId,
      calibration:calibChannel ?? undefined,scene:overlaySceneChannel ?? undefined});
  },[ds,channels,ready,wallFit,stamp,meta?.frameId,bound?.topic,calibChannel,overlaySceneChannel,dataEpoch,packEpoch]);
  const calib = overlay?.calib ?? null;
  const missing = error ? visualFeedback(error) : overlay?.warning && t(overlay.warning);
  return (
    <div className="xv-image-panel" style={{ position: "relative", background: "var(--xv-bg)", height: "100%", minHeight: 0, "--xv-annotate-color": annotateColor || undefined } as React.CSSProperties}>
      <div ref={viewport.ref} style={{ width: "100%", height: "100%", overflow: "auto", display: "grid", placeItems: "safe center" }}>
        {videoMessage && <LiveVideo mediaRenderer={preference} source={ds!} timeNs={timeNs} packEpoch={packEpoch} id={videoMessage.id} encoding={videoMessage.encoding??""}/>}
        {!videoMessage && (url||video) && (
          <div
            ref={mediaRef}
            style={{ position: "relative", width: fitted.width, height: fitted.height }}
            onMouseDown={(e) => {
              if (!ready || !annotMode) return;
              const r = e.currentTarget.getBoundingClientRect();
              setDrawing({ x0: e.clientX - r.left, y0: e.clientY - r.top, x1: e.clientX - r.left, y1: e.clientY - r.top, rw: r.width, rh: r.height });
            }}
            onMouseMove={(e) => {
              if (!drawing) return;
              const r = e.currentTarget.getBoundingClientRect();
              setDrawing({ ...drawing, x1: e.clientX - r.left, y1: e.clientY - r.top, rw: r.width, rh: r.height });
            }}
            onMouseUp={() => {
              if (!drawing) return;
              const x = Math.min(drawing.x0, drawing.x1);
              const y = Math.min(drawing.y0, drawing.y1);
              const w = Math.abs(drawing.x1 - drawing.x0);
              const h = Math.abs(drawing.y1 - drawing.y0);
              if (w > 4 && h > 4 && drawing.rw > 0 && drawing.rh > 0) {
                commitBoxes([
                  ...boxes,
                  { x: x / drawing.rw, y: y / drawing.rh, w: w / drawing.rw, h: h / drawing.rh },
                ]);
              }
              setDrawing(null);
            }}
          >
            {video ? <VideoPanel {...video} mediaRenderer={preference} />
              : composite && decoded && meta
                ? <CompositedImage image={decoded} meta={meta} preference={preference} fit={wallFit}
                    label={bound?.topic || t("panel.image")} onError={setError}/>
                : <img data-frame-id={meta?.frameId} data-log-ns={meta?.t} data-pts-us={meta ? meta.t / 1000 : undefined}
                    data-media-kind="image" data-media-backend="native" data-media-decoder="native" data-media-codec={meta?.format}
                    src={url} alt={bound?.topic || t("panel.image")} draggable={false}
                    onLoad={({currentTarget: el}) => {
                      el.dataset.mediaFrames = String(Number(el.dataset.mediaFrames ?? 0) + 1); noteMediaContent(el);
                    }}
                    style={{width:"100%", height:"100%", display:"block", objectFit:wallFit ?? "contain"}}
                  />}
            {heat&&bound&&ds&&meta&&/^(16UC1|32FC1|mono16)$/.test(meta.pixelEncoding??"")&&<DepthHeat key={bound.id} ds={ds} ch={bound} time={meta.t} calib={calib}/>}
            {ready&&!wallFit&&<PluginSurface kind="imageOverlays" panel="image" topic={bound?.topic} source={pkgUrl??""}
              timeNs={stamp??timeNs} width={imageSize.width} height={imageSize.height}/>}
            {ready&&ds&&overlay2D&&!annotMode&&<SensorOverlay ds={ds} ch={overlay2D} time={videoStamp??meta?.t??timeNs} width={imageSize.width} height={imageSize.height} linkedObject={linkedObject} onLinkObject={onLinkObject}/>}
            {overlay && <ProjectionLayer overlay={overlay} linkedObject={linkedObject} onLinkObject={annotMode ? undefined : onLinkObject}/>}
            {ready && boxes.map((b, i) => (
              <div
                key={i}
                className="xv-annotate-box"
                style={{ position: "absolute", left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%`, border: "1px solid var(--xv-annotate-color, var(--xv-canvas-annotate))", background: "color-mix(in srgb, var(--xv-annotate-color, var(--xv-canvas-annotate)) 12%, transparent)" }}
              />
            ))}
            {drawing && (
              <div
                style={{
                  position: "absolute",
                  left: Math.min(drawing.x0, drawing.x1),
                  top: Math.min(drawing.y0, drawing.y1),
                  width: Math.abs(drawing.x1 - drawing.x0),
                  height: Math.abs(drawing.y1 - drawing.y0),
                  border: "1px dashed var(--xv-annotate-color, var(--xv-canvas-annotate))",
                }}
              />
            )}
          </div>
        )}
        {wallFit && <PanelStatus className="xv-wall-error" message={error && t("wall.decode")} detail={missing}/>}
        {!videoMessage && !video && !url && !error && channelId === null && (
          <span style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "var(--xv-space-4)", color: "var(--xv-text-faint)", fontSize: "var(--xv-font-size-sm)" }}>
            {t("panel.waitForImage")}
            <span style={{ fontSize: "var(--xv-font-size-2xs)" }}>{t("panel.waitForImageHint")}</span>
          </span>
        )}
      </div>
      <div className="xv-canvas-toolbar xv-canvas-toolbar--passive">
        {!video&&<TopicSelect
          className="xv-select"
          value={channelId ?? ""}
          onChange={(e) => setChannelId(e.target.value === "" ? null : Number(e.target.value))}
          title={t("panel.imageChannelTitle")}
          data-image-channel
        >
          <option value="">{t("panel.imageOff")}</option>
          {channels.filter(isImageChannel).map((c) => (
            <option key={c.id} value={c.id}>
              {c.topic}
            </option>
          ))}
        </TopicSelect>}
        <Button disabled={!ready} icon="box" active={annotMode} aria-pressed={annotMode} onClick={() => setAnnotMode((v) => !v)} title={t("image.annotateTitle")}>
          {t("image.annotate")}{boxes.length > 0 ? ` ${boxes.length}` : ""}
        </Button>
        {boxes.length > 0 && <Button disabled={!ready} icon="eraser" onClick={() => commitBoxes([])} title={t("image.clearTitle")}>{t("image.clear")}</Button>}
        <Button
          disabled={!ready}
          icon="expand"
          active={oneToOne}
          aria-pressed={oneToOne}
          onClick={() => setOneToOne((v) => !v)}
          title={oneToOne ? t("image.oneToOneTitle") : t("image.fitTitle")}
        >
          {oneToOne ? "1:1" : t("image.fit")}
        </Button>
        {!video && <Button active={heat} disabled={!ready || !depth} onClick={()=>heatmap(!heat)}>{t("lab.heat")}</Button>}
      </div>
      {!wallFit && <div className="xv-image-footer">
        {overlay && calib && (
          <span className="xv-note xv-note--ok" title={t("image.calibTitle", {
            w: calib.width, h: calib.height, fx: calib.k[0].toFixed(1),
            source: {corpus:"cameraparamsbev",camerainfo:"sensor_msgs/CameraInfo",foxglove:"foxglove.CameraCalibration"}[calib.source],
          })}>
            {t("image.overlay3d")} {overlay.boxes.length + overlay.lines.length}
          </span>
        )}
        <span className="xv-canvas-note xv-image-meta">
          {meta
            ? `${meta.frameId || "−"} · ${meta.format}${
                meta.pixelEncoding ? t("image.metaSize", { enc: meta.pixelEncoding, w: meta.width, h: meta.height }) : ""
              } · ${meta.size < 1024 ? `${meta.size}B` : `${(meta.size / 1024).toFixed(0)}KB`}`
            : ""}
        </span>
        <PanelStatus message={missing} />
      </div>}
    </div>
  );
}
