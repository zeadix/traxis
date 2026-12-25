import { useEffect, useRef, useState } from "react";
import { diagnostics, type Diagnostic } from "./ros/diagnostic";
import type { DiagnosticsPanelProps } from "./DiagnosticsPanel";
import { message, downloadCsv } from "./review";
import { Button } from "./ui/Button";
import { t } from "./i18n";
const levels = ["OK", "WARN", "ERROR", "STALE"];
export function RosStatus({ ds, channels, timeNs, onSeek }: DiagnosticsPanelProps) {
  const labels = [t("diag.normal"), t("settings.levelWarn"), t("settings.levelError"), t("diag.stale")];
  const [history, setHistory] = useState<Diagnostic[]>([]),
    [stale, limit] = useState(5),
    [query, search] = useState("");
  const last = useRef(new Map<number, number>()),
    head = useRef(-1);
  const pool = channels.filter((c) => /DiagnosticArray/.test(c.schemaName ?? "") || /diagnostics/.test(c.topic));
  useEffect(() => {
    last.current.clear();
    setHistory([]);
  }, [ds?.baseUrl]);
  useEffect(() => {
    if (!ds) return;
    const rewind = head.current > timeNs;
    head.current = timeNs;
    if (rewind) last.current.clear();
    const add: Diagnostic[] = [];
    for (const c of pool) {
      try {
        const time = ds.latest_log_time?.(c.id, timeNs) ?? timeNs;
        if (time < 0 || last.current.get(c.id) === time) continue;
        const rows = diagnostics(message(ds, c, timeNs), time, c.id);
        if (rows.length) {
          last.current.set(c.id, time);
          add.push(...rows);
        }
      } catch {
        /* Lazy reads retry on source refresh. */
      }
    }
    if (rewind || add.length) setHistory((prev) => [...add, ...(rewind ? [] : prev)].slice(0, 4096));
  }, [ds, timeNs, channels]);
  if (!pool.length) return null;
  const entries = new Map<string, Diagnostic[]>();
  for (const row of history) {
    let list = entries.get(row.key);
    if (!list) {
      list = [];
      entries.set(row.key, list);
    }
    list.push(row);
  }
  const states = [...entries.values()]
    .map((list) => {
      const row = list[0],
        age = (timeNs - row.time) / 1e9;
      return { row, age, level: age > stale ? 3 : row.level, list };
    })
    .filter(({ row }) =>
      [row.name, row.hardware, row.text, ...row.values.flat()].join(" ").toLowerCase().includes(query.toLowerCase()),
    )
    .sort((a, b) => b.level - a.level);
  return (
    <div className="xv-diagnostic-list" data-ros-status>
      <div className="xv-lab-bar">
        <input
          className="xv-input"
          type="search"
          placeholder={t("lab.hardware")}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <label>
          {t("diag.staleLimit")}{" "}
          <input
            type="number"
            className="xv-input"
            min=".1"
            step=".1"
            value={stale}
            onChange={(e) => limit(Math.max(0.1, +e.target.value))}
          />{" "}
          s
        </label>
        <Button
          size="sm"
          disabled={!states.length}
          onClick={() =>
            downloadCsv("diagnostics", [
              ["time_ns", "hardware_id", "name", "level", "message", "values"],
              ...history.map((r) => [r.time, r.hardware, r.name, levels[r.level], r.text, JSON.stringify(r.values)]),
            ])
          }
        >
          CSV
        </Button>
      </div>
      {states.map(({ row, age, level, list }) => (
        <details key={row.key}>
          <summary>
            <strong data-level={level}>{labels[level]}</strong> {row.hardware} · {row.name} · {row.text} ·{" "}
            {age.toFixed(2)} s
          </summary>
          {row.values.map(([k, v], i) => (
            <div key={i}>
              {k} = {v}
            </div>
          ))}
          {list.slice(0, 50).map((r) => (
            <Button size="sm" key={r.time} onClick={() => onSeek?.(r.time)}>
              {labels[r.level]} · {new Date(r.time / 1e6).toISOString().slice(11, 23)}
            </Button>
          ))}
        </details>
      ))}
      {!states.length && <div>{t("diag.empty")}</div>}
    </div>
  );
}
