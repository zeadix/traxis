import { Button } from "./ui/Button";
import { PanelStatus } from "./panels/PanelStatus";
import { TopicSelect } from "./ui/TopicSelect";
/**
 * 多包对比（C14 + J1）：同一通道+字段在两个 XVP 包中的曲线叠加与差异统计；
 * 时间偏移对齐（B 包时间轴平移 offset 后与 A 对齐，版本 A/B 起点不同时可校准）；
 * 并排图像对比（A | B 各选一个图像通道，随播放头更新）。
 * 播放头共享（两包用相同时间轴 seek + 偏移），用于版本 A/B 回归对比。
 */
import { CompareScenes } from "./CompareScenes";
import { candidateField, reviewRole, truthField } from "./telemetry/reviewBindings";
import type { ObjectRef } from "./scene/parse";
import type { ChannelLike } from "./panels/registry";
import type { DataSource } from "./datasource";
import {ensurePacksForChannels} from "./loader";
import { ImageSwap, readImage } from "./imageFetch";
import { compare, type AlignMode } from "./analysis";
import { downloadCsv, htmlReport, series } from "./review";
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
  channelsA: ChannelLike[];
  channelsB: ChannelLike[];
  object?: ObjectRef | null;
  onObject?: (object: ObjectRef | null) => void;
  playing?: boolean;
  partial?: boolean;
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
  const firstImage = imageChans[0]?.id ?? null;
  useEffect(() => setChId(firstImage), [firstImage, recording]);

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

function FieldInput({ label, value, options, set }: {
  label: string;
  value: string;
  options?: string[];
  set: (value: string) => void;
}) {
  if (!options?.length) return <input className="xv-input" aria-label={label}
    placeholder={t("compare.pickPath")} defaultValue={value}
    onBlur={e => set(e.target.value.trim())}
    onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />;
  return <select className="xv-select" aria-label={label} value={value} onChange={e => set(e.target.value)}>
    <option value="">{t("compare.pickPath")}</option>
    {options.map(path => <option key={path}>{path}</option>)}
  </select>;
}

export function ComparePanel(props:ComparePanelProps) {
  const regression=reviewRole(props.pkgA as DataSource)==="regression" && reviewRole(props.pkgB as DataSource)==="candidate";
  return <Comparison key={regression?"preset":"manual"} {...props} regression={regression}/>;
}

