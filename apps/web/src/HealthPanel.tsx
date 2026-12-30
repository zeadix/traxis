import { topicSearch } from "./ui/topicSearch";
import { usePanelText } from "./panels/controls";
import { useRef, useEffect, useState, useMemo } from "react";
import { clockLabel, useReviewEvents } from "./EventTrack";
import { health, finite } from "./analysis";
import { clockComparisonLimit } from "./clockPairing";
import { ClockAlignment, type ClockScan } from "./ClockAlignment";
import { series, downloadCsv, htmlReport, type ReviewProps } from "./review";
import { Button } from "./ui/Button";
import { getLocale, t } from "./i18n";
interface Scan extends ClockScan {
  reason?: string;
  quality?: ReturnType<typeof health>;
  maxGap?: number;
  skew?: number;
}
export function HealthPanel({ channels, ds, t0, t1, timeNs, seek, mark }: ReviewProps) {
  const lang = getLocale();
  const [visibleCount, setVisibleCount] = useState(300);
  const [details,expand]=useState(false);
  const [filter, search] = usePanelText("filter"),
    [clock, setClock] = useState("log"),
    [factor, ratio] = useState(2),
    [rows, show] = useState<Scan[]>([]),
    [running, busy] = useState(false),
    [seconds, windowSize] = useState(30);
  const job = useRef(0),
    base = ds?.baseUrl,
    source = ds?.recordingIdentity ?? ds?.info ?? ds;
  useEffect(() => {
    show([]);
    busy(false);
    return () => {
      job.current++;
    };
  }, [base, source]);
  const topicFilter = topicSearch(filter);
  const pool = channels.filter(ch => topicFilter.matches(ch.topic));
  async function scan() {
    if (running) {
      job.current++;
      busy(false);
      return;
    }
    if (!ds) return;
    const id = ++job.current;
    busy(true);
    show([]);
    const start = seconds ? Math.max(t0, Math.min(timeNs - seconds * 5e8, t1 - seconds * 1e9)) : t0,
      end = seconds ? Math.min(t1, start + seconds * 1e9) : t1;
    const out: Scan[] = [];
    for (const ch of pool) {
      if (id !== job.current) return;
      const video = ch.kind === "video" && ch.trackId != null && ch.trackId >= 0;
      const row: Scan = { id: ch.id, topic: ch.topic, clock: video ? "PTS" : clock, count: 0, log: [] };
      try {
        let times: number[] = [];
        if (video) {
          const off = ds.frame_first(ch.trackId!),
            n = ds.frame_count(ch.trackId!);
          for (let i = off; i < off + n; i++) {
            const pts = ds.frame_pts(i);
            if (pts >= start && pts <= end) times.push(pts);
          }
          row.log = times;
        } else if (clock === "header") {
          const sec = await series(ds, ch.id, start, end, "header.stamp.sec");
          const ns = await series(ds, ch.id, start, end, "header.stamp.nanosec");
          sec.times.forEach((time, i) => {
            if (ns.times[i] === time && finite(sec.values[i]) && finite(ns.values[i])) {
              row.log.push(time);
              times.push(sec.values[i]! * 1e9 + ns.values[i]!);
            }
          });
        } else {
          const data = await series(ds, ch.id, start, end, clock === "log" ? "__size" : "__publish_ns");
          if (clock === "log") {
            times = data.times;
            row.log = times;
          } else
            data.values.forEach((v, i) => {
              if (finite(v) && v > 0) {
                times.push(v);
                row.log.push(data.times[i]);
              }
            });
        }
        row.count = times.length;
        if (row.count && row.count <= clockComparisonLimit) row.times = times;
        if (row.count > 1) {
          row.quality = health(times, factor);
          row.maxGap=times.reduce((max,item,i)=>i?Math.max(max,item-times[i-1]):0,0);
          if (row.log !== times) row.skew = times.reduce((s, t, i) => Math.max(s, Math.abs(row.log[i] - t)), 0);
        }
      } catch (err) {
        row.reason = String(err);
      }
      if (id !== job.current) return;
      out.push(row);
      show([...out]);
      await new Promise((r) => setTimeout(r, 0));
    }
    if (id === job.current) busy(false);
  }
  const labels = [
    t("graph.topic"),
    t("lab.clock"),
    t("measure.count"),
    t("ux.anomalies"), t("ux.maxGap")+" ms", "Hz",
    "p95 |Δt−T| ms",
    t("health.maxSkew")+" ms",
    t("lab.gap"),
    t("lab.duplicate"),
    t("lab.reverse"),
    t("lab.loss"),
    t("lab.status"),
  ];
  const result = useMemo(
    () =>
      [...rows].sort((a,b)=>(b.quality?.events.length??0)-(a.quality?.events.length??0)).map((r) => [
        r.topic,
        clockLabel(r.clock),
        r.count,
        r.quality?.events.length,r.maxGap==null?null:(r.maxGap/1e6).toFixed(2),
        r.quality?.hz?.toFixed(3),
        r.quality?.p95 == null ? null : (r.quality.p95 / 1e6).toFixed(3),
        r.skew === undefined ? null : (r.skew / 1e6).toFixed(3),
        ...["gap", "duplicate", "reverse"].map((k) => r.quality?.events.filter((e) => e.type === k).length),
        r.quality?.estimate,
        r.reason ?? (r.count<2 ? t("lab.tooFew") : undefined),
      ]),
    [rows,lang],
  );
  const events = useMemo(
    () =>
      rows
        .flatMap(
          (r) => r.quality?.events.map((e) => ({ ...e, original:e.time, time: r.log[e.index], topic: r.topic, clock: r.clock })) ?? [],
        )
        .sort((a, b) => a.time - b.time),
    [rows],
  );
  useReviewEvents(useMemo(()=>events.map(e=>({kind:"health" as const,from:e.time,at:e.time,clock:e.clock,original:e.original,
    label:e.topic+" · "+clockLabel(e.clock)+" · "+t(e.type==="gap"?"lab.gap":e.type==="reverse"?"lab.reverse":"lab.duplicate")+" · "+(e.delta/1e6).toFixed(2)+" ms"})),[events,lang]));
  return (
    <div className="xv-lab">
      <div className="xv-lab-bar">
        <input
          type="search"
          className="xv-input"
          disabled={running}
          value={filter}
          aria-label={t("topics.searchAria")}
          placeholder={t("graph.search")}
          onChange={(e) => search(e.target.value)}
        />
        <select
          className="xv-select"
          aria-label={t("lab.clock")}
          value={clock}
          disabled={running}
          onChange={(e) => setClock(e.target.value)}
        >
          {["log", "publish", "header"].map((v) => (
            <option key={v} value={v}>{clockLabel(v)}</option>
          ))}
        </select>
        <select
          aria-label={t("lab.window")}
          className="xv-select"
          disabled={running}
          value={seconds}
          onChange={(e) => windowSize(Number(e.target.value))}
        >
          {[10, 30, 60, 300, 0].map((n) => (
            <option key={n} value={n}>
              {n ? n + " s" : t("lab.entire")}
            </option>
          ))}
        </select>
        <label>
          {t("lab.gap")} ≥{" "}
          <input
            className="xv-input"
            type="number"
            min="1.1"
            step=".1"
            disabled={running}
            value={factor}
            onChange={(e) => ratio(Math.max(1.1, Number(e.target.value)))}
          />{" "}
          × T
        </label>
        <Button size="sm" variant="primary" disabled={!ds || !pool.length} onClick={scan}>
          {running ? t("lab.stop") : t("lab.scan")} · {running ? rows.length + "/" : ""}
          {pool.length}
        </Button>
        <Button disabled={!rows.length} size="sm" active={details} onClick={()=>expand(v=>!v)}>{t(details?"ux.shortMetrics":"ux.metrics")}</Button>
        <Button size="sm" disabled={!rows.length} onClick={() => downloadCsv("data-health", [labels, ...result])}>
          CSV
        </Button>
        <Button size="sm" disabled={!rows.length} onClick={() => htmlReport(t("panel.health"), labels, result)}>
          HTML
        </Button>
      </div>
      <div className="xv-lab-scroll">
        <p>{t("lab.healthHint")}</p>
        <ClockAlignment rows={rows} running={running} seek={seek}/>
        {!rows.length && !running && pool.length > visibleCount && <Button size="sm" onClick={()=>setVisibleCount(n=>n+300)}>
          {t("desk.showMore")} · {visibleCount}/{pool.length}
        </Button>}
        {!rows.length && !running && (
          <table>
            <thead>
              <tr>
                <th>{t("graph.topic")}</th>
                <th>{t("lab.schema")}</th>
                <th>{t("measure.count")}</th>
                <th>Hz · {t("lab.avg")}</th>
              </tr>
            </thead>
            <tbody>
              {pool.slice(0, visibleCount).map((c) => (
                <tr key={c.id}>
                  <td>{c.topic}</td>
                  <td>{c.schemaName || c.encoding}</td>
                  <td>{c.count ?? "—"}</td>
                  <td>{c.count != null && t1 > t0 ? ((c.count * 1e9) / (t1 - t0)).toFixed(2) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {(rows.length > 0 || running) && (
          <table data-health-results data-details={details}>
            <thead>
              <tr>
                {labels.map((l) => (
                  <th key={l}>{l}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.map((row, i) => (
                <tr key={i}>
                  {row.map((v, j) => (
                    <td key={j} title={j===0?String(v):undefined}>{v ?? "—"}{j===0&&typeof row[12]==="string"&&<small>{row[12]}</small>}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {!!events.length && (
        <>
          <div className="xv-lab-bar">
            {t("lab.events")} · {t("ux.scope",{n:Math.min(300,events.length),total:events.length})}
            <Button
              size="sm"
              onClick={() =>
                downloadCsv("anomalies", [
                  ["topic", "clock", "log_ns", "source_ns", "type", "delta_ns", "estimated"],
                  ...events.map((e) => [e.topic, e.clock, e.time, e.original, e.type, e.delta, e.estimate]),
                ])
              }
            >
              CSV
            </Button>
          </div>
          <div className="xv-lab-scroll">
            {events.slice(0, 300).map((e, i) => (
              <div className="xv-lab-bar" key={i}>
                <Button size="sm" onClick={() => seek?.(e.time)}>
                  {((e.time - t0) / 1e9).toFixed(4)} s
                </Button>
                <Button size="sm" onClick={() => mark(e.time, e.topic + " " + t(`lab.${e.type}`) + " " + e.delta / 1e6 + " ms")}>
                  {t("lab.mark")}
                </Button>
                {e.topic} · {t(e.type === "gap" ? "lab.gap" : e.type === "reverse" ? "lab.reverse" : "lab.duplicate")} ·{" "}
                {(e.delta / 1e6).toFixed(2)} ms
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
