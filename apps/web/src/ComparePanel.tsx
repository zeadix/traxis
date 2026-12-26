import { Button } from "./ui/Button";
import { PanelStatus } from "./panels/PanelStatus";
import { TopicSelect } from "./ui/TopicSelect";
/**
 * 多包对比（C14 + J1）：同一通道+字段在两个 XVP 包中的曲线叠加与差异统计；
 * 时间偏移对齐（B 包时间轴平移 offset 后与 A 对齐，版本 A/B 起点不同时可校准）；
 * 并排图像对比（A | B 各选一个图像通道，随播放头更新）。
 * 播放头共享（两包用相同时间轴 seek + 偏移），用于版本 A/B 回归对比。
 */
import type { DataSource } from "./datasource";
import {ensurePacksForChannels} from "./loader";
import { ImageSwap, readImage } from "./imageFetch";
import { compare, type AlignMode } from "./analysis";
import { downloadCsv, htmlReport } from "./review";
import { isPointValue, type SeriesValue } from "./seriesValues";
import {useEffect, useMemo, useRef, useState, type CSSProperties} from "react";
import { useElementSize } from "./useElementSize";
import type { XvpPackage } from "./wasm";
import { cssColor, themeColor } from "./theme";
import { t } from "./i18n";

export interface ComparePanelProps {
  offsetMs?:number;
  setOffsetMs?:(ms:number)=>void;
  pkgA: XvpPackage | null;
  pkgB: XvpPackage | null;
  channelsA: { id: number; topic: string; paths?: string[]; schemaName?: string }[];
  channelsB: { id: number; topic: string; paths?: string[]; schemaName?: string }[];
  t0: number;
  t1: number;
  /** 当前播放头（ns）——并排图像取图用 */
  timeNs: number;
  onSeek?: (ns: number) => void;
  labelA?: string;
  labelB?: string;
}

interface Series {
  times: number[];
  values: SeriesValue[];
  min: number;
  max: number;
  count: number;
  mean: number;
}

// Lazy range reads replace the query facade on every page fault. Only a new
// recording should reset the user's comparison settings or release its image.
function recordingOf(pkg: XvpPackage | null): object | null {
  const ds = pkg as DataSource | null;
  return ds?.recordingIdentity ?? ds?.info ?? pkg;
}

function useDensePack(pkg:XvpPackage|null,id?:number|null){
  const [ready,setReady]=useState(0);
  useEffect(()=>{
    const ds=pkg as DataSource|null;
    if(!ds?.ensurePack||ds.block_lazy||id==null)return;
    let cancelled=false;
    void ensurePacksForChannels(ds,ds.baseUrl,[id]).then(({loadedPacks})=>{
      if(!cancelled&&loadedPacks.length)setReady(v=>v+1);
    });
    return ()=>{cancelled=true;};
  },[pkg,id]);
  return ready;
}

/** 两条曲线的颜色：A 用第一个序列色，B 用第二个（都是 CSS 变量，画之前要解析） */
const COLORS = { a: "var(--xv-series-1)", b: "var(--xv-series-2)" };

