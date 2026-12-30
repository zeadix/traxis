import type { ObjectRef } from "./scene/parse";
import { targetKey, type TargetCurve, type TargetTrack } from "./scene/trackLinks";
import { usePanelPackEpoch } from "./panels/controls";
import { TopicSelect } from "./ui/TopicSelect";
/**
 * Plot 面板：多曲线数值时间序列（canvas 2D，min/max 下采样）。
 *
 * - 曲线列表：任意多个（通道 × 字段路径 × 过滤表达式），调色板自动着色；
 * - 共享坐标系：X = 包时间区间，Y = 全部可见曲线的值域并集；
 * - path = "__size"：消息尺寸曲线（任何通道，码率诊断）；JSON 通道用字段路径（a.b.0.c）；
 * - 图例行：色块 + 通道 + 路径 + 统计（count/min/max/mean）+ 移除；
 * - 跟随播放：画当前播放头竖线 + 各曲线在该时刻的值；点击图表跳转全局播放位置；
 * - 游标同步：悬停任一 Plot，其余 Plot 同一时刻画联动竖线（plotSync 发布/订阅）。
 */
import { plotEnvelope } from "./seriesEnvelope";
import { isPointValue, type SeriesValue } from "./seriesValues";
import {useCallback, useEffect, useMemo, useId, useRef, useState, type CSSProperties} from "react";
import { getLocale, t } from "./i18n";
import { Button } from "./ui/Button";
import { recordingSeries, type DataSource } from "./datasource";
import { substituteVariables, type Variable } from "./variables";
import { publishPlotCursor, subscribePlotCursor } from "./plotSync";
import { cssColor, themeColor } from "./theme";
import { ensurePacksForChannels } from "./loader";
import { cachedBytes } from "./cacheLayer";
import { xFetch } from "./xfetch";
import { seedSeries } from "./plotSeed";
import { useGpuLossRedraw } from "./gpu/useGpuLossRedraw";

export interface PlotChannelOption {
  id: number;
  topic: string;
  encoding: string;
  kind?: string;
  /** json 通道的数值字段路径（转换期预计算；旧 manifest 缺省） */
  paths?: string[];
  /** 转换期预计算：推荐面板类型（第一次打开时优先画推荐 Plot 的通道，见 plotSeed.ts） */
  recommendedPanel?: string;
  /** 转换期预计算摘要：path → {min,max,samples}（Plot 零扫描预览） */
  summaries?: { path: string; min: number; max: number; samples: number }[];
}

export interface PlotPanelProps {
  targetCurve?: TargetCurve;
  targetObject?: ObjectRef;
  targetReports?: TargetTrack[];
  onTarget?: (object:ObjectRef|null)=>void;
  ds: DataSource | null;
  channels: PlotChannelOption[];
  t0: number;
  t1: number;
  view?: { a: number; b: number } | null;
  /** 全局播放头（跟随模式画竖线 + 值探针） */
  timeNs?: number;
  /** 点击图表跳转全局播放位置 */
  onSeek?: (timeNs: number) => void;
  /** 全局变量（过滤表达式中以 $name 引用） */
  vars?: Variable[];
  /** 包 URL（用于按需下载曲线所在轨道的 pack） */
  pkgUrl?: string;
  /** 面板设置（B2）：lineWidth = 曲线线宽、series = 曲线清单（channelId/path/filter）；随布局持久化 */
  settings?: Record<string, unknown>;
  /** D2 增量 2：worker RPC（numeric_series 在 worker 侧执行）；缺省走主线程同步路径 */
  worker?: {
    rpc(op: string, payload?: Record<string, unknown>): Promise<unknown>;
    syncPack(path: string, bytes: Uint8Array): Promise<void>;
  } | null;
  onSettingChange?: (key: string, value: unknown) => void;
}

interface SeriesData {
  times: number[];
  values: SeriesValue[];
  min: number;
  max: number;
  mean: number;
  count: number;
  /** 抽块概览：窗口里的块太多，只读了均匀抽取的 blocksRead 块（窗口内共 blocksTotal 块） */
  sampled?: boolean;
  blocksRead?: number;
  blocksTotal?: number;
}

/**
 * 概览抽块：窗口里的块又多又大时，曲线只读均匀抽取的一部分块——传输量不随录制时长增长。
 * 抽几块按块的平均大小定，总量不超过约 8MB（4–16 块）；窗口里的块本来就不多时返回 0（全量）。
 */
