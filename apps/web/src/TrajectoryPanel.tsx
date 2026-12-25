import { PanelStatus } from "./panels/PanelStatus";
import { TopicSelect } from "./ui/TopicSelect";
import { usePanelPackEpoch, usePanelBinding } from "./panels/controls";
/**
 * 轨迹图面板（Map 降级版）：世界系 2D 俯视——轨迹折线 + 目标框 + 栅格 + 播放头位置。
 * 不依赖地理底图服务，用于泊车/规划复盘。
 */
import { getLocale, t } from "./i18n";
import { visualFeedback } from "./scene/feedback";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DataSource } from "./datasource";
import { INSTANCE_STRIDE, parseSceneUpdate, type ParsedScene } from "./scene/parse";
import { isRosSceneChannel, rosToEntities } from "./ros/scene";
import { ensurePacksForChannels } from "./loader";
import { themeColor } from "./theme";

export interface TrajectoryPanelProps {
  ds: DataSource | null;
  /** 包地址：按需下载选中通道所在轨道的 pack 用 */
  pkgUrl?: string;
  channels: { id: number; topic: string; encoding: string; kind?: string; schemaName?: string; recommendedPanel?: string }[];
  timeNs: number;
  t0: number;
  /** 面板设置（J9 底图参数随布局持久化） */
  settings?: Record<string, unknown>;
  onSettingChange?: (key: string, value: unknown) => void;
}

/** J9 瓦片底图参数：本地系原点的经纬度锚 + zoom + 不透明度 + URL 模板。
 *  世界系是米制 ENU（x 东 / y 北），锚点把 (0,0) 映到地表一点即可叠加真实地图。 */
export interface BaseMapSettings {
  enabled: boolean;
  lat: number;
  lon: number;
  zoom: number;
  opacity: number;
  /** slippy 模板，{z}/{x}/{y} 占位；默认 OSM 瓦片（外网可用时） */
  template: string;
}

const DEFAULT_BASEMAP: BaseMapSettings = {
  enabled: false,
  lat: 31.2304,
  lon: 121.4737,
  zoom: 18,
  opacity: 0.6,
  template: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
};

