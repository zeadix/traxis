import { PanelStatus } from "./panels/PanelStatus";
import { TopicSelect } from "./ui/TopicSelect";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  expression,
  filters,
  finite,
  histogram,
  intervals,
  parseCondition,
  nearestTimeRow,
  resample,
  spectrum,
  stats,
  transform,
  type Samples,
} from "./analysis";
import { type ReviewProps, downloadCsv, htmlReport, series } from "./review";
import { getLocale, t } from "./i18n";
import {useReviewEvents} from "./EventTrack";
import { Button } from "./ui/Button";
import { themeColor } from "./theme";
import { useElementSize } from "./useElementSize";
const fmt = (x: number) => Number(x.toPrecision(5)).toString();
const views = ["time", "xy", "hist", "fft", "spectrogram", "density", "box"] as const;
function statLabel(key: string) {
  switch(key) {
    case "n": return t("measure.count");
    case "min": return t("measure.min");
    case "max": return t("measure.max");
    case "mean": return t("measure.mean");
    case "sd": return t("measure.sd");
    case "p50": return t("measure.median");
    default: return key.toUpperCase();
  }
}
function points(data: Samples, b: Samples["values"], view: string, origin: number) {
  const values = data.values.filter(finite);
  if (view === "fft") return spectrum(data) ?? [];
  if (view === "hist") return histogram(values);
  if (view === "spectrogram") {
    const grid: number[][] = [];
    const step = Math.max(16, Math.ceil(data.times.length / 160));
    for (let end = 64; end <= data.times.length; end += step) {
      const window = { times: data.times.slice(end - 64, end), values: data.values.slice(end - 64, end) };
      for (const [hz, amp] of spectrum(window, 64) ?? []) grid.push([(window.times[32] - origin) / 1e9, hz, amp]);
    }
    return grid;
  }
  if (view === "box") {
    const s = stats(values);
    return s
      ? [
          [0, s.min],
          [1, s.q1],
          [2, s.p50],
          [3, s.q3],
          [4, s.max],
        ]
      : [];
  }
  const out: number[][] = [];
  data.times.forEach((time, i) => {
    const x = view === "time" ? (time - origin) / 1e9 : b[i],
      y = data.values[i];
    if (finite(x) && finite(y)) out.push([x, y, i]);
  });
  if (view !== "density" || !out.length) return out;
  const xs = stats(out.map((v) => v[0]))!,
    ys = stats(out.map((v) => v[1]))!;
  const bins = new Map<number, number[]>();
  for (const [x, y] of out) {
    const i = Math.floor(((x - xs.min) / (xs.max - xs.min || 1)) * 49),
      j = Math.floor(((y - ys.min) / (ys.max - ys.min || 1)) * 49);
    const key = i * 50 + j,
      row = bins.get(key) ?? [xs.min + (i * (xs.max - xs.min)) / 49, ys.min + (j * (ys.max - ys.min)) / 49, 0];
    row[2]++;
    bins.set(key, row);
  }
  return [...bins.values()];
}
const EMPTY_SERIES: [] = [];

