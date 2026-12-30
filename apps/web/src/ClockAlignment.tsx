import { useMemo, useState } from "react";
import { alignClocks, clockComparisonLimit } from "./clockPairing";
import { clockLabel } from "./EventTrack";
import { t } from "./i18n";
import { downloadCsv } from "./review";
import { Button } from "./ui/Button";
import { TopicSelect } from "./ui/TopicSelect";

export interface ClockScan {
  id: number;
  topic: string;
  clock: string;
  log: number[];
  times?: number[];
  count: number;
}
const keyOf = (row: ClockScan) => `${row.id}:${row.topic}`;

export function ClockAlignment({ rows, running, seek }: {
  rows: readonly ClockScan[];
  running: boolean;
  seek?: (ns: number) => void;
}) {
  const [aId,setA] = useState("");
  const [bId,setB] = useState("");
  const [milliseconds,setMilliseconds] = useState("50");
  const a = rows.find(row => keyOf(row) === aId);
  const b = rows.find(row => keyOf(row) === bId);
  const tolerance = milliseconds.trim() ? Number(milliseconds) : NaN;
  const sameClock = a && b && a.clock === b.clock;
  const withinBudget = a && b && a.count <= clockComparisonLimit && b.count <= clockComparisonLimit;
  const result = useMemo(() => {
    if (running || !sameClock || !withinBudget || !a?.times || !b?.times || !(tolerance >= 0 && tolerance <= 1000)) return;
    return alignClocks(a.times,b.times,tolerance * 1e6);
  }, [a, b, running, sameClock, withinBudget, tolerance]);
  const worst = result?.worst;
  const showMs = (ns: number | undefined) => ns === undefined ? "—" : (ns / 1e6).toFixed(3) + " ms";
  const options = (otherId: string) => <>
    <option value="">—</option>
    {rows.map(row => <option key={row.id} value={keyOf(row)} disabled={keyOf(row) === otherId} data-schema={clockLabel(row.clock)}>{row.topic}</option>)}
  </>;
  function exportPairs() {
    if (!result || !a?.times || !b?.times) return;
    const peers = new Map(result.pairs.map(pair => [pair.a, pair]));
    const pairedB = new Set(result.pairs.map(pair => pair.b));
    const samplesA = a.times.map((time,i) => {
      const pair = peers.get(i);
      return [a.topic,b.topic,a.clock,tolerance,a.log[i],time,
        pair && b.log[pair.b],pair && b.times![pair.b],pair?.delta];
    });
    const samplesB = b.times.flatMap((time,i) => pairedB.has(i) ? [] :
      [[a.topic,b.topic,a.clock,tolerance,null,null,b.log[i],time,null]]);
    downloadCsv("topic-clock-alignment", [
      ["reference_topic", "peer_topic", "clock", "tolerance_ms", "reference_log_or_pts_ns", "reference_clock_ns",
        "peer_log_or_pts_ns", "peer_clock_ns", "peer_minus_reference_ns"],
      ...samplesA, ...samplesB,
    ]);
  }
  let status = t("health.pairHint");
  if (!running && a && b && !sameClock) status = t("health.pairSameClock");
  else if (!running && a && b && !withinBudget) status = t("health.pairShorter");
  else if (!running && a && b && !result && tolerance >= 0 && tolerance <= 1000) status = t("health.pairOrder");
  return <details data-health-sync="">
    <summary>{t("health.pairTitle")}</summary>
    <div className="xv-lab-bar">
      <TopicSelect className="xv-select" aria-label={t("health.pairReference")} disabled={running || rows.length < 2}
        value={a ? aId : ""} onChange={event => setA(event.target.value)}>{options(bId)}</TopicSelect>
      <TopicSelect className="xv-select" aria-label={t("health.pairPeer")} disabled={running || rows.length < 2}
        value={b ? bId : ""} onChange={event => setB(event.target.value)}>{options(aId)}</TopicSelect>
      <label>{t("health.pairTolerance")} <input className="xv-input" type="number" min="0" max="1000" step="any"
        value={milliseconds} onChange={event => setMilliseconds(event.target.value)} disabled={running}/></label>
      <Button size="sm" title={t("health.pairCsv")} disabled={!result} onClick={exportPairs}>CSV</Button>
    </div>
    <div className="xv-lab-bar">
      <output data-clock-pairs="">{result && a ? t("health.pairResult", {
        clock:clockLabel(a.clock), n:result.pairs.length, a:result.unmatchedA, b:result.unmatchedB, p95:showMs(result.p95),
      }) : status}</output>
      <Button size="sm" disabled={!worst || !a || !seek} onClick={() => worst && a && seek?.(a.log[worst.a])}>
        {t("health.pairWorst")} · {showMs(worst?.delta)}
      </Button>
    </div>
  </details>;
}
