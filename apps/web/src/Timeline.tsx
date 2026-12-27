/**
 * 时间轴：Canvas 绘制（rAF 驱动，不走 React 渲染热路径）。
 *
 * 画布自上而下三段：标尺（刻度与时间标签）、轨道（关键帧刻度、进度、循环区间、游标）、
 * 概览条（放大后出现，标出整段里可见的一段）。标题栏居中放置步进和播放，窄窗与多标签组独立成行。
 *
 * 交互：
 *   - 轨道上按下并拖动：定位播放头
 *   - 滚轮：以指针处为中心缩放；Shift+滚轮、横向滚动、标尺上拖动：平移
 *   - 概览条：拖动可见的一段；双击画布或「显示全部」回到整段
 *   - Alt+拖动：框选循环区间；拖两端的手柄调整；Esc 清除
 *   - 画布有焦点时的键盘：←/→ 步进（Shift ×10），Home/End 到两端，+/- 缩放
 * 可见范围、刻度、区间的计算都在 ./timeline/math.ts（纯函数）。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { EventTrack } from "./EventTrack";
import type { Annotation } from "./annotations";
import { frameTimeUs, offsetMs } from "./frameTiming";
import { updateReadout } from "./gpu/contentFrames";
import { Icon } from "./ui/Icon";
import { Button } from "./ui/Button";
import { getPlayheadValue, setPlayheadValue, subscribePlayhead } from "./playheadStore";
import { localWords, getLang, t } from "./i18n";
import words from "./timeline/words.json";
import "./timeline/transport.css";
import { subscribeTheme, themeColor } from "./theme";
import {
  type TimeRange,
  clampView,
  zoomView,
  panView,
  wheelZoomFactor,
  xOfTime,
  timeAtX,
  isZoomed,
  pickTickStep,
  majorTicks,
  formatTick,
  normalizeRegion,
  dragRegionEnd,
} from "./timeline/math";

export interface TimelineProps {
  source?: import("./datasource").DataSource;
  channels?: import("./panels/registry").ChannelLike[];
  startNs: number;
  endNs: number;
  playheadNs: number;
  /** 视频轨 GOP 关键帧时刻（画为刻度） */
  keyframeTimes: number[];
  /** Read-only recording landmarks in nanoseconds, distinct from user annotations. */
  momentTimes?: readonly number[];
  /** W6：这个包上次保存的可见范围（放大过才有）；重新挂载时接着用 */
  view?: TimeRange | null;
  /** W6：可见范围变了（回整段报 null）——上层随布局保存 */
  onViewChange?: (view: TimeRange | null) => void;
  /** E6：各视频轨的已缓冲时间段（绝对 ns；稀疏模式 1Hz 采样） */
  bufferedTracks?: { startNs: number; endNs: number }[][];
  /** U4：标注旗标（概览条上的小旗；有 note 的时间点） */
  annotations?: Annotation[];
  markEvent?:(ns:number,note:string,end?:number)=>void;
  /** U4：消息热度（整段均分为 buckets 份，每份的消息条数；未传不画） */
  heat?: number[];
  onSeek: (timeNs: number) => void;
  // ---- 传输控制（可选：桌面分支暂不传） ----
  playing?: boolean;
  onTogglePlay?: () => void;
  onReplay?: () => void;
  /** 循环播放开关。有循环区间时在区间内循环，否则整段循环 */
  loop?: boolean;
  onToggleLoop?: () => void;
  speed?: number;
  onSpeedChange?: (v: number) => void;
  // ---- 步进与循环区间（可选） ----
  /** 步进：沿方向数 count 帧（Shift ×10）。对齐到帧表的事在 App 里做 */
  onStep?: (dir: 1 | -1, count?: number) => void;
  /** 循环区间（A/B）；null 表示整段 */
  loopRegion?: TimeRange | null;
  onLoopRegionChange?: (region: TimeRange | null) => void;
}

/* ---- 播放器的传输控制用统一的图标集；主播放键的图标略大 ---- */
const TRANSPORT_ICON = 15;
const PRIMARY_ICON = 15;

const SPEEDS = [0.1, 0.25, 0.5, 1, 2, 4, 8, 16];
const QUICK_SPEEDS = [0.5, 1, 2, 4];
const MORE_SPEEDS = SPEEDS.filter(v => !QUICK_SPEEDS.includes(v));
/** 循环区间手柄的命中半宽（像素） */
const HANDLE_HIT_PX = 5;
/** 拖动定位时数据路径的 seek 间隔：面板数据本来只有 ~10fps，更频繁只会空转 */
const SCRUB_SEEK_MS = 66;
/** 次刻度之间至少隔这么多像素才画 */
const MINOR_TICK_MIN_PX = 7;

type Drag =
  | { kind: "scrub" }
  | { kind: "pan"; startX: number; startView: TimeRange }
  | { kind: "region"; anchor: number }
  | { kind: "handle"; end: "a" | "b" }
  | { kind: "overview" };