interface Box2D {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

interface Polyline2D {
  pts: [number, number][];
  color: string;
}

/** 某一时刻的场景：ROS 标准消息与自定义 JSON 走同一个解析（适配器出实体 → parseSceneUpdate）。 */
function loadScene(ds: DataSource, channels: TrajectoryPanelProps["channels"], channelId: number, timeNs: number): ParsedScene {
  if (isRosSceneChannel(channels.find((c) => c.id === channelId))) {
    if (!ds.ros_decode_message) throw new Error(t("traj.rosUnavailable"));
    const decoded = JSON.parse(ds.ros_decode_message(channelId, timeNs));
    return parseSceneUpdate({ entities: rosToEntities(decoded) } as never);
  }
  const m = JSON.parse(ds.raw_message(channelId, timeNs));
  const data = Uint8Array.from(atob(m.base64), (c) => c.charCodeAt(0));
  return parseSceneUpdate(JSON.parse(new TextDecoder().decode(data)));
}

/** 场景里的折线（俯视：取每个顶点的 x、y），首尾相接的线段合并成一条。 */
function polylinesOf(scene: ParsedScene): Polyline2D[] {
  // 从 lines 流取（每 2 点一段）
  const d = scene.lines.vertexData;
  const segs: Polyline2D[] = [];
  let cur: [number, number][] = [];
  let curColor = "";
  for (let i = 0; i + 1 < scene.lines.vertexCount; i += 2) {
    const o = i * 7;
    const c = `rgb(${Math.round(d[o + 3] * 255)},${Math.round(d[o + 4] * 255)},${Math.round(d[o + 5] * 255)})`;
    const a: [number, number] = [d[o], d[o + 1]];
    const b: [number, number] = [d[o + 7], d[o + 8]];
    // 相邻段首尾相接则合并为折线
    const last = cur[cur.length - 1];
    if (last && Math.abs(last[0] - a[0]) < 1e-6 && Math.abs(last[1] - a[1]) < 1e-6 && c === curColor) {
      cur.push(b);
    } else {
      if (cur.length > 1) segs.push({ pts: cur, color: curColor });
      cur = [a, b];
      curColor = c;
    }
  }
  if (cur.length > 1) segs.push({ pts: cur, color: curColor });
  return segs;
}

/** 场景里的方块：cubes 实例的中心 + 尺寸（不透明、半透明两桶都算）。 */
function boxesOf(scene: ParsedScene): Box2D[] {
  const bs: Box2D[] = [];
  for (const set of [scene.meshes.cube.opaque, scene.meshes.cube.transparent]) {
    const cd = set.vertexData;
    for (let k = 0; k < set.count; k++) {
      const o = k * INSTANCE_STRIDE;
      bs.push({
        x: cd[o + 9],
        y: cd[o + 10],
        w: Math.abs(cd[o + 12]),
        h: Math.abs(cd[o + 13]),
        color: `rgb(${Math.round(cd[o + 15] * 255)},${Math.round(cd[o + 16] * 255)},${Math.round(cd[o + 17] * 255)})`,
      });
    }
  }
  return bs;
}

export function TrajectoryPanel({ ds, pkgUrl, channels, timeNs, t0, settings, onSettingChange }: TrajectoryPanelProps) {
  const lang = getLocale();
  const dataEpoch = usePanelPackEpoch();
  // J9 底图状态（设置持久化；无 onSettingChange 时退化为本地 state）
  const basemap: BaseMapSettings = { ...DEFAULT_BASEMAP, ...((settings?.basemap as Partial<BaseMapSettings>) ?? {}) };
  const setBasemap = (next: Partial<BaseMapSettings>) => {
    // 模板/zoom 变了 → 瓦片缓存全清（旧图对新源无效）
    if (next.template !== undefined || next.zoom !== undefined) tilesRef.current.clear();
    const merged = { ...basemap, ...next };
    if (onSettingChange) onSettingChange("basemap", merged);
    else setBasemapLocal(merged);
  };
  const [basemapLocal, setBasemapLocal] = useState<BaseMapSettings>(basemap);
  const bm = onSettingChange ? basemap : basemapLocal;
  const [tileEpoch, setTileEpoch] = useState(0);
  // 瓦片位图缓存（跨帧复用；解码后立即拷进离屏 canvas——SVG <img> 的光栅化缓存
  // 会被 Chromium 在两次绘制之间丢弃，drawImage 静默画空；canvas→canvas 纯位块拷贝无此问题）
  const tilesRef = useRef(new Map<string, { el: HTMLCanvasElement } | "failed" | "loading">());
  /** 补绘定时器（防重入；卸载时清） */
  const redrawTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (redrawTimerRef.current !== null) window.clearTimeout(redrawTimerRef.current);
    },
    [],
  );
  const [channelId, setChannelId] = usePanelBinding(channels.find(c => c.recommendedPanel === "scene3d")?.id ?? null);
  useEffect(() => { viewRef.current.fitted = false; }, [channelId]);
  const [paths, setPaths] = useState<Polyline2D[]>([]);
  const [boxes, setBoxes] = useState<Box2D[]>([]);
  const [error, setError] = useState("");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // 视图：世界 → 屏幕（自动 fit + 用户缩放/平移）
  const viewRef = useRef({ scale: 1, ox: 0, oy: 0, fitted: false });

  // 按需加载：这个面板选中的通道只记在面板内部（不在布局的 bindId 里），
  // 工作区不知道要为它下载 pack——只有轨迹图的布局里会一直停在「pack 未加载」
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

  useEffect(() => {
    if (!ds || channelId === null) {
      setPaths([]);
      setBoxes([]);
      return;
    }
    try {
      const scene = loadScene(ds, channels, channelId, timeNs);
      setPaths(polylinesOf(scene));
      setBoxes(boxesOf(scene));
      setError("");
    } catch (e) {
      setPaths([]);
      setBoxes([]);
      setError(String(e).replace("Error:", "").trim().slice(0, 100));
    }
  }, [dataEpoch, ds, channels, channelId, timeNs, packEpoch, lang]);

  // 世界范围（fit 用）
  const extent = useMemo(() => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of paths) for (const [x, y] of p.pts) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    for (const b of boxes) {
      minX = Math.min(minX, b.x - b.w / 2); maxX = Math.max(maxX, b.x + b.w / 2);
      minY = Math.min(minY, b.y - b.h / 2); maxY = Math.max(maxY, b.y + b.h / 2);
    }
    if (!Number.isFinite(minX)) return null;
    return { minX, minY, maxX, maxY };
  }, [paths, boxes]);

  // 绘制
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth || 400;
    const H = canvas.clientHeight || 300;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = themeColor("--xv-canvas-bg");
    ctx.fillRect(0, 0, W, H);

    // 自动 fit（首次或范围变化）
    const v = viewRef.current;
    if (extent) {
      const spanX = Math.max(1, extent.maxX - extent.minX);
      const spanY = Math.max(1, extent.maxY - extent.minY);
      const s = Math.min(W / (spanX * 1.15), H / (spanY * 1.15));
      if (!v.fitted) {
        v.scale = s;
        v.ox = W / 2 - ((extent.minX + extent.maxX) / 2) * s;
        v.oy = H / 2 + ((extent.minY + extent.maxY) / 2) * s;
        v.fitted = true;
      }
    }
    const X = (x: number) => v.ox + x * v.scale;
    const Y = (y: number) => v.oy - y * v.scale; // 世界 y 向上
    // ---- J9 瓦片底图（画在最底层，网格/轨迹叠在上面）----
    // 世界(米, ENU) → 全局墨卡托像素：锚点 (lat,lon) ↔ 世界 (0,0)
    if (bm.enabled) {
      const z = Math.max(1, Math.min(22, Math.round(bm.zoom)));
      const worldPx = 256 * 2 ** z;
      const latRad = (bm.lat * Math.PI) / 180;
      const mpp = (156543.03392 * Math.cos(latRad)) / 2 ** z; // 每像素米数
      const ax = ((bm.lon + 180) / 360) * worldPx;
      const ay = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * worldPx;
      // 全局像素 → 屏幕（经世界坐标中转：x 东 y 北）
      const G2S = (gx: number, gy: number): [number, number] => [X((gx - ax) * mpp), Y((ay - gy) * mpp)];
      // 视口四角的全局像素（屏幕 → 世界 → 全局）
      const corners: [number, number][] = [
        [0, 0], [W, 0], [0, H], [W, H],
      ].map(([sx, sy]) => {
        const wx = (sx - v.ox) / v.scale;
        const wy = (v.oy - sy) / v.scale;
        return [ax + wx / mpp, ay - wy / mpp] as [number, number];
      });
      const gMinX = Math.min(...corners.map((c) => c[0]));
      const gMaxX = Math.max(...corners.map((c) => c[0]));
      const gMinY = Math.min(...corners.map((c) => c[1]));
      const gMaxY = Math.max(...corners.map((c) => c[1]));
      const tx0 = Math.floor(gMinX / 256);
      const tx1 = Math.floor(gMaxX / 256);
      const ty0 = Math.max(0, Math.floor(gMinY / 256));
      const ty1 = Math.min(2 ** z - 1, Math.floor(gMaxY / 256));
      let pending = 0;
      let drawn = 0;
      if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) <= 64) {
        ctx.save();
        ctx.globalAlpha = bm.opacity;
        for (let tx = tx0; tx <= tx1; tx++) {
          for (let ty = ty0; ty <= ty1; ty++) {
            // key 带模板：换瓦片源后同坐标会重新取（否则命中旧图永远换不了源）
            const key = `${bm.template}|${z}/${((tx % 2 ** z) + 2 ** z) % 2 ** z}/${ty}`;
            const url = bm.template.replace("{z}", String(z)).replace("{x}", String(((tx % 2 ** z) + 2 ** z) % 2 ** z)).replace("{y}", String(ty));
            let img = tilesRef.current.get(key);
            if (!img) {
              tilesRef.current.set(key, "loading"); // 占位防重复发起
              const im = new Image();
              im.crossOrigin = "anonymous";
              im.onerror = () => {
                tilesRef.current.set(key, "failed");
              };
              im.src = url;
              im.decode
                .call(im)
                .then(() => {
                  // 解码完成立即固化成离屏位图（后续 drawImage 是纯位块拷贝）
                  const oc = document.createElement("canvas");
                  oc.width = im.naturalWidth || 256;
                  oc.height = im.naturalHeight || 256;
                  oc.getContext("2d")?.drawImage(im, 0, 0);
                  tilesRef.current.set(key, { el: oc });
                  setTileEpoch((e) => e + 1);
                })
                .catch(() => {
                  tilesRef.current.set(key, "failed");
                });
              pending++;
              continue;
            }
            if (img === "failed") continue;
            if (img === "loading") {
              pending++; // 加载中
              continue;
            }
            const [sx0, sy0] = G2S(tx * 256, ty * 256);
            const [sx1, sy1] = G2S((tx + 1) * 256, (ty + 1) * 256);
            ctx.drawImage(img.el, sx0, sy0, sx1 - sx0, sy1 - sy0);
            drawn++;
          }
        }
        ctx.restore();
      }
      // 自愈：还有瓦片没装完时定时补绘（onload 的 setState 可能落在已卸载实例上，
      // 当前画布会停留在「跳过未完成瓦片」的那一帧——重挂载/换源后尤其如此）
      if (pending > 0 && redrawTimerRef.current === null) {
        redrawTimerRef.current = window.setTimeout(() => {
          redrawTimerRef.current = null;
          setTileEpoch((e) => e + 1);
        }, 250);
      }
    }


    // 栅格（每 5m）
    const stepM = 5;
    const stepPx = stepM * v.scale;
    if (stepPx > 6) {
      ctx.strokeStyle = themeColor("--xv-canvas-grid");
      ctx.lineWidth = 1;
      const x0 = ((v.ox % stepPx) + stepPx) % stepPx;
      const y0 = ((v.oy % stepPx) + stepPx) % stepPx;
      for (let x = x0; x < W; x += stepPx) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      }
      for (let y = y0; y < H; y += stepPx) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      }
    }

    // 原点十字
    ctx.strokeStyle = "rgba(255,255,255,0.25)";
    ctx.beginPath();
    ctx.moveTo(X(0) - 6, Y(0)); ctx.lineTo(X(0) + 6, Y(0));
    ctx.moveTo(X(0), Y(0) - 6); ctx.lineTo(X(0), Y(0) + 6);
    ctx.stroke();

    // 轨迹
    for (const p of paths) {
      ctx.strokeStyle = p.color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      p.pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(X(x), Y(y)) : ctx.lineTo(X(x), Y(y))));
      ctx.stroke();
    }

    // 目标框
    for (const b of boxes) {
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(X(b.x - b.w / 2), Y(b.y + b.h / 2), Math.max(2, b.w * v.scale), Math.max(2, b.h * v.scale));
    }

    // 比例尺
    ctx.fillStyle = themeColor("--xv-canvas-label");
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(`${stepM}m`, 6, H - 6);
    ctx.fillText(`${((timeNs - t0) / 1e9).toFixed(2)}s`, W - 46, H - 6);
  }, [paths, boxes, extent, timeNs, t0, bm, tileEpoch]);

  return (
    <div style={{ position: "relative", height: "100%", background: "var(--xv-bg)" }}>
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block", cursor: "grab" }}
        onWheel={(e) => {
          e.preventDefault();
          const v = viewRef.current;
          const rect = e.currentTarget.getBoundingClientRect();
          const mx = e.clientX - rect.left;
          const my = e.clientY - rect.top;
          const k = e.deltaY > 0 ? 0.9 : 1.1;
          // 以鼠标为锚点缩放
          v.ox = mx - (mx - v.ox) * k;
          v.oy = my - (my - v.oy) * k;
          v.scale *= k;
          const canvas = canvasRef.current;
          if (canvas) {
            const evt = new Event("redraw");
            canvas.dispatchEvent(evt);
          }
          // 触发重绘（依赖不变 → 手动）
          setPaths((p) => [...p]);
        }}
        onDoubleClick={() => {
          viewRef.current.fitted = false;
          setPaths((p) => [...p]);
        }}
      />
      <div style={{ position: "absolute", top: 6, left: 8, right: 8, display: "flex", gap: "var(--xv-space-8)", alignItems: "center" }}>
        <TopicSelect
          className="xv-select"
          aria-label={t("settings.topic")}
          value={channelId ?? ""}
          onChange={(e) => {
            setChannelId(e.target.value === "" ? null : Number(e.target.value));
            viewRef.current.fitted = false;
          }}
            style={{ maxWidth: 200 }}
        >
          <option value="">{t("scene3d.pickSceneChannel")}</option>
          {channels
            // 只列这个面板画得了的：自定义 JSON 场景，或能出图元的 ROS 标准消息
            .filter((c) => c.encoding === "json" || isRosSceneChannel(c))
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.topic}
              </option>
            ))}
        </TopicSelect>
        <span className="xv-trajectory-summary">
          {t("traj.summary", { pts: paths.reduce((a, p) => a + p.pts.length, 0), boxes: boxes.length })}
        </span>
        <span style={{ flex: 1 }} />
        {/* J9 瓦片底图开关与参数 */}
        <button
          className="xv-select"
          data-trajectory-basemap="toggle"
          onClick={() => setBasemap({ enabled: !bm.enabled })}
          title={t("traj.basemapTitle")}
          style={{ cursor: "pointer", color: bm.enabled ? "var(--xv-highlight)" : "var(--xv-text-faint)" }}
        >
          {bm.enabled ? t("traj.basemapOn") : t("traj.basemapOff")}
        </button>
        {bm.enabled && (
          <span style={{ display: "flex", gap: "var(--xv-space-4)", alignItems: "center" }} data-trajectory-basemap="params">
            <input
              className="xv-input"
              data-trajectory-basemap="lat"
              type="number"
              step="any"
              value={bm.lat}
              onChange={(e) => setBasemap({ lat: Number(e.target.value) })}
              title={t("traj.anchorLatTitle")}
              style={{ width: 92 }}
            />
            <input
              className="xv-input"
              data-trajectory-basemap="lon"
              type="number"
              step="any"
              value={bm.lon}
              onChange={(e) => setBasemap({ lon: Number(e.target.value) })}
              title={t("traj.anchorLonTitle")}
              style={{ width: 92 }}
            />
            <input
              className="xv-input"
              data-trajectory-basemap="zoom"
              type="number"
              min={1}
              max={22}
              value={bm.zoom}
              onChange={(e) => setBasemap({ zoom: Number(e.target.value) })}
              title={t("traj.zoomTitle")}
              style={{ width: 56 }}
            />
            <input
              className="xv-input"
              data-trajectory-basemap="opacity"
              type="number"
              min={0}
              max={1}
              step="0.1"
              value={bm.opacity}
              onChange={(e) => setBasemap({ opacity: Number(e.target.value) })}
              title={t("traj.basemapOpacityTitle")}
              style={{ width: 52 }}
            />
            <input
              className="xv-input"
              data-trajectory-basemap="template"
              value={bm.template}
              onChange={(e) => setBasemap({ template: e.target.value })}
              title={t("traj.templateTitle")}
              style={{ width: 200 }}
              placeholder="https://…/{z}/{x}/{y}.png"
            />
          </span>
        )}
      </div>
      <PanelStatus message={visualFeedback(error)} />
    </div>
  );
}