/** 图像侧：A 或 B 的单边取图 + 绘制（image_message → Blob URL → img） */
function CompareImageSide({
  unavailable,
  pkg,
  channels,
  timeNs,
  label,
  color,
}: {
  unavailable?: string;
  pkg: XvpPackage | null;
  channels: { id: number; topic: string; paths?: string[]; schemaName?: string }[];
  timeNs: number;
  label: string;
  color: string;
}) {
  // 优先列图像通道（schema 含 Image 或 topic 提示），没有就全列（取图报错兜底）
  const imageChans = channels.filter((c) => (c as {kind?:string}).kind!=="video" && (c.schemaName?.includes("Image") || /image|camera/i.test(c.topic)));
  const list = imageChans.length > 0 ? imageChans : channels;
  const [chId, setChId] = useState<number | null>(imageChans[0]?.id ?? null);
  const [url, setUrl] = useState("");
  const [note, setNote] = useState<string | null>("");
  const recording = recordingOf(pkg);
  const ready=useDensePack(pkg,chId);
  const [swap] = useState(() => new ImageSwap());
  const last = useRef<number | null>(null);
  useEffect(()=>{setChId(imageChans[0]?.id??null)},[channels]);

  useEffect(() => {
    last.current = null;
    setUrl("");
    setNote("");
    return () => swap.clear();
  }, [recording, chId, swap]);

  useEffect(() => {
    if (!pkg || chId === null) return;
    const failed = (error: unknown) => {
      last.current = null;
      swap.clear();
      setNote(String(error).replace("Error:", "").trim().slice(0, 80) || null);
      setUrl("");
    };
    try {
      const stamp = pkg.latest_log_time?.(chId, timeNs);
      if (stamp != null && stamp >= 0 && stamp === last.current) return;
      const frame = readImage(pkg, chId, timeNs);
      last.current = stamp ?? null;
      swap.show(frame, next => {
        setUrl(next);
        setNote("");
      }, failed);
    } catch (error) {
      failed(error);
    }
  }, [pkg, chId, timeNs, ready, swap]);

  return (
    <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "var(--xv-space-4)" }}>
      <div style={{ display: "flex", gap: "var(--xv-space-6)", alignItems: "center" }}>
        <span className="xv-note" style={{ color }}>
          <span className="xv-swatch" style={{ "--xv-swatch": color } as CSSProperties} /> {label}
        </span>
        <TopicSelect
          className="xv-select"
          value={chId ?? ""}
          onChange={(e) => setChId(e.target.value === "" ? null : Number(e.target.value))}
          style={{ maxWidth: 200, flex: 1 }}
          aria-label={t("compare.imageChannelAria", { label })}
        >
          <option value="">{t("compare.pickImageChannel")}</option>
          {list.map((c) => (
            <option key={c.id} value={c.id} data-topic={c.topic}>
              {c.topic.split("/").pop()}
            </option>
          ))}
        </TopicSelect>
      </div>
      <div
        data-compare-image={label}
        style={{
          flex: 1,
          minHeight: 0,
          position: "relative",
          display: "grid",
          placeItems: "center",
          background: "var(--xv-bg-elevated)",
          border: "1px solid var(--xv-border)",
          borderRadius: "var(--xv-radius-md)",
          overflow: "hidden",
        }}
      >
        {url && !unavailable ? (
          <img src={url} alt={t("compare.imageAlt", { label })} style={{ width: "100%", height: "100%", position: "absolute", inset: 0, objectFit: "contain", display: "block" }} />
        ) : (
          <span style={{ fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)" }}>{unavailable || note || t(note===null ? "compare.noImage" : "panel.waitForImage")}</span>
        )}
      </div>
    </div>
  );
}