/** Only mount the frame inspector while expanded. It must never cover the scrub area. */
function FrameSync({ start, playing }: { start: number; playing?:boolean }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const refresh = () => {
      const head = getPlayheadValue();
      let ready=0;
      const rows = Array.from(document.querySelectorAll<HTMLCanvasElement>("[data-xv-video] canvas"), canvas => {
        const pts = frameTimeUs(canvas) * 1000;
        const id = canvas.closest<HTMLElement>("[data-xv-video]")?.dataset.xvVideo;
        if(Number.isFinite(pts))ready++;
        const source=canvas.closest<HTMLElement>("[data-source-label]")?.dataset.sourceLabel??"A";
        return source+" #" + id + "   " + (Number.isFinite(pts)
          ? ((pts - start) / 1e9).toFixed(3) + " s    Δ " + offsetMs(pts/1000,head).toFixed(1) + " ms" : "—");
      });
      if (ref.current) ref.current.textContent = [t(playing?"ux.playing":"ux.paused")+" · "+t("ux.displayed")+" "+ready+"/"+rows.length,...rows].join("   ·   ");
    };
    refresh();
    const timer = setInterval(refresh, 150);
    return () => clearInterval(timer);
  }, [start, playing]);
  return <pre ref={ref} className="xv-frame-sync" aria-label={t("player.sync")} tabIndex={0} />;
}

/** 播放头时间标签：订阅高频时间源直改文本（60fps 平滑，不触发重渲染）。 */
function PlayheadTime({ startNs, fallback }: { startNs: number; fallback: number }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const fbRef = useRef(fallback);
  fbRef.current = fallback;
  useEffect(() => {
    const paint = (t: number) => {
      const el = ref.current;
      if (!el) return;
      const ns = t || fbRef.current;
      updateReadout(el, `${((ns - startNs) / 1e9).toFixed(2)}s`);
    };
    paint(getPlayheadValue());
    return subscribePlayhead(paint);
  }, [startNs]);
  return <span ref={ref} className="xv-player__time" />;
}

const isAscending = (arr: number[]) => {
  for (let i = 1; i < arr.length; i++) if (arr[i] < arr[i - 1]) return false;
  return true;
};

/** 升序数组里第一个 ≥ t 的下标。 */
function lowerBound(arr: number[], t: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 循环区间的数值输入（W6）：起止各一个，单位秒、相对录制开头（与标尺、播放头时间同一口径）。
 * 回车或失焦提交；填反了就对调，空白或非法值退回当前值。
 */
function LoopRegionEditor({ region, startNs, endNs, durationSec, onChange }: {
  region: TimeRange;
  startNs: number;
  endNs: number;
  durationSec: string;
  onChange: (region: TimeRange | null) => void;
}) {
  const secOfNs = (ns: number) => ((ns - startNs) / 1e9).toFixed(3);
  const [draft, setDraft] = useState<{ a: string; b: string } | null>(null);
  const commit = () => {
    if (!draft) return;
    const { a, b } = draft;
    setDraft(null);
    const toNs = (text: string, fallback: number) => {
      const sec = Number(text);
      return text.trim() === "" || !Number.isFinite(sec) ? fallback : Math.round(startNs + Math.max(0, Math.min((endNs - startNs) / 1e9, sec)) * 1e9);
    };
    let na = toNs(a, region.a);
    let nb = toNs(b, region.b);
    if (na > nb) [na, nb] = [nb, na];
    if (nb - na < 1e6) return; // 不足 1ms：当作没改
    if (na === region.a && nb === region.b) return;
    onChange({ a: na, b: nb });
  };
  const total = (endNs - startNs) / 1e9;
  const input = (end: "a" | "b") => (
    <input
      className="xv-input xv-tl-region__input"
      type="number"
      step={0.001}
      min={end === "a" ? 0 : Number(secOfNs(region.a)) + 0.001}
      max={end === "a" ? Number(secOfNs(region.b)) - 0.001 : total}
      value={draft?.[end] ?? secOfNs(end === "a" ? region.a : region.b)}
      onChange={(e) => setDraft((d) => ({ a: end === "a" ? e.target.value : d?.a ?? secOfNs(region.a), b: end === "b" ? e.target.value : d?.b ?? secOfNs(region.b) }))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setDraft(null);
      }}
      aria-label={t(end === "a" ? "player.regionStartSec" : "player.regionEndSec")}
      title={t(end === "a" ? "player.regionStartTitle" : "player.regionEndTitle")}
      data-xv-region-end={end}
    />
  );
  return (
    <span className="xv-tl-region" data-xv-region={`[${secOfNs(region.a)}, ${secOfNs(region.b)}]`}>
      <span className="xv-tl-region__label">{t("player.regionShort", { sec: durationSec })}</span>
      {input("a")}
      <span className="xv-tl-region__sep">–</span>
      {input("b")}
      <Button
        variant="ghost"
        size="sm"
        icon="close"
        onClick={() => onChange(null)}
        title={t("player.regionClearTitle", { a: secOfNs(region.a), b: secOfNs(region.b) })}
        aria-label={t("player.regionClearSec", { sec: durationSec })}
      />
    </span>
  );
}