function Comparison({ regression, offsetMs: suppliedOffset, setOffsetMs: updateOffset,pkgA, pkgB, channelsA, channelsB, object, onObject, playing, partial, t0, t1, timeNs, onSeek, labelA = "A", labelB = "B" }: ComparePanelProps & {regression:boolean}) {
  const [topic, setTopic] = useState(regression ? truthField.topic : "");
  const [path, setPath] = useState(regression ? truthField.path : "");
  const [mapping, setMapping] = useState<{ topic: string; path: string } | undefined>(regression ? candidateField : undefined);
  const [showDelta, setShowDelta] = useState(false);
  const [showScenes, setShowScenes] = useState(regression);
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

  const topicB = mapping?.topic ?? topic;
  const pathB = mapping?.path ?? path;
  const chA = channelsA.find(c => c.topic === topic);
  const chB = channelsB.find(c => c.topic === topicB);
  const channelA = chA?.id;
  const channelB = chB?.id;
  const paths = chA?.paths ?? chB?.paths ?? [];
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    setSA(null);
    setSB(null);
    setFailed(false);
    const read = async (pkg: XvpPackage | null, id: number | undefined, from: number, to: number, field: string, shift: number) => {
      if (!pkg || id == null || !field || to < from) return null;
      const value = await series(pkg as DataSource, id, from - shift, to - shift, field);
      const numbers = value.values.filter(isPointValue);
      let min = Infinity;
      let max = -Infinity;
      let sum = 0;
      for (const n of numbers) {
        min = Math.min(min, n);
        max = Math.max(max, n);
        sum += n;
      }
      return { ...value, times: shift ? value.times.map(ns => ns + shift) : value.times,
        min, max, count: numbers.length, mean: sum / numbers.length };
    };
    void Promise.allSettled([
      read(pkgA, channelA, t0, t1, path, 0),
      read(pkgB, channelB, lo, hi, pathB, offsetNs),
    ]).then(([a, b]) => {
      if (!current) return;
      setSA(a.status === "fulfilled" ? a.value : null);
      setSB(b.status === "fulfilled" ? b.value : null);
      setFailed(a.status === "rejected" || b.status === "rejected");
    });
    return () => { current = false; };
  }, [pkgA, pkgB, channelA, channelB, t0, t1, lo, hi, path, pathB, offsetNs]);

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
    const all = (showDelta ? [deltaSeries] : [sA, sB]).filter((s): s is Series => !!s && s.count > 0);
    if (plotW <= 0 || plotH <= 0) return;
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
    if (showDelta) draw(deltaSeries, "var(--xv-series-3)");
    else {
      draw(sA, COLORS.a);
      draw(sB, COLORS.b);
    }
    ctx.fillStyle = themeColor("--xv-canvas-label");
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(vMax.toFixed(1), 4, padT + 4);
    ctx.fillText(vMin.toFixed(1), 4, padT + plotH);
  };

  const [alignment,setAlignment]=useState<{ms:number;method:"lab.alignPeak"|"ux.fromStart";recording:object|null}>();
  const [units,setUnits]=useState({a:"",b:""});
  useEffect(()=>{
    const preset=regression && topic===truthField.topic && path===truthField.path &&
      topicB===candidateField.topic && pathB===candidateField.path;
    setUnits(preset ? {a:"m",b:"m"} : {a:"",b:""});
  },[recordingA,recordingB,topic,path,topicB,pathB,regression]);
  const mismatch=!!units.a.trim()&&!!units.b.trim()&&units.a.trim()!==units.b.trim();
  function adjust(ms:number,method:"lab.alignPeak"|"ux.fromStart"){
    setAlignment({ms,method,recording:recordingB});
    setOffsetMs(ms);
  }
  const [threshold, setThreshold] = useState(0);
  const [mode,align]=useState<AlignMode>("exact");
  const [tolerance,limit]=useState(50);
  const changes = useMemo(() => !mismatch && sA && sB ? compare(sA,sB,mode,tolerance*1e6,threshold) : null, [sA,sB,threshold,mode,tolerance,mismatch]);
  const deltaSeries = useMemo(() => {
    if (!changes || !sA) return null;
    let min = 0;
    let max = 0;
    const values = changes.rows.map(([, a, b, delta]) => {
      if (delta == null || a == null || b == null) return null;
      const difference = b - a;
      min = Math.min(min, difference);
      max = Math.max(max, difference);
      return difference;
    });
    return { times: sA.times, values, min, max, count: changes.count, mean: 0 };
  }, [changes, sA]);
  const labels = ["A log time (ns)", labelA+" · "+topic+"."+path, labelB+" · "+topicB+"."+pathB, "|Δ|", "B − A"];
  const rows = () => (changes?.rows ?? []).map(row => [...row, row[3] == null ? null : row[2]! - row[1]!]);
  const reportTitle = labels.slice(1, 3).join(" / ") + " · " + offsetMs + " ms · " + t(`lab.${mode}`) +
    " ±" + (mode === "exact" ? 0 : tolerance) + " ms · |Δ| > " + threshold +
    " · " + (changes?.changed ?? 0) + "/" + (changes?.count ?? 0) + " · RMSE " + (changes?.rmse ?? "—");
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
        {partial && <span>{t("compare.mcapWindow")}</span>}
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
        <FieldInput key={topic} label={t("compare.pickPath")} value={path} options={paths} set={setPath} />
        {pkgB && <label><input type="checkbox" checked={!!mapping}
          onChange={e => setMapping(e.target.checked ? { topic: topicB, path: pathB } : undefined)} /> {t("compare.mapB")}</label>}
        {pkgB && mapping && <>
          <TopicSelect aria-label={t("compare.topicB")} value={topicB}
            onChange={e => setMapping({ topic: e.target.value, path: "" })}>
            <option value="">{t("compare.pickChannel")}</option>
            {channelsB.map(c => <option key={c.id} value={c.topic} data-topic={c.topic}>{c.topic}</option>)}
          </TopicSelect>
          <FieldInput key={topicB} label={t("compare.fieldB")} value={pathB} options={chB?.paths}
            set={value => setMapping({ ...mapping, path: value })} />
        </>}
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
        <button disabled={mismatch || !sA?.count || !sB?.count} className="xv-btn" onClick={alignPeak}>{t("lab.alignPeak")}</button>
        <span>RMSE {changes?.rmse?.toPrecision(4)??"—"} · MAE {changes?.mae?.toPrecision(4)??"—"} · Δ {changes?.changed??"—"}/{changes?.count??"—"}</span>
        <Button size="sm" active={showScenes} aria-pressed={showScenes} disabled={!pkgB}
          onClick={() => setShowScenes(!showScenes)}>{t("compare.scenes")}</Button>
        <Button size="sm" active={showDelta} aria-pressed={showDelta} onClick={() => setShowDelta(!showDelta)}>{t("compare.deltaCurve")}</Button>
        <button disabled={!changes?.count} className="xv-btn" onClick={() => downloadCsv("traxis-difference", [
          ["offset (ms)", offsetMs, "mode", mode, "tolerance (ms)", mode === "exact" ? 0 : tolerance, "threshold", threshold],
          ["unit A", units.a, "unit B", units.b], labels, ...rows(),
        ])}>CSV</button>
        <button disabled={!changes?.count} className="xv-btn" onClick={() => htmlReport(reportTitle, labels, rows())}>HTML</button>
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
      <PanelStatus message={failed ? t("compare.readFailed") : pkgB && topic && path && (!chA || !chB) ? t("compare.channelMissing") : ""} />
      <div ref={plotSize.ref} className="xv-compare-plot" data-regression={regression || undefined}>
        <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block", position: "absolute", inset: 0 }} data-compare="1" />
      </div>
      <div style={{ display: "flex", gap: "var(--xv-space-12)", marginTop: "var(--xv-space-6)", fontSize: "var(--xv-font-size-2xs)", color: "var(--xv-text-faint)", fontFamily: "var(--xv-font-mono)" }}>
        <span>{labelA}: {sA ? `${sA.count} ${t("compare.points")}` : "—"}</span>
        <span>{labelB}: {sB ? `${sB.count} ${t("compare.points")}` : "—"}</span>
      </div>
      {/* J1：并排图像对比（A | B 各选一个图像通道，B 侧按偏移取图） */}
      {showScenes && pkgA && pkgB && <CompareScenes
        a={pkgA as DataSource} b={pkgB as DataSource} channelsA={channelsA} channelsB={channelsB}
        timeA={timeNs} timeB={timeNs - offsetNs} inRange={timeNs >= lo && timeNs <= hi}
        object={object} onObject={onObject} playing={playing}
      />}
      {!showScenes && (pkgA || pkgB) && (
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