export function ComparePanel({ offsetMs: suppliedOffset, setOffsetMs: updateOffset,pkgA, pkgB, channelsA, channelsB, t0, t1, timeNs, onSeek, labelA = "A", labelB = "B" }: ComparePanelProps) {
  const [topic, setTopic] = useState("");
  const [path, setPath] = useState("");
  const [sA, setSA] = useState<Series | null>(null);
  const [sB, setSB] = useState<Series | null>(null);
  /** J1：B 包时间偏移（ms）——取 B 数据窗口平移，画的时候再平移回 A 时间轴 */

  // Standalone comparisons have no version controller.
  const recordingA = recordingOf(pkgA);
  const recordingB = recordingOf(pkgB);
  const [localOffset, setLocalOffset] = useState(0);
  useEffect(() => setLocalOffset(0), [recordingB]);
  const offsetMs = updateOffset ? suppliedOffset ?? 0 : localOffset;
  const setOffsetMs = updateOffset ?? setLocalOffset;
  const offsetNs = Math.round(offsetMs * 1e6);
  const lo=pkgB?Math.max(t0,pkgB.start_time_ns()+offsetNs):Infinity;
  const hi=pkgB?Math.min(t1,pkgB.end_time_ns()+offsetNs):-Infinity;
  const relative=(ns:number)=>((ns-t0)/1e9).toFixed(3);

  // 通道按 topic 名对齐（两包通道 id 可能不同）
  const chA = channelsA.find((c) => c.topic === topic);
  const chB = channelsB.find((c) => c.topic === topic);
  const error = topic && path && (!chA || !chB) ? t("compare.channelMissing") : "";
  const readyA=useDensePack(pkgA,chA?.id),readyB=useDensePack(pkgB,chB?.id);
  const paths = chA?.paths ?? chB?.paths ?? [];

  useEffect(() => {
    if (!topic || !path) {
      setSA(null);
      setSB(null);
      return;
    }
    const fetchSeries = (pkg: XvpPackage | null, ch: { id: number } | undefined, shift: number): Series | null => {
      if (!pkg || !ch) return null;
      try {
        const s = JSON.parse(pkg.numeric_series(ch.id, Math.max(0, t0 - shift), Math.max(0, t1 - shift), path, "")) as Series;
        if (shift !== 0) s.times = s.times.map((x) => x + shift); // 画回 A 时间轴
        return s;
      } catch {
        return null;
      }
    };
    // B：窗口平移 offset 再把时间轴平移回来 → 曲线在 A 轴上对齐
    setSA(fetchSeries(pkgA, chA, 0));
    setSB(fetchSeries(pkgB, chB, offsetNs));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topic, path, pkgA, pkgB, t0, t1, offsetNs,readyA,readyB]);

  const plotSize = useElementSize<HTMLDivElement>();
  const canvasRef = (node: HTMLCanvasElement | null) => {
    if (!node) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, plotSize.width);
    const h = Math.max(1, plotSize.height);
    node.width = w * dpr;
    node.height = h * dpr;
    const ctx = node.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const padL = 48;
    const padR = 12;
    const padT = 12;
    const padB = 22;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const all = [sA, sB].filter((s): s is Series => !!s && s.times.length > 0);
    if (all.length === 0) return;
    const vMin = Math.min(...all.map((s) => s.min));
    const vMax = Math.max(...all.map((s) => s.max));
    const vRange = vMax - vMin || 1;
    const tRange = Math.max(1, t1 - t0);
    ctx.strokeStyle = themeColor("--xv-canvas-grid");
    for (let g = 0; g <= 4; g++) {
      const y = padT + (plotH * g) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
    }
    const draw = (s: Series | null, color: string) => {
      if (!s || s.times.length === 0) return;
      ctx.strokeStyle = cssColor(color);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      // 没有值的点（inf / nan → null）把曲线断开
      let penDown = false;
      for (let i = 0; i < s.times.length; i++) {
        const val = s.values[i];
        if (!isPointValue(val)) {
          penDown = false;
          continue;
        }
        const x = padL + ((s.times[i] - t0) / tRange) * plotW;
        const y = padT + plotH - ((val - vMin) / vRange) * plotH;
        if (penDown) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        penDown = true;
      }
      ctx.stroke();
    };
    draw(sA, COLORS.a);
    draw(sB, COLORS.b);
    ctx.fillStyle = themeColor("--xv-canvas-label");
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(vMax.toFixed(1), 4, padT + 4);
    ctx.fillText(vMin.toFixed(1), 4, padT + plotH);
  };

  const [alignment,setAlignment]=useState<{ms:number;method:"lab.alignPeak"|"ux.fromStart";recording:object|null}>();
  const [units,setUnits]=useState({a:"",b:""});
  useEffect(()=>setUnits({a:"",b:""}),[recordingA,recordingB,topic,path]);
  const mismatch=!!units.a.trim()&&!!units.b.trim()&&units.a.trim()!==units.b.trim();
  function adjust(ms:number,method:"lab.alignPeak"|"ux.fromStart"){
    setAlignment({ms,method,recording:recordingB});
    setOffsetMs(ms);
  }
  const [threshold, setThreshold] = useState(0);
  const [mode,align]=useState<AlignMode>("exact");
  const [tolerance,limit]=useState(50);
  const changes = useMemo(() => !mismatch && sA && sB ? compare(sA,sB,mode,tolerance*1e6,threshold) : null, [sA,sB,threshold,mode,tolerance,mismatch]);
  const labels=["t (ns)",labelA+" · "+topic+"."+path,labelB+" · "+offsetMs+" ms","|Δ|"];
  function alignPeak(){
    if(!sA||!sB)return;
    const peak=(s:Series)=>s.values.reduce<number>((k,v,i)=>isPointValue(v)&&(k<0||Math.abs(v)>Math.abs(s.values[k]!))?i:k,-1);
    const a=peak(sA),b=peak(sB);
    if(a>=0&&b>=0)adjust(offsetMs+(sA.times[a]-sB.times[b])/1e6,"lab.alignPeak");
  }
  const diff = !mismatch && sA && sB && sA.count > 0 && sB.count > 0 ? sA.mean - sB.mean : null;
  const topics = [...new Set([...channelsA.map((c) => c.topic), ...channelsB.map((c) => c.topic)])].sort();

  return (
    <div style={{ padding: "var(--xv-space-8)", height: "100%", overflow:"auto", display: "flex", flexDirection: "column", background: "var(--xv-bg)" }}>
      {!pkgB && <div className="xv-compare-prompt">
        <span>{t("lab.loadVersion")}</span>
        <Button size="sm" icon="compare" onClick={() => window.dispatchEvent(new CustomEvent("xv-open-compare"))}>
          {t("app.compare")}
        </Button>
      </div>}
      {pkgB && <div className="xv-lab-bar" data-overlap="">
        <b>A → B</b> B = A − ({offsetMs} ms) ·
        {hi<lo?<strong role="alert">{t("ux.nooverlap")}</strong>:<span>{t("ux.overlap")} A {relative(lo)}–{relative(hi)} s</span>}
        <span>{t(alignment?.ms===offsetMs&&alignment.recording===recordingB?alignment.method:"ux.manual")}</span>
        {hi>=lo&&<span data-clock-pair="">{timeNs>=lo&&timeNs<=hi?
          t("ux.sourceTime")+" · A "+relative(timeNs)+" s · B "+((timeNs-offsetNs-pkgB.start_time_ns())/1e9).toFixed(3)+" s":t("ux.outside")}</span>}
        {path&&<>
          {(["a","b"] as const).map(k=><label key={k}>{k.toUpperCase()} <input className="xv-input xv-unit" aria-label={k.toUpperCase()+" "+t("ux.unit")} placeholder={t("ux.unit")}
            value={units[k]} onChange={e=>setUnits({...units,[k]:e.target.value})}/></label>)}
          {mismatch?<strong role="alert">{t("ux.mismatch")}</strong>:(!units.a.trim()||!units.b.trim())&&<span>{t("ux.unknown")} · {t("ux.units")}</span>}
        </>}
      </div>}
      <div style={{ display: "flex", gap: "var(--xv-space-6)", marginBottom: "var(--xv-space-6)", flexWrap: "wrap", alignItems: "center" }}>
        <TopicSelect
          className="xv-select"
          value={topic}
          onChange={(e) => {
            setTopic(e.target.value);
            setPath("");
          }}
            style={{ maxWidth: 240 }}
        >
          <option value="">{t("compare.pickChannel")}</option>
          {topics.map((t2) => (
            <option key={t2} value={t2} data-topic={t2}>
              {t2.split("/").pop()}
            </option>
          ))}
        </TopicSelect>
        <select
          className="xv-select"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          style={{ maxWidth: 200 }}
        >
          <option value="">{t("compare.pickPath")}</option>
          {paths.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        {/* J1：时间偏移对齐——B 包窗口平移，两包录制起点不同时校准 */}
        <input
          className="xv-input"
          type="number"
          step="any"
          value={offsetMs}
          onChange={(e) => {setAlignment(undefined);setOffsetMs(Number(e.target.value) || 0);}}
          title={t("compare.offsetTitle")}
          aria-label={t("compare.offset")}
          placeholder="0"
          style={{ width: 92 }}
          data-compare-offset="1"
        />
        <span className="xv-note" style={{ color: "var(--xv-text-dim)" }}>{t("compare.offset")}</span>
        <button className="xv-btn" disabled={!pkgB||!pkgA} onClick={()=>adjust((pkgA!.start_time_ns()-pkgB!.start_time_ns())/1e6,"ux.fromStart")}>{t("lab.alignStart")}</button>
        <span className="xv-note" style={{ color: COLORS.a }}>
          <span className="xv-swatch" style={{ "--xv-swatch": COLORS.a } as CSSProperties} /> {labelA}
        </span>
        <span className="xv-note" style={{ color: COLORS.b }}>
          <span className="xv-swatch" style={{ "--xv-swatch": COLORS.b } as CSSProperties} /> {labelB}
        </span>
        {diff !== null && (
          <span data-delta-mean={diff.toFixed(4)} style={{ fontSize: "var(--xv-font-size-2xs)", color: Math.abs(diff) > 1e-6 ? "var(--xv-warn)" : "var(--xv-ok)", fontFamily: "var(--xv-font-mono)" }}>
            {t("compare.meanDiff")} {diff.toFixed(4)}
          </span>
        )}
      </div>
      <div className="xv-toolbar xv-lab-bar" data-compare-delta>
        <select className="xv-select" value={mode} onChange={e=>align(e.target.value as AlignMode)} aria-label={t("lab.clock")}>
          <option value="exact">{t("lab.exact")}</option><option value="nearest">{t("lab.nearest")}</option><option value="linear">{t("lab.linear")}</option>
        </select>
        {mode!=="exact"&&<label>± <input className="xv-input" type="number" min="0" value={tolerance} onChange={e=>limit(Math.max(0,Number(e.target.value)))}/> ms</label>}
        <button disabled={!changes?.count} className="xv-btn" onClick={alignPeak}>{t("lab.alignPeak")}</button>
        <span>RMSE {changes?.rmse?.toPrecision(4)??"—"} · MAE {changes?.mae?.toPrecision(4)??"—"} · Δ {changes?.changed??"—"}/{changes?.count??"—"}</span>
        <button disabled={!changes?.count} className="xv-btn" onClick={()=>changes && downloadCsv("xv-diff",[labels,...changes.rows])}>CSV</button>
        <button disabled={!changes?.count} className="xv-btn" onClick={()=>changes && htmlReport(topic+"."+path+" · "+t(`lab.${mode}`)+" ±"+(mode==="exact"?0:tolerance)+"ms · |Δ| > "+threshold+" · "+changes.changed+"/"+changes.count+" · RMSE "+(changes.rmse??"—"),labels,changes.rows)}>HTML</button>
        <label>{t("compare.threshold")} <input type="number" min="0" step="any" className="xv-input xv-delta-limit"
          value={threshold} onChange={e => setThreshold(Math.max(0, Number(e.target.value) || 0))} /></label>
        <span>{t("compare.matches")} {changes?.count ?? "—"}</span>
        <button disabled={changes?.first == null} className="xv-btn" onClick={() => changes?.first != null && onSeek?.(changes.first)}>
          {t("compare.first")} {changes?.first != null ? ((changes.first-t0)/1e9).toFixed(3) + " s" : "—"}
        </button>
        <button disabled={!changes?.peak} className="xv-btn" onClick={() => changes?.peak && onSeek?.(changes.peak.time)}>
          {t("compare.maxDiff")} {changes?.peak?.delta.toPrecision(5) ?? "—"}
        </button>
      </div>
      <PanelStatus message={error} />
      <div ref={plotSize.ref} style={{ flex: 1, minHeight: 0, position: "relative" }}>
        <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block", position: "absolute", inset: 0 }} data-compare="1" />
      </div>
      <div style={{ display: "flex", gap: "var(--xv-space-12)", marginTop: "var(--xv-space-6)", fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)", fontFamily: "var(--xv-font-mono)" }}>
        <span>{labelA}: {sA ? `${sA.count} ${t("compare.points")}` : "—"}</span>
        <span>{labelB}: {sB ? `${sB.count} ${t("compare.points")}` : "—"}</span>
      </div>
      {/* J1：并排图像对比（A | B 各选一个图像通道，B 侧按偏移取图） */}
      {(pkgA || pkgB) && (
        <div style={{ marginTop: "var(--xv-space-8)", borderTop: "1px solid var(--xv-border)", paddingTop: "var(--xv-space-8)", display: "flex", flexDirection: "column", gap: "var(--xv-space-6)", flex: 1, minHeight: 0 }}>
          <div className="xv-section-title" style={{ fontSize: "var(--xv-font-size-sm)" }}>{t("compare.images")}</div>
          <div style={{ display: "flex", gap: "var(--xv-space-8)", flex: 1, minHeight: 0 }}>
            <CompareImageSide pkg={pkgA} channels={channelsA} timeNs={timeNs} label={labelA} color={COLORS.a} />
            <CompareImageSide pkg={timeNs>=lo && timeNs<=hi ? pkgB : null} channels={channelsB}
              unavailable={timeNs>=lo && timeNs<=hi ? undefined : t(hi<lo ? "ux.nooverlap" : "ux.outside")}
              timeNs={Math.max(0, timeNs - offsetNs)} label={labelB} color={COLORS.b} />
          </div>
        </div>
      )}
    </div>
  );
}