export function Timeline(props: TimelineProps) {
  const [showEvents, expand] = useState(false);
  const [more, showMore] = useState(false);
  const [syncOpen, showSync] = useState(false);
  const labels = localWords(words[getLang()]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef(props);
  stateRef.current = props;
  /** 放大时要显示「显示全部」按钮——这是时间轴里唯一进 React 状态的视图信息，缩放与平移本身只在闭包里 */
  const [zoomed, setZoomed] = useState(false);
  const apiRef = useRef<{ fitAll: () => void } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf = 0;

    // ---- 画布分段的高度以样式表为准（.xv-timeline 上的变量），改样式不用改这里 ----
    const css = getComputedStyle(canvas);
    const px = (name: string, fallback: number) => parseFloat(css.getPropertyValue(`--xv-tl-${name}-h`)) || fallback;
    const RULER_H = px("ruler", 14);
    const TRACK_H = px("track", 20);
    const OVERVIEW_Y = RULER_H + TRACK_H;
    const REGION_BAR_H = 3;
    const HANDLE_H = 11;

    let view: TimeRange = { a: 0, b: 0 }; // 可见范围
    let full: TimeRange = { a: 0, b: 0 }; // 整段
    let haveFull = false;
    let isZoom = false;
    let drag: Drag | null = null;
    /** 框选、拖手柄过程中的区间：松手才提交给上层（播放循环按它循环） */
    let dragRegion: TimeRange | null = null;
    let pendingSeek: number | null = null;
    let lastSeekAt = 0;
    let lastAttrs = "";
    let lastPlayhead = Number.NaN;
    /** 上次报给上层的可见范围（W6）：值没变不报——draw 每一帧都会走到 setView */
    let lastReported: TimeRange | null | undefined;
    /** 上层给的可见范围（换包 / 载入布局时会变）：与我们画着的不一致才照它来 */
    let lastGiven: TimeRange | null | undefined;
    let kfSrc: number[] | null = null;
    let kf: number[] = [];
    // Read geometry after layout, never immediately after a clock label write.
    let w = canvas.clientWidth, h = canvas.clientHeight;
    let painted: unknown[] = [];
    let maxH = 1;
    let labels: {tick: number; text: string; x: number}[] = [];
    const invalidate = () => { painted = []; };
    const unsubscribe = subscribeTheme(invalidate);
    document.fonts.addEventListener("loadingdone", invalidate);
    canvas.addEventListener("contextrestored", invalidate);

    const clampT = (t: number) => Math.max(full.a, Math.min(full.b, t));
    const sameView = (x: TimeRange | null | undefined, y: TimeRange | null | undefined) =>
      x === y || (!!x && !!y && x.a === y.a && x.b === y.b);
    const setView = (v: TimeRange) => {
      view = v;
      const z = isZoomed(v, full);
      if (z !== isZoom) {
        isZoom = z;
        setZoomed(z);
      }
      // W6：放大过的可见范围报给上层随布局保存，回整段报 null
      const report: TimeRange | null = z ? v : null;
      if (sameView(report, lastReported)) return;
      lastReported = report;
      stateRef.current.onViewChange?.(report);
    };
    /** 上层给的可见范围（载入了这个包保存的布局）：照它来 */
    const adoptGiven = () => {
      const given = stateRef.current.view ?? null;
      if (given === lastGiven) return;
      lastGiven = given;
      if (sameView(given, lastReported)) return;
      setView(given && isZoomed(given, full) ? clampView(given, full) : { ...full });
    };
    const fitAll = () => setView({ ...full });
    apiRef.current = { fitAll };

    const rectWidth = () => canvas.getBoundingClientRect().width;
    /** 指针处的时刻：默认按可见范围换算；概览条上是按整段换算 */
    const timeOf = (clientX: number, range: TimeRange = view) =>
      clampT(timeAtX(clientX - canvas.getBoundingClientRect().left, range, rectWidth()));
    const region = (): TimeRange | null => dragRegion ?? stateRef.current.loopRegion ?? null;
    const handleAt = (x: number): "a" | "b" | null => {
      const r = region();
      if (!r) return null;
      const w = rectWidth();
      if (Math.abs(x - xOfTime(r.a, view, w)) <= HANDLE_HIT_PX) return "a";
      if (Math.abs(x - xOfTime(r.b, view, w)) <= HANDLE_HIT_PX) return "b";
      return null;
    };
    /** 游标立刻跟上（高频时间源）；数据路径限频，松手时补最后一次 */
    const seekData = (t: number, force = false) => {
      setPlayheadValue(t);
      const now = performance.now();
      if (!force && now - lastSeekAt < SCRUB_SEEK_MS) {
        pendingSeek = t;
        return;
      }
      pendingSeek = null;
      lastSeekAt = now;
      stateRef.current.onSeek(t);
    };
    const flushSeek = () => {
      if (pendingSeek === null) return;
      const t = pendingSeek;
      pendingSeek = null;
      lastSeekAt = performance.now();
      stateRef.current.onSeek(t);
    };

    const endDrag = () => {
      if (!drag) return;
      if (drag.kind === "scrub") {
        flushSeek();
      } else if (drag.kind === "region" || drag.kind === "handle") {
        const next = normalizeRegion(dragRegion);
        dragRegion = null;
        const cur = stateRef.current.loopRegion ?? null;
        const unchanged =
          (!next && !cur) || (!!next && !!cur && next.a === cur.a && next.b === cur.b);
        if (!unchanged) stateRef.current.onLoopRegionChange?.(next);
      }
      drag = null;
      canvas.style.cursor = "";
    };

    const draw = () => {
      const s = stateRef.current;
      const { startNs, endNs, keyframeTimes } = s;
      // 换了包：可见范围回到整段（W6：这个包保存过放大范围就接着用——上层随后会给，见 adoptGiven）
      if (!haveFull || full.a !== startNs || full.b !== endNs) {
        full = { a: startNs, b: endNs };
        haveFull = true;
        endDrag();
        lastGiven = undefined;
        setView({ ...full });
      }
      adoptGiven();
      // 播放中读高频时间源（60fps 平滑）；暂停/seek 时 store 由 App 镜像，值一致
      const playheadNs = getPlayheadValue() || s.playheadNs;
      if (kfSrc !== keyframeTimes) {
        kfSrc = keyframeTimes;
        kf = isAscending(keyframeTimes) ? keyframeTimes : [...keyframeTimes].sort((x, y) => x - y);
      }

      // 游标自己走出可见范围（播放、别处 seek、步进）：视图跟着翻页——向右出去，游标落在左边缘；
      // 向左出去，落在右边缘，前面留出刚走过的那一段。
      // 用户正在缩放/平移时不跟——那是用户把游标移出视野的。
      // 第一帧也不跟（W6）：打开包时接上的是保存的可见范围，游标多半在它外面——要等游标真的动了才翻页，
      // 否则刚恢复的范围立刻被翻到游标那里、再被存回去
      if (
        !Number.isNaN(lastPlayhead) &&
        playheadNs !== lastPlayhead &&
        isZoom &&
        (playheadNs < view.a || playheadNs > view.b) &&
        (!drag || drag.kind === "scrub")
      ) {
        const span = view.b - view.a;
        const backwards = playheadNs < view.a;
        setView(clampView({ a: backwards ? playheadNs - span : playheadNs, b: backwards ? playheadNs : playheadNs + span }, full));
      }
      const dpr = window.devicePixelRatio || 1;
      const reg = region();
      const inputs = [w,h,dpr,view,reg,drag,kf,s.heat,s.bufferedTracks,s.annotations,s.momentTimes];
      const unchanged = inputs.every((input, i) => input === painted[i]);
      const previous = lastPlayhead;
      lastPlayhead = playheadNs;
      if (unchanged && previous === playheadNs) return;
      // Canvas dimensions are integers. Fractional zoom otherwise reallocates
      // the buffer every tick even though its CSS dimensions haven't changed.
      const width = Math.floor(w * dpr), height = Math.floor(h * dpr);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx || w <= 0 || h <= 0) return invalidate();
      painted = inputs;

      const span = view.b - view.a;
      const xOf = (t: number) => xOfTime(t, view, w);
      const px = xOf(playheadNs);
      // The unzoomed playhead has a 4 px arrow. Repaint its entire sweep
      // (including backwards seeks) in device pixels to avoid seams at 125%.
      const partial = unchanged && !isZoom && !drag && span > 0;
      let fromX = 0, toX = w;
      if (partial) {
        const old = xOf(previous);
        const left = Math.floor((Math.min(old, px) - 5) * dpr);
        const right = Math.ceil((Math.max(old, px) + 5) * dpr);
        // Include a one-pixel stroke on either side of the clip.
        fromX = Math.max(0, left / dpr - 1);
        toX = Math.min(w, right / dpr + 1);
        ctx.save();
        ctx.resetTransform();
        ctx.beginPath();
        ctx.rect(left, 0, right - left, height);
        ctx.clip();
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // 给 e2e 与诊断看的可见范围与区间（秒，相对起始时刻）
      const rel = (t: number) => ((t - startNs) / 1e9).toFixed(3);
      const attrs = [rel(view.a), rel(view.b), isZoom, reg ? rel(reg.a) : "", reg ? rel(reg.b) : ""].join("|");
      if (attrs !== lastAttrs) {
        lastAttrs = attrs;
        canvas.dataset.viewA = rel(view.a);
        canvas.dataset.viewB = rel(view.b);
        canvas.dataset.zoomed = String(isZoom);
        canvas.dataset.regionA = reg ? rel(reg.a) : "";
        canvas.dataset.regionB = reg ? rel(reg.b) : "";
      }

      // 背景
      ctx.fillStyle = themeColor("--xv-canvas-bg");
      ctx.fillRect(0, 0, w, h);

      // 已播放的部分（只在轨道段）
      ctx.fillStyle = themeColor("--xv-bg-active");
      ctx.fillRect(0, RULER_H, Math.max(0, px), TRACK_H);

      // U4 消息热度：轨道段背景的细柱（按整段均分桶，高度 = 消息占比），垫在关键帧下面
      const heat = s.heat;
      if (heat && heat.length > 0) {
        if (!partial) maxH = Math.max(1, ...heat);
        const bw = w / heat.length;
        ctx.fillStyle = themeColor("--xv-canvas-grid");
        const last = Math.min(heat.length, Math.floor(toX / bw) + 1);
        for (let i = Math.floor(fromX / bw); i < last; i++) {
          if (heat[i] <= 0) continue;
          const bh = Math.min(TRACK_H - REGION_BAR_H - 2, ((heat[i] / maxH) * (TRACK_H - REGION_BAR_H - 2)) | 0);
          if (bh < 1) continue;
          const x = i * bw;
          ctx.fillRect(x, RULER_H + TRACK_H - REGION_BAR_H - bh, Math.max(1, bw - 0.5), bh);
        }
      }

      // 关键帧刻度：只画可见的
      ctx.fillStyle = themeColor("--xv-canvas-tick");
      const kfTop = RULER_H + 3;
      const kfH = TRACK_H - 6 - REGION_BAR_H;
      const firstTick = partial ? timeAtX(fromX, view, w) : view.a;
      const lastTick = partial ? timeAtX(toX, view, w) : view.b;
      for (let i = lowerBound(kf, firstTick); i < kf.length && kf[i] <= lastTick; i++) {
        ctx.fillRect(xOf(kf[i]) - 0.5, kfTop, 1, kfH);
      }

      // 标尺：主刻度带标签，次刻度只有线
      const step = pickTickStep(view, w, w > 880 ? 108 : 72);
      const monoFont = themeColor("--xv-font-mono", "monospace");
      ctx.fillStyle = themeColor("--xv-canvas-label");
      ctx.font = `10px ${monoFont}`;
      const labelH = 10;
      if (!partial) {
        labels = [];
        for (const t of majorTicks(view, step.ns, startNs)) {
          const tick = xOf(t);
          const raw = formatTick(t - startNs, step.ns);
          const text = step.ns >= 1e9 ? raw.padStart(5, "0") : raw;
          const x = Math.max(1, Math.min(tick + 3, w - ctx.measureText(text).width - 1));
          labels.push({tick, text, x});
        }
      }
      for (const {tick, text, x} of labels) {
        if (tick >= fromX && tick <= toX) ctx.fillRect(tick - 0.5, RULER_H - 5, 1, 5);
        ctx.fillText(text, x, labelH);
      }
      const minorNs = step.ns / step.divisions;
      if ((minorNs / span) * w >= MINOR_TICK_MIN_PX) {
        ctx.fillStyle = themeColor("--xv-canvas-tick");
        for (let t = Math.ceil((firstTick - startNs) / minorNs) * minorNs + startNs; t <= lastTick; t += minorNs) {
          ctx.fillRect(xOf(t) - 0.5, RULER_H - 2.5, 1, 2.5);
        }
      }
      // 标尺与轨道之间的分界线
      ctx.fillStyle = themeColor("--xv-border");
      ctx.fillRect(0, RULER_H - 0.5, w, 1);

      // E6 缓冲前沿：每条视频轨一行 2px 覆盖条（已装载 GOP 的时间段，成功色半透明）
      const buffered = s.bufferedTracks;
      if (buffered && buffered.length > 0) {
        const barH = Math.max(1, Math.min(2, Math.floor((TRACK_H - 6) / buffered.length)));
        const spanNs = endNs - startNs || 1;
        for (let ti = 0; ti < buffered.length; ti++) {
          const y = RULER_H + 3 + ti * (barH + 1);
          if (y + barH > RULER_H + TRACK_H) break;
          ctx.fillStyle = themeColor("--xv-ok");
          ctx.globalAlpha = 0.75;
          for (const sp of buffered[ti]) {
            const x1 = ((sp.startNs - startNs) / spanNs) * w;
            const x2 = ((sp.endNs - startNs) / spanNs) * w;
            if (x2 < fromX || x1 > toX) continue;
            ctx.fillRect(Math.max(0, x1), y, Math.min(w, x2) - Math.max(0, x1), barH);
          }
          ctx.globalAlpha = 1;
        }
      }

      // 循环区间：贴着轨道底边的一条，两端竖起手柄
      if (reg) {
        const xa = xOf(reg.a);
        const xb = xOf(reg.b);
        const barY = RULER_H + TRACK_H - REGION_BAR_H;
        ctx.fillStyle = themeColor("--xv-accent");
        ctx.fillRect(xa, barY, Math.max(2, xb - xa), REGION_BAR_H);
        ctx.fillRect(xa - 1, barY - HANDLE_H + REGION_BAR_H, 2, HANDLE_H);
        ctx.fillRect(xb - 1, barY - HANDLE_H + REGION_BAR_H, 2, HANDLE_H);
      }

      if (s.momentTimes) {
        ctx.fillStyle = themeColor("--xv-series-2");
        const y = RULER_H + TRACK_H / 2;
        for (const at of s.momentTimes) {
          if (at < view.a || at > view.b) continue;
          const x = xOf(at);
          ctx.beginPath();
          ctx.moveTo(x,y-4);
          ctx.lineTo(x+4,y);
          ctx.lineTo(x,y+4);
          ctx.lineTo(x-4,y);
          ctx.fill();
        }
      }

      // 游标
      ctx.fillStyle = themeColor("--xv-accent");
      ctx.fillRect(px - 1, RULER_H - 4, 2, TRACK_H + 4);
      ctx.beginPath();
      ctx.moveTo(px - 4, RULER_H - 4);
      ctx.lineTo(px + 4, RULER_H - 4);
      ctx.lineTo(px, RULER_H + 1);
      ctx.fill();

      // 概览条：放大后标出整段里可见的一段；标注画小旗（按整段定位，始终可见）
      ctx.fillStyle = themeColor("--xv-border");
      ctx.fillRect(0, OVERVIEW_Y, w, 1);
      const ann = s.annotations ?? [];
      const ovY = OVERVIEW_Y + 1;
      const ovH = Math.max(1, h - ovY);
      const spanAll = endNs - startNs || 1;
      for (const a of ann) {
        const ax = ((a.timeNs - startNs) / spanAll) * w;
        if (ax < -2 || ax > w + 2) continue;
        ctx.fillStyle = themeColor("--xv-highlight");
        ctx.fillRect(ax - 0.5, ovY, 1.5, ovH);
        ctx.fillRect(ax - 0.5, ovY, 4, 2); // 旗头的小横杠
      }
      if (isZoom) {
        // 整段是一条细线，可见的一段加粗成条（位置按整段算，不是按可见范围算）
        ctx.fillStyle = themeColor("--xv-accent-soft") ?? themeColor("--xv-accent");
        ctx.globalAlpha = 0.9;
        const oa = xOfTime(view.a, full, w);
        ctx.fillRect(oa, ovY, Math.max(3, xOfTime(view.b, full, w) - oa), ovH);
        ctx.globalAlpha = 1;
      }

      // The time readout is always visible above the track. Only overlay it on the
      // recording during a scrub or a close inspection, so markers stay legible.
      if (isZoom || drag?.kind === "scrub") {
        const cur = `${((playheadNs - startNs) / 1e9).toFixed(span < 5e9 ? 3 : 2)}s`;
        ctx.font = `10px ${monoFont}`;
        const curW = ctx.measureText(cur).width + 6;
        const curX = Math.min(Math.max(px + 4, 2), w - curW - 2);
        const curY = RULER_H + (TRACK_H - 14) / 2;
        ctx.fillStyle = themeColor("--xv-canvas-bg");
        ctx.fillRect(curX - 3, curY, curW, 14);
        ctx.fillStyle = themeColor("--xv-text");
        ctx.fillText(cur, curX, curY + 11);
      }

      if (partial) ctx.restore();
    };
    // Layout runs after rAF. Paint a resized track before that same frame
    // is composited, including when a hidden dock becomes visible again.
    const size = new ResizeObserver(() => {
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      draw();
    });
    size.observe(canvas);
    const tick = () => {
      draw();
      if (pendingSeek !== null && performance.now() - lastSeekAt >= SCRUB_SEEK_MS) flushSeek();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    // ---- 指针 ----
    const onPointerDown = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      if (x < 0 || x > r.width || y < 0 || y > r.height) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.preventDefault();
      const inOverview = y >= OVERVIEW_Y;
      const t = timeOf(e.clientX, inOverview ? full : view);
      // 按键已松开才收到按下（合成事件）：只当作一次点击定位
      if (e.buttons === 0) {
        if (y >= RULER_H && y < OVERVIEW_Y) seekData(t, true);
        return;
      }
      // 指针触发的聚焦不显示焦点环（那是给键盘到达用的；focusVisible 是较新的选项，旧浏览器忽略）
      canvas.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* 指针已经抬起：后面的移动不会来，按下时的那一次操作照常生效 */
      }
      if ((e.altKey || (e.shiftKey && !inOverview)) && !inOverview) {
        drag = { kind: "region", anchor: t };
        dragRegion = { a: t, b: t };
      } else if (inOverview) {
        drag = { kind: "overview" };
        const sp = view.b - view.a;
        setView(clampView({ a: t - sp / 2, b: t + sp / 2 }, full));
      } else if (y < RULER_H) {
        drag = { kind: "pan", startX: e.clientX, startView: { ...view } };
        canvas.style.cursor = "grabbing";
      } else {
        const handle = handleAt(x);
        if (handle) {
          drag = { kind: "handle", end: handle };
          dragRegion = { ...(region() ?? { a: t, b: t }) };
        } else {
          drag = { kind: "scrub" };
          seekData(t, true);
        }
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      if (!drag) {
        // 只是指针掠过：换成能提示操作的形状
        const onTrack = y >= RULER_H && y < OVERVIEW_Y;
        canvas.style.cursor = onTrack && handleAt(x) ? "ew-resize" : y < RULER_H ? "grab" : "crosshair";
        return;
      }
      // 没收到抬起就来了不带按键的移动：拖动早已结束
      if (e.pointerType === "mouse" && e.buttons === 0) {
        endDrag();
        return;
      }
      const t = timeOf(e.clientX, drag.kind === "overview" ? full : view);
      if (drag.kind === "scrub") {
        seekData(t);
      } else if (drag.kind === "pan") {
        const sp = drag.startView.b - drag.startView.a;
        setView(panView(drag.startView, (-((e.clientX - drag.startX) / r.width)) * sp, full));
      } else if (drag.kind === "region") {
        dragRegion = { a: drag.anchor, b: t };
      } else if (drag.kind === "handle") {
        dragRegion = dragRegionEnd(dragRegion ?? region() ?? { a: t, b: t }, drag.end, t);
      } else {
        const sp = view.b - view.a;
        setView(clampView({ a: t - sp / 2, b: t + sp / 2 }, full));
      }
    };

    // ---- 滚轮：缩放；横向滚动或 Shift 平移 ----
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      // 按行/页滚动的设备折算成像素
      const unit = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? r.width : 1;
      // 浏览器可能已经把 Shift+滚轮换成了横向滚动（deltaX 有值、deltaY 为 0），所以取两者里不为零的那个
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      const sp = view.b - view.a;
      if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) {
        setView(panView(view, (delta / r.width) * sp, full));
      } else {
        setView(zoomView(view, timeAtX(e.clientX - r.left, view, r.width), wheelZoomFactor(dy), full));
      }
    };

    const zoomAroundCenter = (factor: number) =>
      setView(zoomView(view, view.a + (view.b - view.a) / 2, factor, full));

    const onKeyDown = (e: KeyboardEvent) => {
      const s = stateRef.current;
      switch (e.key) {
        case "ArrowLeft":
        case "ArrowRight":
          e.preventDefault();
          s.onStep?.(e.key === "ArrowRight" ? 1 : -1, e.shiftKey ? 10 : 1);
          break;
        case "Home":
          e.preventDefault();
          s.onSeek(full.a);
          break;
        case "End":
          e.preventDefault();
          s.onSeek(full.b);
          break;
        case "+":
        case "=":
          e.preventDefault();
          zoomAroundCenter(1.5);
          break;
        case "-":
        case "_":
          e.preventDefault();
          zoomAroundCenter(1 / 1.5);
          break;
        case "Escape":
          if (s.loopRegion) s.onLoopRegionChange?.(null);
          break;
      }
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("keydown", onKeyDown);
    canvas.addEventListener("dblclick", fitAll);
    const end = () => endDrag();
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);
    canvas.addEventListener("lostpointercapture", end);

    return () => {
      cancelAnimationFrame(raf);
      size.disconnect();
      unsubscribe();
      document.fonts.removeEventListener("loadingdone", invalidate);
      canvas.removeEventListener("contextrestored", invalidate);
      apiRef.current = null;
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("keydown", onKeyDown);
      canvas.removeEventListener("dblclick", fitAll);
      canvas.removeEventListener("pointerup", end);
      canvas.removeEventListener("pointercancel", end);
      canvas.removeEventListener("lostpointercapture", end);
    };
  }, []);

  const total = ((props.endNs - props.startNs) / 1e9).toFixed(2);
  const regionSec = props.loopRegion ? ((props.loopRegion.b - props.loopRegion.a) / 1e9).toFixed(2) : "";
  const loopTitle = props.loop
    ? props.loopRegion
      ? t("player.loopOnRange", { sec: regionSec })
      : t("player.loopOnFull")
    : t("player.loopOff");

  const markedTimes = useMemo(() => new Set(props.annotations?.map(a => a.timeNs)), [props.annotations]);
  const marked = !props.playing && markedTimes.has(props.playheadNs);
  const markLabel = marked ? labels.marked : t("panel.annotateCmd");
  const speed = props.speed ?? 1;
  const quickSpeed = QUICK_SPEEDS.includes(speed);
  const playLabel = t(props.playing ? "player.pause" : "player.play");
  return (
    <div className="xv-transport">
      <div className="xv-player">
        <div className="xv-transport-bar">
          <div className="xv-transport-left">
            <div className="xv-transport-readout">
              <PlayheadTime startNs={props.startNs} fallback={props.playheadNs} />
              <span className="xv-player__dur">/ {total}s</span>
            </div>
            <div className="xv-transport-options" data-expanded={more}>
              <Button variant="ghost" size="sm" disabled={!props.onTogglePlay}
                title={t("player.rewind")} aria-label={t("player.rewind")} onClick={() => props.onSeek(props.startNs)}>
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path d="M2 3v10M9 4 5 8l4 4M14 4l-4 4 4 4"/>
                </svg>
              </Button>
              <Button variant="ghost" size="sm" icon="replay" disabled={!props.onReplay} onClick={props.onReplay}
                title={t("player.replay")} aria-label={t("player.replayAria")} />
              <Button variant="ghost" size="sm" icon="loop" disabled={!props.onToggleLoop} onClick={props.onToggleLoop}
                title={loopTitle} aria-label={t("player.loop")} active={props.loop} aria-pressed={!!props.loop} />
              {props.markEvent && (
                <Button variant="ghost" size="sm" icon="activity" title={t("ux.events")} aria-label={t("ux.events")}
                  active={showEvents} aria-expanded={showEvents} onClick={() => expand(!showEvents)}>
                  <span>{t("ux.events")}</span>
                </Button>
              )}
              <Button variant="ghost" size="sm" icon="video" className="xv-transport-sync" active={syncOpen}
                aria-label={t("player.sync")} title={t("player.sync")} aria-expanded={syncOpen} onClick={() => showSync(!syncOpen)}>
                <span>{t("player.sync")}</span>
              </Button>
            </div>
          </div>

          <div className="xv-player__center" role="group" aria-label={labels.transport}>
            <button type="button" className="xv-player__btn" disabled={!props.onStep}
              title={labels.previous} aria-label={labels.previous} aria-keyshortcuts="ArrowLeft"
              onClick={e => props.onStep?.(-1, e.shiftKey ? 10 : 1)}>
              <Icon name="skip-back" size={TRANSPORT_ICON} />
            </button>
            <button type="button" className={props.playing ? "xv-player__btn xv-player__btn--primary is-active" : "xv-player__btn xv-player__btn--primary"}
              onClick={props.onTogglePlay} disabled={!props.onTogglePlay} title={playLabel} aria-label={playLabel} aria-keyshortcuts="Space">
              <Icon name={props.playing ? "pause" : "play"} size={PRIMARY_ICON} />
            </button>
            <button type="button" className="xv-player__btn" disabled={!props.onStep}
              title={labels.next} aria-label={labels.next} aria-keyshortcuts="ArrowRight"
              onClick={e => props.onStep?.(1, e.shiftKey ? 10 : 1)}>
              <Icon name="skip-forward" size={TRANSPORT_ICON} />
            </button>
          </div>

          <div className="xv-player__side xv-player__side--right">
            <select className="xv-select xv-compact-speed" aria-label={t("player.speedAria")} value={speed}
              disabled={!props.onSpeedChange} onChange={e => props.onSpeedChange?.(Number(e.target.value))}>
              {SPEEDS.map(v => <option key={v} value={v}>{v}×</option>)}
            </select>
            <div className="xv-seg" role="radiogroup" aria-label={t("player.speedAria")} title={t("player.speed")}>
              {QUICK_SPEEDS.map(v => (
                <button key={v} type="button" role="radio" aria-checked={speed === v} disabled={!props.onSpeedChange}
                  className={speed === v ? "xv-seg__item xv-seg__item--on" : "xv-seg__item"}
                  onClick={() => props.onSpeedChange?.(v)} title={t("player.speedAria") + " " + v + "×"}>
                  {v}×
                </button>
              ))}
              <select className="xv-player__speed" value={quickSpeed ? "" : speed} disabled={!props.onSpeedChange}
                onChange={e => e.target.value !== "" && props.onSpeedChange?.(Number(e.target.value))}
                title={t("player.speedAria")} aria-label={t("player.speedAria")}>
                {quickSpeed && <option value="">…</option>}
                {MORE_SPEEDS.map(v => <option key={v} value={v}>{v}×</option>)}
              </select>
            </div>
            <span className="xv-transport-shared" title={labels.sharedHint}>{labels.shared}</span>
            {props.markEvent && (
              <Button size="sm" variant="ghost" className="xv-transport-mark" title={markLabel} aria-label={markLabel}
                active={marked} disabled={!props.onTogglePlay || marked}
                onClick={() => props.markEvent?.(props.playing ? getPlayheadValue() : props.playheadNs, "")}>
                <svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.4" fill="none" aria-hidden="true">
                  <path d="M12.5 8v6L8 11l-4.5 3V3a1 1 0 0 1 1-1H9"/>
                  <path d={marked ? "m9.5 4 1.8 1.7L15 2" : "M12.5 1v5M10 3.5h5"}/>
                </svg>
                <span>{t("lab.mark")}</span>
              </Button>
            )}
            <Button size="sm" variant="ghost" className="xv-transport-more" icon="sliders" title={labels.more}
              aria-label={labels.more} aria-expanded={more} active={more} onClick={() => showMore(!more)} />
          </div>
        </div>
        {syncOpen && <FrameSync start={props.startNs} playing={props.playing} />}
        {(props.loopRegion || zoomed) && (
          <div className="xv-transport-range">
            {props.loopRegion && <LoopRegionEditor region={props.loopRegion} startNs={props.startNs}
              endNs={props.endNs} durationSec={regionSec} onChange={r => props.onLoopRegionChange?.(r)} />}
            {zoomed && <Button variant="ghost" size="sm" onClick={() => apiRef.current?.fitAll()} title={t("player.showAllTitle")}>
              {t("player.showAll")}
            </Button>}
          </div>
        )}
      </div>
      <canvas
        ref={canvasRef}
        className="xv-timeline"
        role="slider"
        tabIndex={0}
        aria-label={t("player.timeline")}
        aria-valuemin={0}
        aria-valuemax={Number(total)}
        aria-valuenow={Number(((props.playheadNs - props.startNs) / 1e9).toFixed(2))}
        aria-valuetext={`${((props.playheadNs - props.startNs) / 1e9).toFixed(2)}s`}
      />
      {showEvents && props.markEvent && <EventTrack player={props} annotations={props.annotations??[]} mark={props.markEvent}/>}
    </div>
  );
}