const SAMPLE_BUDGET_BYTES = 8 * 1024 * 1024;
const SAMPLE_MIN_BLOCKS = 4;
const SAMPLE_MAX_BLOCKS = 16;
export function overviewBlocks(stats: { blocks: number; bytes: number } | null | undefined): number {
  if (!stats || stats.blocks < 2) return 0;
  const avg = Math.max(1, stats.bytes / stats.blocks);
  const k = Math.min(SAMPLE_MAX_BLOCKS, Math.max(SAMPLE_MIN_BLOCKS, Math.floor(SAMPLE_BUDGET_BYTES / avg)));
  return stats.blocks > k ? k : 0;
}

interface PlotSeries {
  id: number;
  channelId: number;
  topic: string;
  path: string;
  filter: string;
  color: string;
  data: SeriesData | null;
  error: string;
  /** 独立 Y 轴（各自归一化到 0-1 后绘制） */
  ownAxis?: boolean;
}

/** 曲线按出现顺序取色。序列色在 workspace.css 里定义（--xv-series-1…8），与状态色分开 */
const PALETTE = [
  "var(--xv-series-1)",
  "var(--xv-series-2)",
  "var(--xv-series-3)",
  "var(--xv-series-4)",
  "var(--xv-series-5)",
  "var(--xv-series-6)",
  "var(--xv-series-7)",
  "var(--xv-series-8)",
];
let nextSeriesId = 1;

/**
 * Y 轴刻度标签（C3）：返回 { frac（0..1，自顶部）, text }。
 * - 值域塌成常量（min==max）时只给一个居中标签——不再画一排相同的数；
 * - 相邻两个标签格式化后一样（k/M 舍入撞车）时只保留一个。
 */