function Graph({
  rows,
  view,
  seek,
  origin,
  timeNs,
  measuring,
  mark,
}: {
  rows: number[][];
  view: string;
  seek?: ReviewProps["seek"];
  origin: number;
  timeNs: number;
  measuring: boolean;
  mark: (from: number, to: number, summary: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    { ref, width, height } = useElementSize<HTMLDivElement>(),
    [cursor, read] = useState("");
  const [indices, choose] = useState<number[]>([]);
  const lang = getLocale();
  useEffect(() => {
    choose([]);
    read("");
  }, [rows, measuring]);
  const markers = measuring ? indices.filter((i) => rows[i]) : [];
  const first = Math.min(...markers),
    last = Math.max(...markers);
  const summary = useMemo(() => {
    if (!Number.isFinite(first) || first === last) return "";
    let min = Infinity,
      max = -Infinity,
      sum = 0;
    for (let i = first; i <= last; i++) {
      const y = rows[i][1];
      min = Math.min(min, y);
      max = Math.max(max, y);
      sum += y;
    }
    return (
      "Δt " +
      fmt(rows[last][0] - rows[first][0]) +
      " s · Δy " +
      fmt(rows[last][1] - rows[first][1]) +
      " · " + t("measure.min") + " " +
      fmt(min) +
      " · " + t("measure.max") + " " +
      fmt(max) +
      " · μ " +
      fmt(sum / (last - first + 1))
    );
  }, [rows, first, last, lang]);
  const range = useMemo(() => {
    let left = Infinity,
      right = -Infinity,
      lo = Infinity,
      hi = -Infinity,
      z = 0;
    for (const [x, y, c] of rows) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
      z = Math.max(z, c || 0);
    }
    if (view === "hist" || view === "fft") lo = 0;
    return { left, right, lo, hi, z };
  }, [rows, view]);
  const { left, right, lo, hi, z } = range;
  const w = Math.max(1, width - 80),
    h = Math.max(1, height - 48);
  const x = (v: number) => 62 + ((v - left) / (right - left || 1)) * w,
    y = (v: number) => 16 + h - ((v - lo) / (hi - lo || 1)) * h;
  useEffect(() => {
    if (!canvas.current || !rows.length) return;
    const c = canvas.current,
      ctx = c.getContext("2d")!,
      dpr = Math.min(2, window.devicePixelRatio);
    c.width = width * dpr;
    c.height = height * dpr;
    ctx.scale(dpr, dpr);
    ctx.font = "11px monospace";
    ctx.textAlign = "right";
    for (let i = 0; i <= 4; i++) {
      const v = lo + ((hi - lo) * i) / 4;
      ctx.fillStyle = themeColor("--xv-text-dim");
      ctx.fillText(fmt(v).length > 8 ? v.toExponential(1) : fmt(v), 56, y(v) + 3);
      ctx.fillStyle = themeColor("--xv-border-subtle");
      ctx.fillRect(62, y(v), w, 1);
    }
    ctx.fillStyle = themeColor("--xv-text-dim");
    ctx.textAlign = "left";
    ctx.fillText(fmt(left), 62, height - 10);
    ctx.textAlign = "right";
    ctx.fillText(fmt(right), width - 12, height - 10);
    ctx.textAlign = "center";
    ctx.fillText(
      view === "fft"
        ? "Hz"
        : view === "time" || view === "spectrogram"
          ? "s"
          : view === "box"
            ? t("measure.min") + "   Q1   Q2   Q3   " + t("measure.max")
            : view === "hist"
              ? "A"
              : "B",
      62 + w / 2,
      height - 10,
    );
    ctx.fillStyle = ctx.strokeStyle = themeColor("--xv-series-1");
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (view === "box") {
      const mid = x(2),
        q = rows.map((v) => y(v[1]));
      ctx.strokeRect(x(1), q[3], w / 2, q[1] - q[3]);
      ctx.fillRect(x(1), q[2], w / 2, 2);
      ctx.fillRect(mid, q[4], 1, q[3] - q[4]);
      ctx.fillRect(mid, q[1], 1, q[0] - q[1]);
    } else
      rows.forEach(([a, b, c], i) => {
        if (view === "xy") ctx.fillRect(x(a) - 1, y(b) - 1, 3, 3);
        else if (view === "density" || view === "spectrogram") {
          ctx.globalAlpha = 0.08 + 0.92 * Math.sqrt(c / (z || 1));
          const dx = view === "density" ? w / 49 : w / Math.max(1, rows.length / 33 - 1),
            dy = view === "density" ? h / 49 : h / 32;
          ctx.fillRect(x(a) - dx / 2, y(b) - dy / 2, dx + 1, dy + 1);
        } else if (view === "hist") ctx.fillRect(x(a), y(b), Math.max(1, w / rows.length - 2), h + 16 - y(b));
        else if (!i || (view === "time" && c !== rows[i - 1][2] + 1)) ctx.moveTo(x(a), y(b));
        else ctx.lineTo(x(a), y(b));
      });
    ctx.stroke();
  }, [rows, width, height, view, lang]);
  const pos = x((timeNs - origin) / 1e9);
  const timeAt = (px: number) => left + Math.min(1, Math.max(0, (px - 62) / w)) * (right - left);
  return (
    <>
      <div ref={ref} className="xv-lab-chart">
        {!rows.length ? (
          <p>{t("lab.noSeries")}</p>
        ) : (
          <>
            <canvas
              ref={canvas}
              onPointerMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const px = e.clientX - rect.x,
                  py = e.clientY - rect.y;
                let d = Infinity,
                  point = rows[0];
                if (view === "time") point = rows[nearestTimeRow(rows, timeAt(px))];
                else
                  for (const row of rows) {
                    const delta = (x(row[0]) - px) ** 2 + (y(row[1]) - py) ** 2;
                    if (delta < d) {
                      d = delta;
                      point = row;
                    }
                  }
                read(
                  point
                    .slice(0, view === "spectrogram" || view === "density" ? 3 : 2)
                    .map(fmt)
                    .join(" · "),
                );
              }}
              onPointerLeave={() => read("")}
              onClick={(e) => {
                const seconds = timeAt(e.nativeEvent.offsetX);
                if (measuring) {
                  const i = nearestTimeRow(rows, seconds);
                  choose((cur) => (cur.length === 1 && cur[0] !== i ? [cur[0], i] : [i]));
                } else if (view === "time" || view === "spectrogram") seek?.(origin + seconds * 1e9);
              }}
            />
            {view === "time" && pos >= 62 && pos <= width - 18 && <i style={{ left: pos }} />}
            {markers.map((i) => (
              <i key={i} className="xv-signal-mark" style={{ left: x(rows[i][0]) }} />
            ))}
            <output>{cursor}</output>
          </>
        )}
      </div>
      {measuring && (
        <div className="xv-lab-bar" data-signal-measure>
          {markers.length < 2 && t("lab.pickCursors")}
          {markers.map((i) => (
            <Button key={i} size="sm" onClick={() => seek?.(origin + rows[i][0] * 1e9)}>
              {fmt(rows[i][0])} s · {fmt(rows[i][1])}
            </Button>
          ))}
          {summary && (
            <>
              <output>{summary}</output>
              <Button
                size="sm"
                onClick={() => mark(origin + rows[first][0] * 1e9, origin + rows[last][0] * 1e9, summary)}
              >
                {t("lab.mark")}
              </Button>
            </>
          )}
        </div>
      )}
    </>
  );
}
export function Signals({ sourceShift=0,sourceLabel="",ds, channels, win, set, t0, t1, timeNs, seek, mark, open }: ReviewProps) {
  const pool = channels.filter((c) => c.kind !== "video" && c.kind !== "pointcloud" && c.kind !== "image");
  const opts = win.settings ?? {};
  const a = opts.a !== undefined ? pool.find(c => c.id === opts.a)
      : win.bindId != null || opts.unbound ? pool.find(c => c.id === win.bindId)
      : pool.find((c) => c.paths?.length) ?? pool[0],
    b = pool.find((c) => c.id === opts.b);
  const pa = String(opts.pa ?? a?.paths?.[0] ?? "__size"),
    pb = String(opts.pb ?? b?.paths?.[0] ?? "__size");
  const [advanced,expand]=useState(false);
  const [raw, load] = useState<{ request:string; a: Samples; b?: Samples }>(),
    [failure, fail] = useState<"lab.window"|"lab.noModel"|"lab.queryHint"|{detail:string}|"">(""),
    [pending, busy] = useState(false);
  const error = typeof failure === "string" ? failure && t(failure) : failure.detail;
  const [from, start] = useState(0),
    [to, end] = useState((t1 - t0) / 1e9),
    [query, ask] = useState("> 0"),
    [condition, apply] = useState<ReturnType<typeof parseCondition>>();
  const [measuring, measure] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  async function propose() {
    setAiBusy(true);
    try {
      const { suggest } = await import("./localAssistant");
      const answer = await suggest(query);
      if (answer) {
        ask(answer);
        apply(undefined);
        fail("");
      } else fail("lab.noModel");
    } catch {
      fail("lab.noModel");
    } finally {
      setAiBusy(false);
    }
  }
  const seq = useRef(0);
  const view = String(opts.view ?? "time"),
    expr = String(opts.expr ?? "a"),
    kind = String(opts.kind ?? "value"),
    n = Number(opts.n ?? 5),
    tol = Number(opts.tol ?? 100);
  const request=JSON.stringify([ds?.baseUrl,a?.id,pa,b?.id,pb,from,to]);
  const fetchData = async () => {
    if (!ds || !a) return;
    const token = ++seq.current;
    fail("");
    busy(true);
    load(undefined);
    try {
      const lo = t0 + from * 1e9,
        hi = t0 + to * 1e9;
      if (!(hi > lo)) return fail("lab.window");
      const one = await series(ds, a.id, lo, hi, pa);
      const two = b && seq.current === token ? await series(ds, b.id, lo, hi, pb) : undefined;
      if (seq.current === token) load({request, a: one, b: two });
    } catch (err) {
      if (seq.current === token) fail({detail:String(err)});
    } finally {
      if (seq.current === token) busy(false);
    }
  };
  useEffect(() => {
    const timer = setTimeout(fetchData, 200);
    return () => {
      clearTimeout(timer);
      seq.current++;
    };
  }, [request]);
  const computed = useMemo(() => {
    if (!raw || raw.request!==request) return;
    try {
      const aligned = raw.b ? resample(raw.b, raw.a.times, "nearest", tol * 1e6) : [];
      const fn = expression(expr);
      const result = transform(
        {
          times: raw.a.times,
          values: raw.a.values.map((x, i) => {
            if (!finite(x)) return null;
            const v = fn(x, aligned[i] ?? null);
            return finite(v) ? v : null;
          }),
        },
        kind,
        n,
      );
      return { result, rows: points(result, aligned, view, t0), summary: stats(result.values) };
    } catch {
      return { error: true };
    }
  }, [request,raw, view, expr, kind, n, tol, t0]);
  const data = computed?.result;
  const hits = useMemo(
    () => (condition && data ? intervals(data, condition.op, condition.value, condition.ms) : []),
    [data, condition],
  );
  const input = (side: "a" | "b", c: typeof a | undefined, path: string) => (
    <>
      <label>
        {side.toUpperCase()}{" "}
        <TopicSelect
          aria-label={t("graph.topic")+" "+side.toUpperCase()}
          className="xv-select"
          value={c?.id ?? ""}
          onChange={(e) => {
            set(side, e.target.value === "" ? null : Number(e.target.value));
            set("p" + side, undefined);
          }}
        >
          {(side === "b" || !c) && <option value="">—</option>}
          {pool.map((ch) => (
            <option value={ch.id} key={ch.id}>
              {ch.topic}
            </option>
          ))}
        </TopicSelect>
      </label>
      {c && (
        <>
          <input
            className="xv-input"
            list={win.id + side}
            aria-label={side + " " + t("lab.field")}
            value={path}
            onChange={(e) => set("p" + side, e.target.value)}
          />
          <datalist id={win.id + side}>
            {[...new Set(["__size", ...(c.paths ?? [])])].map((k) => (
              <option key={k} value={k} />
            ))}
          </datalist>
        </>
      )}
    </>
  );
  const selectedFilter = filters.find(k => k === kind);
  const title = (a?.topic ?? "") + "." + pa + " · " + expr + " · " + (selectedFilter ? t(`lab.${selectedFilter}`) : kind) + (b ? " · B=" + b.topic + "." + pb : "");
  useReviewEvents(useMemo(()=>hits.map(h=>({
    at:h.at-sourceShift,from:h.from-sourceShift,to:h.to-sourceShift,original:h.at,clock:"log",kind:"signals" as const,
    label:[sourceLabel,title,query].filter(Boolean).join(" · "),
  })),[hits,title,query,sourceLabel,sourceShift]));
  const exportRows = () => data?.times.map((ns, i) => [ns, data.values[i]]) ?? [];
  return (
    <section className="xv-lab xv-signals">
      <div className="xv-lab-bar">
        {input("a", a, pa)}
        <Button size="sm" aria-expanded={advanced} active={advanced} onClick={()=>expand(v=>!v)}>{t("ux.advanced")}{b||expr!=="a"||kind!=="value"?" · ƒ":""}</Button>
        {advanced && <>{input("b", b, pb)}
        {b && (
          <label>
            ±{" "}
            <input
              type="number"
              className="xv-input"
              value={tol}
              min="0"
              onChange={(e) => set("tol", Math.max(0, +e.target.value))}
            />{" "}
            ms
          </label>
        )}
        <label>
          ƒ(a,b){" "}
          <input
            className="xv-input"
            title={t("lab.syntax")}
            aria-label={t("lab.expr")}
            value={expr}
            onChange={(e) => set("expr", e.target.value)}
          />
        </label>
        <select className="xv-select" value={kind} onChange={(e) => set("kind", e.target.value)}>
          {filters.map(k => (
            <option key={k} value={k}>{t(`lab.${k}`)}</option>
          ))}
        </select>
        {filters.slice(3).some((v) => v === kind) && (
          <input
            className="xv-input"
            value={n}
            type="number"
            min="1"
            max="501"
            onChange={(e) => set("n", +e.target.value)}
          />
        )}
      </>}
        <select
          className="xv-select"
          aria-label={t("lab.view")}
          value={view}
          onChange={(e) => set("view", e.target.value)}
        >
          {views.map((v, i) => (
            <option value={v} key={v}>
              {[t("lab.time"), "XY", t("lab.hist"), "FFT", t("lab.spectrogram"), t("lab.density"), t("lab.box")][i]}
            </option>
          ))}
        </select>
        {advanced && <><label>
          <input
            className="xv-input"
            type="number"
            step="any"
            min={0}
            value={from}
            onChange={(e) => start(+e.target.value)}
          />{" "}
          –{" "}
          <input
            className="xv-input"
            type="number"
            step="any"
            min={from}
            value={to}
            onChange={(e) => end(+e.target.value)}
          />{" "}
          s
        </label>
        <Button size="sm" onClick={fetchData}>
          {pending ? "…" : t("lab.run")}
        </Button></>}
        {view === "time" && (
          <Button size="sm" disabled={!data} active={measuring} onClick={() => measure(!measuring)}>
            {t("lab.cursors")}
          </Button>
        )}
        {win.type !== "version" && (
          <Button size="sm" disabled={!a} onClick={() => {if(a)open("plot", a.id, pa);}}>
            {t("panel.plot")}
          </Button>
        )}
        {advanced && <><Button size="sm" disabled={!data} onClick={() => downloadCsv("signal", [["t_ns", title], ...exportRows()])}>
          CSV
        </Button>
        <Button size="sm" disabled={!data} onClick={() => htmlReport(title, ["t_ns", t("lab.value")], exportRows())}>
          HTML
        </Button></>}
      </div>
      <form
        className="xv-lab-bar"
        onSubmit={(e) => {
          e.preventDefault();
          const rule = parseCondition(query);
          if (!rule || (rule.name && ![pa, a?.topic, a?.topic + "." + pa, "a"].includes(rule.name))) {
            fail("lab.queryHint");
            return;
          }
          fail("");
          apply(rule);
        }}
      >
        <input
          className="xv-input"
          value={query}
          title={t("lab.queryHint")}
          onChange={(e) => {
            ask(e.target.value);
            apply(undefined);
          }}
        />
        <Button size="sm" type="submit" disabled={!data}>
          {t("lab.events")}
          {condition ? " · " + hits.length : ""}
        </Button>
        <Button size="sm" disabled={aiBusy || !data} title={t("lab.aiHint")} onClick={propose}>
          {aiBusy ? "…" : t("lab.ai")}
        </Button>
        {condition && (
          <Button
            disabled={!data}
            size="sm"
            onClick={() =>
              htmlReport(
                title + " · " + query,
                ["start_ns", "end_ns", "peak", "peak_ns"],
                hits.map((h) => [h.from, h.to, h.peak, h.at]),
              )
            }
          >
            {t("ux.report")}
          </Button>
        )}
      </form>
      {hits.length > 0 && (
        <div className="xv-lab-events">
          {hits.length>100 && <span>{t("ux.scope",{n:100,total:hits.length})}</span>}
          {hits.slice(0, 100).map((h) => (
            <span key={h.from}>
              <Button size="sm" onClick={() => seek?.(h.at)}>
                {fmt((h.from - t0) / 1e9)}–{fmt((h.to - t0) / 1e9)} s · {fmt(h.peak)}
              </Button>
              <Button size="sm" onClick={() => mark(h.from, title + " " + query, h.to)}>
                {t("lab.mark")}
              </Button>
            </span>
          ))}
        </div>
      )}
      <PanelStatus message={error || (computed?.error ? t("lab.syntax") : pending ? "…" : "")} />
      <Graph
        rows={error ? EMPTY_SERIES : computed?.rows ?? EMPTY_SERIES}
        view={view}
        origin={t0}
        timeNs={timeNs}
        seek={seek}
        measuring={view === "time" && measuring}
        mark={(lo, hi, summary) => mark(lo, title + " · " + summary, hi)}
      />
      {computed?.summary && (
        <div className="xv-lab-bar">
          {Object.entries(computed.summary).map(([k, v]) => (
            <span key={k}>
              {statLabel(k)} {fmt(v)}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