export function yAxisLabels(vMin: number, vMax: number, gridLines: number): { frac: number; text: string }[] {
  // 千以上用 k/M 两位小数；以下去掉尾零（0 就是 0，25 就不是 25.00）
  const fmt = (v: number) =>
    Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(2)}k` : String(Number(v.toFixed(2)));
  if (!(vMax - vMin > 1e-12)) return [{ frac: 0.5, text: fmt(vMin) }];
  const out: { frac: number; text: string }[] = [];
  for (let g = 0; g <= gridLines; g++) {
    const text = fmt(vMax - ((vMax - vMin) * g) / gridLines);
    if (out.length && out[out.length - 1].text === text) continue;
    out.push({ frac: g / gridLines, text });
  }
  return out;
}

/** Sorted samples. A cursor cannot borrow a value from the future. */
function valueAt(d: SeriesData, t: number): SeriesValue {
  let lo = 0, hi = d.times.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (d.times[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo ? d.values[lo - 1] : null;
}

export function PlotPanel({ targetCurve,targetObject,targetReports,onTarget,ds, channels, t0, t1, view, timeNs, onSeek, vars, pkgUrl, settings, onSettingChange, worker }: PlotPanelProps) {
  const dataEpoch = usePanelPackEpoch();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();
  const [series, setSeries] = useState<PlotSeries[]>([]);
  // 曲线清单以设置为源（设置窗口与面板内操作写同一份，随布局持久化）；
  // settings 里没有 series（旧布局）时播种一条并写入，此后删除到 0 条也不再播种
  const specsFromSettings = Array.isArray(settings?.series) ? (settings!.series as import("./panels/registry").PlotSeriesSpec[]) : null;
  const specsSig = specsFromSettings === null ? null : JSON.stringify(specsFromSettings);
  const lineWidth = settings && Number.isFinite(Number(settings.lineWidth)) ? Number(settings.lineWidth) : 1.5;
  const [newChannel, setNewChannel] = useState<string>("");
  const [newPath, setNewPath] = useState("__size");
  const [newFilter, setNewFilter] = useState("");
  // 本面板悬停游标（像素 x + 对应时间 t，t 用于同步发布/点击 seek）
  const [cursor, setCursor] = useState<{ x: number; t: number; y: number } | null>(null);
  // 其它面板同步来的游标时间（跟随画竖线）
  const [remoteT, setRemoteT] = useState<number | null>(null);
  const [follow, setFollow] = useState(true);
  const [sync, setSync] = useState(true);
  // 「加载全部」：点过之后这些曲线按全量取——抽块概览只是预览，完整曲线按需取回
  // （断点续算，窗口比内存预算大也取得完）；取回中按钮置灰
  const [fullOf, setFullOf] = useState<number[]>([]);
  const [fullBusy, setFullBusy] = useState(false);
  // 画布可视尺寸（随 tile 大小自适应）；宽度也进依赖：只改宽度（拖分割线、窗格从很窄变宽）要重画
  const [boxH, setBoxH] = useState(180);
  const [boxW, setBoxW] = useState(0);
  const lang = getLocale();
  // 画布区不到这个宽度时图例行收起统计数字、按钮只留图标——否则窄面板里图例盖住半张图
  const [tools,showTools]=useState(false);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => {
      setBoxH(Math.max(24, wrap.clientHeight));
      setBoxW(Math.max(0, wrap.clientWidth));
      setCompact(wrap.clientWidth < 720 || wrap.clientHeight < 125);
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  const selectable = channels.filter((c) => c.kind !== "video" && c.kind !== "image");

  // 首次（或通道清单到达后）播种一条曲线，面板不为空（挑哪条见 plotSeed.ts）
  useEffect(() => {
    if (specsFromSettings !== null) return; // 清单已交给设置管理（哪怕为空）
    setSeries((cur) => {
      if (cur.length > 0 || selectable.length === 0) return cur;
      const spec = { filter: "", ...(seedSeries(selectable) ?? { channelId: selectable[0].id, path: "__size" }) };
      const c = selectable.find((x) => x.id === spec.channelId)!;
      const seeded: PlotSeries = {
        id: nextSeriesId++,
        channelId: c.id,
        topic: c.topic,
        path: spec.path,
        filter: "",
        color: PALETTE[0],
        data: null,
        error: "",
      };
      onSettingChange?.("series", [spec]);
      return [seeded];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channels.length]);

  // 设置里的曲线清单变了（设置窗口编辑、或面板刚写入）：重建运行时字段，颜色按顺序取序列色
  useEffect(() => {
    if (specsSig === null) return;
    const specs = JSON.parse(specsSig) as import("./panels/registry").PlotSeriesSpec[];
    setSeries((cur) => {
      const sig = (l: PlotSeries[]) => JSON.stringify(l.map((x) => ({ channelId: x.channelId, path: x.path, filter: x.filter })));
      if (sig(cur) === specsSig) return cur;
      return specs.map((sp, i) => {
        const old = cur.find((x) => x.channelId === sp.channelId && x.path === sp.path && x.filter === sp.filter);
        const ch = channels.find((c) => c.id === sp.channelId);
        return {
          id: old?.id ?? nextSeriesId++,
          channelId: sp.channelId,
          topic: ch?.topic ?? "",
          path: sp.path,
          filter: sp.filter,
          color: PALETTE[i % PALETTE.length],
          data: null,
          error: "",
          ownAxis: sp.ownAxis ?? old?.ownAxis,
        };
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specsSig]);

  // 游标同步：订阅其它面板的游标时间
  useEffect(() => {
    return subscribePlotCursor(panelId, (msg) => {
      if (!sync) return;
      setRemoteT(msg ? msg.t : null);
    });
  }, [panelId, sync]);

  // 按需加载：曲线用到的通道 → 下载其所在轨道 pack（Plot 可能没绑定单通道）
  const [packEpoch, setPackEpoch] = useState(0);
  const seriesKey = series.map((s) => s.channelId).join(",");
  useEffect(() => {
    if (!ds || !pkgUrl || !series.length) return;
    let cancelled = false;
    ensurePacksForChannels(ds, pkgUrl, [...new Set(series.map((s) => s.channelId))]).then((r) => {
      if (!cancelled && r.loadedPacks.length > 0) setPackEpoch((e) => e + 1);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, pkgUrl, seriesKey]);

  const start = Math.max(t0, view?.a ?? t0);
  const end = Math.min(t1, view?.b ?? t1);
  const tMin = start < end ? start : t0;
  const tMax = start < end ? end : Math.max(t1, t0 + Math.max(1, Math.abs(t0) * Number.EPSILON));
  // Reuse complete series across zooms. Only block-sampled tracks need another source query.
  const pages = useRef(new Map<number, { key: string; data: SeriesData }>());
  useEffect(() => {
    pages.current.clear();
  }, [ds, worker, dataEpoch, packEpoch, t0, t1]);

  // 数据获取（规格变化或时间区间变化时全部重取）
  // D2 增量 2：有 worker 时 numeric_series 在 worker 侧执行（主线程只取缺失的 pack 并转交）；
  // 无 worker（?worker=0 / 桌面 / 无视频轨 / live）保持主线程同步路径
  useEffect(() => {
    if (!ds) return;
    let cancelled = false;
    const nextPages: typeof pages.current = new Map();
    const fetchOne = async (s: { id: number; channelId: number; path: string; filter: string }): Promise<SeriesData> => {
      const filter = substituteVariables(s.filter, vars ?? []);
      const recording = recordingSeries(ds, s.channelId, s.path, filter);
      if (recording) return recording;
      // 窗口里的块又多又大时只抽一部分块画概览；点过「加载全部」的曲线按全量取
      const stats =
        typeof ds.channel_window_stats_json === "function"
          ? (JSON.parse(ds.channel_window_stats_json(s.channelId, t0, t1)) as { blocks: number; bytes: number })
          : null;
      const full = fullOf.includes(s.id);
      const zoom = !full && overviewBlocks(stats) > 0 && (tMin > t0 || tMax < t1);
      const from = zoom ? Math.floor(tMin) : t0, to = zoom ? Math.ceil(tMax) : t1;
      const key = JSON.stringify([s.channelId, s.path, filter, from, to, full]);
      const cached = pages.current.get(s.id);
      if (cached?.key === key) {
        nextPages.set(s.id, cached);
        return cached.data;
      }
      const keep = (data: SeriesData) => {
        nextPages.set(s.id, { key, data });
        return data;
      };
      const maxBlocks = full ? 0 : overviewBlocks(zoom
        ? JSON.parse(ds.channel_window_stats_json!(s.channelId, from, to))
        : stats);
      if (!worker || ds.isDerivedChannel?.(s.channelId)) {
        return keep(JSON.parse(ds.numeric_series(s.channelId, from, to, s.path, filter, maxBlocks)));
      }
      const prep = (await worker.rpc("prep_series", { channelId: s.channelId })) as { missing: string[] };
      for (const p of prep.missing) {
        if (cancelled) throw new DOMException("Cancelled", "AbortError");
        // E1b：先走主线程的去重装载（与工作区/3D/帧 worker 共用在途表），
        // 再从缓存拿字节转交 worker——此前直接 fetch 会与其它面板重复下载同一 pack
        const anyDs = ds as { ensurePack?: (path: string) => Promise<void>; packBytes?: (path: string) => Promise<Uint8Array | null> };
        await anyDs.ensurePack?.(p);
        // XVP 源按自己的地址取（目录包 / 单文件包各自不同，见 sparsePack.readPackBytes）；别的源走原路径
        const fromDs = await anyDs.packBytes?.(p);
        let bytes: Uint8Array;
        if (fromDs) bytes = fromDs;
        else {
          const resp = (await cachedBytes(`${pkgUrl}/${p}`)) ?? (await xFetch(`${pkgUrl}/${p}`));
          if (!resp.ok) throw new Error(t("plot.packError", {status:resp.status, path:p}));
          bytes = new Uint8Array(await resp.arrayBuffer());
        }
        await worker.syncPack(p, bytes);
      }
      if (cancelled) throw new DOMException("Cancelled", "AbortError");
      const r = (await worker.rpc("numeric_series", { channelId: s.channelId, t0: from, t1: to, path: s.path, filter, maxBlocks })) as { json: string };
      return keep(JSON.parse(r.json));
    };
    void (async () => {
      const results: typeof series = [];
      for (const s of series) {
        if (cancelled) return;
        try {
          const data = await fetchOne(s);
          results.push({ ...s, data, error: "" });
        } catch (e) {
          results.push({ ...s, data: null, error: String(e).replace("Error:", "").trim().slice(0, 120) });
        }
      }
      if (cancelled) return;
      pages.current = nextPages;
      setFullBusy(false);
      // 空输入直接提交（避免空依赖告警）；对比仅数据字段，避免死循环
      setSeries((cur) => {
        if (cur.length !== results.length) return cur;
        const same = cur.every((c, i) => c.id === results[i].id &&
          c.data === results[i].data &&
          c.error === results[i].error);
        return same ? cur : results;
      });
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataEpoch, ds, worker, t0, t1, tMin, tMax, packEpoch, fullOf.join(","), (vars ?? []).map((v) => `${v.name}=${v.value}`).join(","), series.map((s) => `${s.id}:${s.channelId}:${s.path}:${s.filter}`).join("|")]);

  /** 写回设置（曲线清单的规格部分）；颜色等运行时字段不进设置 */
  const persistSeries = useCallback((cur: PlotSeries[]) => {
    onSettingChange?.("series", cur.map((s) => ({ channelId: s.channelId, path: s.path, filter: s.filter, ownAxis: s.ownAxis || undefined })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addSeries = useCallback(() => {
    const cid = Number(newChannel);
    const c = selectable.find((x) => x.id === cid);
    if (!c) return;
    setSeries((cur) => {
      const next = [
        ...cur,
        {
          id: nextSeriesId++,
          channelId: c.id,
          topic: c.topic,
          path: newPath || "__size",
          filter: newFilter,
          color: PALETTE[cur.length % PALETTE.length],
          data: null,
          error: "",
        },
      ];
      persistSeries(next);
      return next;
    });
  }, [newChannel, newPath, newFilter, selectable, persistSeries]);

  const removeSeries = useCallback((id: number) => {
    setSeries((cur) => {
      const next = cur.filter((s) => s.id !== id);
      persistSeries(next);
      return next;
    });
  }, [persistSeries]);

  // 指针位置 → 图表时间（与绘制用同一套边距/换算）
  const padL = 48;
  const padR = 12;

  const timeAtPointer = useCallback(
    (clientX: number): { x: number; t: number } | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const plotW = Math.max(1, rect.width - padL - padR);
      const frac = Math.min(1, Math.max(0, (x - padL) / plotW));
      return { x, t: tMin + frac * (tMax - tMin) };
    },
    [tMin, tMax],
  );

  // GPU device 丢失后画布可能被清空：重画（见 useGpuLossRedraw）
  const gpuLossEpoch = useGpuLossRedraw();

  const visibleSeries=useMemo<PlotSeries[]>(()=>targetCurve ? [{
    id:-1,channelId:-1,path:targetCurve.path,topic:targetCurve.topic,filter:"",
    color:PALETTE[0],data:targetCurve.data,error:"",
  }] : series,[targetCurve,series]);

  // canvas 绘制（共享 Y 轴 = 全部有数据曲线的值域并集）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const visible = visibleSeries.filter((s) => s.data && s.data.times.length > 0);
    const dpr = window.devicePixelRatio || 1;
    const w = boxW || canvas.clientWidth || 600;
    const h = Math.max(24, boxH);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    canvas.dataset.plotSampled = "";
    canvas.dataset.plotViewport = [tMin, tMax].join(",");

    // 矮面板自适应内边距：固定 12/22 在 40px 高度下会把绘图区压成 2px。
    // C3：收紧到 10/16，图例改为画布上的浮动层——绘图区占面板高度 > 70%
    const compact = h < 110;
    const padT = compact ? 4 : 10;
    const padB = compact ? 12 : 16;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    // 面板窄得连坐标轴都放不下（被挤到 60px 以内）就没有可画的：清空画布等它变宽
    if (plotW < 1) return;
    canvas.dataset.plotH = String(Math.round(plotH));
    canvas.dataset.canvasH = String(Math.round(h));

    let vMin = Infinity;
    let vMax = -Infinity;
    for (const s of visible) {
      vMin = Math.min(vMin, s.data!.min);
      vMax = Math.max(vMax, s.data!.max);
    }
    if (!Number.isFinite(vMin)) return;

    // 网格
    ctx.strokeStyle = themeColor("--xv-canvas-grid");
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const y = padT + (plotH * g) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
    }

    // H5 零下载概览：数据未到的曲线用转换期摘要画一条虚线带（min/max），
    // 零额外请求——打开包即有「这段值域大概在哪」的读数
    const summaryOf = (s: PlotSeries) =>
      channels
        .find((c) => c.id === s.channelId)
        ?.summaries?.find((x) => x.path === s.path);
    for (const s of visibleSeries) {
      if (s.data || s.error) continue;
      const sm = summaryOf(s);
      if (!sm) continue;
      const lo = s.ownAxis ? sm.min : vMin;
      const hi = s.ownAxis ? sm.max : vMax;
      const range = hi - lo || 1;
      const yOf = (v: number) => padT + plotH - ((v - lo) / range) * plotH;
      ctx.save();
      ctx.strokeStyle = cssColor(s.color);
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, yOf(sm.max));
      ctx.lineTo(padL + plotW, yOf(sm.max));
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(padL, yOf(sm.min));
      ctx.lineTo(padL + plotW, yOf(sm.min));
      ctx.stroke();
      if (sm.max - sm.min < 1e-12) {
        // 常量：两条线重合，实心画一条更清楚的
        ctx.setLineDash([]);
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        ctx.moveTo(padL, yOf(sm.min));
        ctx.lineTo(padL + plotW, yOf(sm.min));
        ctx.stroke();
      }
      ctx.restore();
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = cssColor(s.color);
      ctx.font = "10px ui-monospace, monospace";
      ctx.fillText(t("plot.overviewNote"), padL + plotW - 120, yOf(sm.max) - 4);
      ctx.globalAlpha = 1;
    }

    // 曲线（共享 Y 或独立 Y；X 用各自的采样时间）；抽块概览用虚线——提醒这不是全量数据
    const tRange = tMax - tMin;
    for (const s of visible) {
      const { t, v } = plotEnvelope(s.data!, tMin, tMax, plotW * dpr);
      // 独立 Y：用该序列自身值域归一化（多量纲同图对比）
      const lo = s.ownAxis ? s.data!.min : vMin;
      const hi = s.ownAxis ? s.data!.max : vMax;
      const range = hi - lo || 1;
      ctx.strokeStyle = cssColor(s.color);
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(s.data!.sampled ? [6, 4] : []);
      ctx.beginPath();
      // 没有值的点（inf / nan）把曲线断开：不连过去，也不落到 0
      let penDown = false;
      for (let i = 0; i < t.length; i++) {
        const val = v[i];
        if (!isPointValue(val)) {
          penDown = false;
          continue;
        }
        const x = padL + ((t[i] - tMin) / tRange) * plotW;
        const y = padT + plotH - ((val - lo) / range) * plotH;
        if (t.length === 1) ctx.arc(x, y, 2, 0, 2 * Math.PI);
        if (penDown) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        penDown = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // 抽块概览的标注（曲线右上方）；画布上留一份数据属性给诊断 / e2e 读
    const sampledSeries = visible.filter((s) => s.data!.sampled);
    for (const s of sampledSeries) {
      const lo = s.ownAxis ? s.data!.min : vMin;
      const range = (s.ownAxis ? s.data!.max : vMax) - lo || 1;
      const y = padT + plotH - ((s.data!.max - lo) / range) * plotH;
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = cssColor(s.color);
      ctx.font = "10px ui-monospace, monospace";
      ctx.fillText(t("plot.sampledNote", { read: s.data!.blocksRead, total: s.data!.blocksTotal }), padL + plotW - 110, y - 4);
      ctx.globalAlpha = 1;
    }
    canvas.dataset.plotSampled = sampledSeries.map((s) => `${s.data!.blocksRead}/${s.data!.blocksTotal}`).join(",");

    // 探针：竖线 + 各曲线在该时刻的最近样本值 + 时间标签
    const probe = (t: number, lineColor: string, lineWidth: number, dash: number[] | null) => {
      const x = padL + ((t - tMin) / tRange) * plotW;
      if (x < padL || x > padL + plotW) return;
      ctx.save();
      if (dash) ctx.setLineDash(dash);
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.restore();
      ctx.font = "10px ui-monospace, monospace";
      if (compact) return;
      let ty = padT + 12;
      for (const s of visible) {
        const val = valueAt(s.data!, t);
        if (val === null) continue;
        ctx.fillStyle = cssColor(s.color);
        // 抽块概览的读数是离得最近的抽样点，加个 ~ 提醒
        ctx.fillText(`${s.path}: ${s.data!.sampled ? "~" : ""}${val.toFixed(2)}`, Math.min(x + 6, padL + plotW - 120), ty);
        ty += 12;
      }
      ctx.fillStyle = themeColor("--xv-canvas-faint");
      ctx.fillText(`${((t - t0) / 1e9).toFixed(2)}s`, Math.min(x + 6, padL + plotW - 60), padT + plotH - 4);
    };

    // 1) 播放头（跟随模式）：亮色虚线，整条可见
    if (follow && timeNs != null && timeNs >= tMin && timeNs <= tMax) {
      probe(timeNs, "rgba(230,233,239,0.85)", 1.5, [5, 4]);
    }
    // 2) 其它面板同步来的游标
    if (remoteT != null && remoteT >= tMin && remoteT <= tMax) {
      probe(remoteT, "rgba(79,156,249,0.4)", 1, null);
    }
    // 3) 本面板悬停十字光标（最上层）：竖线 + 指针高度上的横线
    if (cursor && cursor.x >= padL && cursor.x <= padL + plotW) {
      probe(cursor.t, "rgba(255,255,255,0.35)", 1, null);
      if (cursor.y >= padT && cursor.y <= padT + plotH) {
        ctx.save();
        ctx.strokeStyle = "rgba(255,255,255,0.25)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, cursor.y);
        ctx.lineTo(padL + plotW, cursor.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Y 轴标签（yAxisLabels 纯函数：常量数据只给一个居中标签，格式化撞车的相邻标签去重）
    ctx.fillStyle = themeColor("--xv-canvas-label");
    ctx.font = "10px ui-monospace, monospace";
    for (const { frac, text } of yAxisLabels(vMin, vMax, compact ? 2 : 4)) {
      ctx.fillText(text, 4, padT + plotH * frac + 4);
    }
    const sec = (ns: number) => `${((ns - t0) / 1e9).toFixed(2)}s`;
    ctx.fillText(sec(tMin), padL, h - 6);
    const endL = sec(tMax);
    ctx.fillText(endL, w - padR - ctx.measureText(endL).width, h - 6);
  }, [visibleSeries, t0, t1, tMin, tMax, cursor, remoteT, timeNs, follow, boxH, boxW, lineWidth, channels, gpuLossEpoch, lang]);

  const linkedCurves=targetReports?.filter(report=>report.curve);
  return (
    <div className="xv-plot" data-tools={tools} data-empty={!series.length} style={{ padding: "var(--xv-space-4)", height: "100%", display: "flex", flexDirection: "column", boxSizing: "border-box" }}>
      <Button size="sm" icon={tools?"close":"sliders"} className="xv-plot-toggle" aria-expanded={tools} onClick={()=>showTools(v=>!v)}>{t("ux.details")}</Button>
      {!!linkedCurves?.length && <select className="xv-select" aria-label={t("ux.selection")} data-plot-target-select=""
        value={targetCurve&&targetObject?targetKey(targetObject):""}
        onChange={e=>onTarget?.(linkedCurves.find(report=>targetKey(report.object)===e.currentTarget.value)?.object??null)}>
        <option value="">{t("ux.selection")}</option>
        {linkedCurves.map(report=><option key={targetKey(report.object)} value={targetKey(report.object)}>{report.object.id}</option>)}
      </select>}
      {/* 添加曲线 */}
      <div className="xv-toolbar xv-plot-toolbar" style={{ marginBottom: "var(--xv-space-6)" }}>
        <TopicSelect
          value={newChannel}
          onChange={(e) => setNewChannel(e.target.value)}
          className="xv-plot-field xv-plot-field--chan"
        >
          <option value="">{t("panel.selectChannel")}</option>
          {selectable.map((c) => (
            <option key={c.id} value={c.id}>
              {c.topic}
            </option>
          ))}
        </TopicSelect>
        <input
          value={newPath}
          onChange={(e) => setNewPath(e.target.value)}
          placeholder={t("panel.waitForImageHint") === "" ? "" : t("plot.pathPlaceholder")}
          list={panelId+"-plot-fields"}
          className="xv-plot-field xv-plot-field--path"
        />
        <datalist id={panelId+"-plot-fields"}>
          {(selectable.find((c) => String(c.id) === newChannel)?.paths ?? []).map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
        <input
          value={newFilter}
          onChange={(e) => setNewFilter(e.target.value)}
          placeholder={t("plot.filterPlaceholder")}
          className="xv-plot-field xv-plot-field--filter"
        />
        <Button onClick={addSeries} disabled={!newChannel} icon="plus">
          {t("plot.addCurve")}
        </Button>
        <span className="xv-toolbar__sep" />
        <Button
          icon="follow"
          active={follow}
          aria-pressed={follow}
          title={t("plot.followTitle")}
          onClick={() => setFollow((v) => !v)}
        >
          {t("plot.follow")}
        </Button>
        <Button
          icon="sync"
          active={sync}
          aria-pressed={sync}
          title={t("plot.syncTitle")}
          onClick={() => {
            setSync((v) => {
              if (v) setRemoteT(null); // 关闭时立即清除已画的联动线
              return !v;
            });
          }}
        >
          {t("plot.sync")}
        </Button>
        <span className="xv-toolbar__sep" />
        <Button
          icon="download"
          disabled={fullBusy || !series.some(s=>s.data?.sampled)}
          title={t("plot.loadAllTitle")}
          onClick={() => {
            setFullOf(cur=>[...cur,...series.filter(s=>s.data?.sampled && !cur.includes(s.id)).map(s=>s.id)]);
            setFullBusy(true);
          }}
        >
          {t("plot.loadAll")}
        </Button>
      </div>

      {/* The legend has its own scrollable row and never intercepts the plot cursor. */}
        {targetCurve ? <div className="xv-plot-legend" data-plot-target={targetObject?.id}>
          <div><span> ID {targetObject?.id} · {targetCurve.topic} · {targetCurve.path} · n={targetCurve.data.count}</span></div>
        </div> : series.length > 0 && (
          <div
            className="xv-plot-legend"
          >
            {series.map((s) => (
              <div key={s.id}>
                <span className="xv-swatch" style={{ "--xv-swatch": s.color } as CSSProperties} />
                <span
                  data-plot-count={s.data?.count || undefined}
                  style={{
                    color: "var(--xv-text-dim)",
                    fontFamily: "var(--xv-font-mono)",
                    flex: 1,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={`[${s.channelId}] ${s.topic} · ${s.path}${s.filter ? ` · ${s.filter}` : ""}${s.data?.count ? ` · n=${s.data.count} · ${s.data.min.toFixed(2)} … ${s.data.max.toFixed(2)}` : ""}`}
                >
                  {s.path}
                  {compact && s.data && (cursor || remoteT != null || follow) &&
                    " " + (s.data.sampled ? "~" : "") + (valueAt(s.data, cursor?.t ?? remoteT ?? timeNs ?? t0)?.toFixed(2) ?? "—")}
                  {s.filter ? ` · ${s.filter}` : ""}
                  {(!compact || tools) && (s.data && s.data.count > 0
                      ? " — " + t("plot.statistics", {count:s.data.count, min:s.data.min.toFixed(2), max:s.data.max.toFixed(2), mean:s.data.mean.toFixed(2)})
                      : (() => {
                          // 数据未到齐时用转换期预计算摘要即时预览（零扫描）
                          const sm = channels
                            .find((c) => c.id === s.channelId)
                            ?.summaries?.find((x) => x.path === s.path);
                          return sm ? t("plot.precomputed", { min: sm.min.toFixed(2), max: sm.max.toFixed(2), samples: sm.samples }) : "";
                        })())}
                  {s.error && <span style={{ color: "var(--xv-danger-dim)" }}> {s.error}</span>}
                </span>
                <Button
                  size="sm"
                  icon="arrows-up-down"
                  active={s.ownAxis}
                  aria-label={t("plot.ownAxis")}
                  aria-pressed={!!s.ownAxis}
                  title={t("plot.ownAxisTitle")}
                  onClick={() =>
                    setSeries((cur) => {
                      const next = cur.map((x) => (x.id === s.id ? { ...x, ownAxis: !x.ownAxis } : x));
                      persistSeries(next);
                      return next;
                    })
                  }
                >
                  {!compact && t("plot.ownAxis")}
                </Button>
                <Button size="sm" icon="close" aria-label={t("plot.remove")} onClick={() => removeSeries(s.id)} title={t("plot.remove")}>
                  {!compact && t("plot.remove")}
                </Button>
              </div>
            ))}
          </div>
        )}

      <div ref={wrapRef} style={{ flex: 1, minHeight: 0, position: "relative", overflow: "hidden" }}>
        <canvas
          ref={canvasRef}
          style={{ width: "100%", height: "100%", display: "block", cursor: "crosshair", position: "absolute", inset: 0 }}
          data-plot="1"
          onMouseMove={(e) => {
            const pos = timeAtPointer(e.clientX);
            if (!pos) return;
            const rect = canvasRef.current!.getBoundingClientRect();
            setCursor({ ...pos, y: e.clientY - rect.top });
            if (sync) publishPlotCursor({ source: panelId, t: pos.t });
          }}
          onMouseLeave={() => {
            setCursor(null);
            if (sync) publishPlotCursor(null);
          }}
          onClick={(e) => {
            const pos = timeAtPointer(e.clientX);
            if (pos) onSeek?.(pos.t);
          }}
        />
      </div>
    </div>
  );
}
